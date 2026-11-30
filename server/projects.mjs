// 단체방 프로젝트 진행 (2단계: 팀으로 일하기)
// 1) 킥오프: 팀장이 각 파트가 물어야 할 질문을 모은다 → 사용자가 한 번에 답한다
// 2) 계획: 팀장이 브리프·작업 보드·팀원별 모델(난이도·중요도 판단)을 짠다
// 3) 승인: 사용자가 모델 배정을 확인·수정하고 승인해야 일이 시작된다
// 4) 진행: 팀원은 승인된 모델로 일하고, 끝낸 작업은 [완료: T번호]로 보드에 반영된다
// 5) 최종 검수: 중간 검토 없이 마지막에 팀장이 한 번 검수한다
import fs from 'node:fs';
import path from 'node:path';
import * as db from './db.mjs';
import { ask } from './claude.mjs';
import { loadPersonas, buildSystemPrompt } from './personas.mjs';
import { broadcast } from './events.mjs';
import { ensureRoomDir, insideDir } from './workspace.mjs';
import { startLeaderTask } from './orchestrator.mjs';

const LEADER_ID = 'leader';
export const BRIEF_FILE = '프로젝트_브리프.md';

let settings = { plan: 'pro', models: {}, chat: {} };
export function configureProjects(s = {}) {
  settings = { ...settings, ...s };
}

// ---------- 모델 ----------
const MODEL_INFO = {
  sonnet: { label: 'Sonnet', usage: '보통', desc: '일반 실무' },
  opus: { label: 'Opus', usage: '많음', desc: '어려운 판단·높은 품질' },
  fable: { label: 'Fable', usage: '매우 많음', desc: '가장 어렵고 중요한 일 (Max 요금제)' },
};

export function allowedModels() {
  const list = ['sonnet', 'opus'];
  if (String(settings.plan).toLowerCase() === 'max' || settings.models?.allowFable === true) list.push('fable');
  return list.map((key) => ({ key, ...MODEL_INFO[key] }));
}

function modelId(key) {
  if (key === 'fable') return settings.models?.fable || 'claude-fable-5-2';
  return key; // 'sonnet' | 'opus' 는 Claude Code가 최신 모델로 연결한다
}

function defaultKey(member) {
  const m = String(member?.model || '').toLowerCase();
  return m.includes('opus') ? 'opus' : 'sonnet';
}

// ---------- 도우미 ----------
const people = () => Object.fromEntries(loadPersonas().map((m) => [m.id, m]));
const generating = new Map(); // roomId → AbortController

function emit(roomId) {
  broadcast('project', db.getProject(roomId) || { roomId, status: 'none' });
}

function postAgent(roomId, memberId, text, meta = {}) {
  const msg = db.addMessage({ roomId, authorKind: 'agent', authorId: memberId, text, meta });
  broadcast('message', msg);
  return msg;
}

function postUser(roomId, text) {
  const msg = db.addMessage({ roomId, authorKind: 'user', text });
  broadcast('message', msg);
  return msg;
}

function postSystem(roomId, text, meta = {}) {
  const msg = db.addMessage({ roomId, authorKind: 'system', text, meta });
  broadcast('message', msg);
  return msg;
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// 답변에서 JSON 덩어리를 꺼낸다.
function parseJson(text) {
  const t = String(text || '');
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fenced?.[1], t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)].filter(Boolean);
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      /* 다음 후보 */
    }
  }
  throw new Error('팀장의 답을 정리하지 못했습니다. 다시 시도해 주세요.');
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(n) || lo)));
const str = (v, n) => String(v ?? '').trim().slice(0, n);

function roomContext(roomId) {
  const room = db.getRoom(roomId);
  if (!room) throw httpError(404, '방을 찾을 수 없습니다.');
  if (room.kind !== 'group') throw httpError(400, '프로젝트는 단체방에서만 시작할 수 있습니다.');
  const all = people();
  const leader = all[LEADER_ID];
  if (!leader || !room.memberIds.includes(LEADER_ID)) throw httpError(400, '프로젝트를 진행하려면 방에 팀장이 있어야 합니다.');
  const members = room.memberIds.map((id) => all[id]).filter(Boolean);
  return { room, leader, members, all };
}

function roster(members) {
  return members.map((m) => `- ${m.id}: ${m.name} (${m.role})`).join('\n');
}

// 첨부 파일 목록을 프롬프트용 글로
function attachmentNote(p) {
  const list = p?.attachments || [];
  if (!list.length) return '';
  return `\n\n[사용자가 킥오프에 첨부한 파일]\n${list.map((a) => `- ${a.path} (${a.name})`).join('\n')}\nRead 도구로 모두 열어 내용을 확인한 뒤 판단한다. 이미지·PDF도 Read로 볼 수 있다. 파일에서 이미 알 수 있는 것은 다시 묻지 않는다.`;
}

async function leaderJson(roomId, leader, note, message, { readFiles = false } = {}) {
  const controller = new AbortController();
  generating.set(roomId, controller);
  // 첨부 파일이 있으면 방 폴더 안의 파일 읽기만 허락한다.
  const room = db.getRoom(roomId);
  const base = room ? ensureRoomDir(room) : null;
  const fileTools = readFiles && base
    ? {
        tools: ['Read', 'Glob', 'Grep'],
        cwd: base,
        maxTurns: 15,
        canUseTool: async (name, input) => {
          const target = input?.file_path ?? input?.path;
          return ['Read', 'Glob', 'Grep'].includes(name) && insideDir(base, target)
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: '킥오프 단계에서는 방 폴더의 첨부 파일만 읽을 수 있습니다.' };
        },
      }
    : { tools: [] };
  try {
    const reply = await ask({
      systemPrompt: buildSystemPrompt(leader, { stageNote: note }),
      message,
      model: leader.model,
      ...fileTools,
      memberId: leader.id,
      memberName: leader.name,
      signal: controller.signal,
      timeoutMs: 6 * 60 * 1000,
    });
    return { data: parseJson(reply.text), reply };
  } finally {
    if (generating.get(roomId) === controller) generating.delete(roomId);
  }
}

// ---------- 1) 킥오프 ----------
export function startKickoff(roomId, goalText, attachments = []) {
  const goal = str(goalText, 4000);
  if (!goal) throw httpError(400, '프로젝트 목표를 적어 주세요.');
  const { leader, members } = roomContext(roomId);
  const cur = db.getProject(roomId);
  if (cur && ['asking', 'planning', 'reviewing'].includes(cur.status)) throw httpError(409, '팀장이 이미 정리 중입니다. 잠시 기다려 주세요.');
  if (cur && cur.status === 'running') throw httpError(409, '진행 중인 프로젝트가 있습니다. 먼저 마치거나 최종 검수를 진행해 주세요.');

  db.startProject(roomId, { title: goal.slice(0, 30), goal });
  const started = db.updateProject(roomId, { attachments });
  const kmsg = db.addMessage({ roomId, authorKind: 'user', text: `[킥오프] ${goal}`, attachments });
  broadcast('message', kmsg);
  emit(roomId);

  const note = [
    '[킥오프 회의]',
    '지금은 일을 시작하기 전 킥오프 회의다. 초안부터 높은 품질이 나오도록, 각 파트가 작업 전에 사용자에게 꼭 물어야 할 질문을 모은다.',
    '각 파트의 전문가 입장에서 생각하라. 예: 디자이너는 대상·분위기·참고 브랜드·형식, 마케팅은 타깃·채널·톤, 법률은 사업 형태·지역, 개발은 플랫폼·기존 코드.',
  ].join('\n');
  const message = `[프로젝트 목표 (사용자)]\n${goal}${attachmentNote(started)}\n\n[이 방 팀원]\n${roster(members)}\n\n[할 일]
이 프로젝트에 필요한 파트만 골라 질문을 모아라.
- 실제로 일할 파트만 질문한다. 관련 없는 팀원은 뺀다.
- 파트당 1~3개, 전체 최대 12개. 답에 따라 결과물이 크게 달라지는 것만 묻는다. 겹치는 질문은 하나로 합친다.
- 고르기 쉬운 질문에는 선택지(options) 2~5개를 준다. 사용자가 모를 때 쓸 기본값(default)을 꼭 적는다.
- 팀장(leader) 질문에는 마감, 결과물 형식, 품질과 사용량(비용) 중 우선순위처럼 전체에 걸친 것을 넣는다.
설명 없이 JSON만 출력한다:
{"title":"짧은 프로젝트 이름","intro":"사용자에게 할 1~2문장 안내","questions":[{"memberId":"팀원 id","q":"질문","why":"묻는 이유 한 줄","options":["선택지"],"default":"기본값"}]}`;

  (async () => {
    try {
      const { data, reply } = await leaderJson(roomId, leader, note, message, { readFiles: attachments.length > 0 });
      const valid = new Set(members.map((m) => m.id));
      const perMember = {};
      const questions = (Array.isArray(data.questions) ? data.questions : [])
        .filter((q) => q && valid.has(q.memberId) && str(q.q, 400))
        .filter((q) => (perMember[q.memberId] = (perMember[q.memberId] || 0) + 1) <= 3)
        .slice(0, 12)
        .map((q, i) => ({
          id: `q${i + 1}`,
          memberId: q.memberId,
          q: str(q.q, 400),
          why: str(q.why, 200),
          options: (Array.isArray(q.options) ? q.options : []).map((o) => str(o, 80)).filter(Boolean).slice(0, 5),
          default: str(q.default, 200),
        }));
      if (!questions.length) throw new Error('팀장이 질문을 만들지 못했습니다. 목표를 조금 더 구체적으로 적어 다시 시작해 주세요.');
      db.updateProject(roomId, { status: 'answering', title: str(data.title, 40) || undefined, questions });
      postAgent(
        roomId,
        LEADER_ID,
        `${str(data.intro, 600) || '킥오프 회의를 시작합니다.'}\n\n각 파트에서 질문 ${questions.length}개를 모았습니다. 아래 카드에서 한 번에 답해 주세요. 모르는 항목은 비워 두시면 기본값으로 진행합니다.`,
        { project: 'questions', model: reply.model, durationMs: reply.durationMs, tokens: reply.usage.inputTokens + reply.usage.outputTokens },
      );
    } catch (err) {
      db.updateProject(roomId, { status: 'cancelled' });
      if (!/중단/.test(String(err.message))) postSystem(roomId, `킥오프 질문을 만들지 못했습니다. ${err.message}`, { error: true });
    }
    emit(roomId);
  })();
  return db.getProject(roomId);
}

// ---------- 2) 답변 → 계획 ----------
export function submitAnswers(roomId, answers = {}) {
  const p = db.getProject(roomId);
  if (!p || p.status !== 'answering') throw httpError(409, '지금은 킥오프 답변을 받을 단계가 아닙니다.');
  const { all } = roomContext(roomId);
  const clean = {};
  for (const q of p.questions || []) clean[q.id] = str(answers[q.id], 2000);
  db.updateProject(roomId, { answers: clean });
  const lines = (p.questions || []).map((q) => {
    const a = clean[q.id];
    return `- [${all[q.memberId]?.name || q.memberId}] ${q.q}\n  → ${a || `(비워 둠: 기본값 "${q.default || '팀장 판단'}")`}`;
  });
  postUser(roomId, `킥오프 답변\n${lines.join('\n')}`);
  return makePlan(roomId);
}

export function replan(roomId, feedback) {
  const p = db.getProject(roomId);
  if (!p || p.status !== 'approval') throw httpError(409, '지금은 계획을 고칠 단계가 아닙니다.');
  const text = str(feedback, 2000);
  if (!text) throw httpError(400, '어떻게 고칠지 적어 주세요.');
  postUser(roomId, `[계획 수정 요청] ${text}`);
  return makePlan(roomId, text);
}

function makePlan(roomId, feedback) {
  const { leader, members, all } = roomContext(roomId);
  const p = db.updateProject(roomId, { status: 'planning' });
  emit(roomId);
  const models = allowedModels();
  const hasFable = models.some((m) => m.key === 'fable');
  const qa = (p.questions || [])
    .map((q) => `- [${all[q.memberId]?.name || q.memberId}] ${q.q}\n  → ${p.answers?.[q.id] || `(비워 둠 → 기본값: ${q.default || '팀장 판단'})`}`)
    .join('\n');
  const prev = feedback
    ? `\n\n[이전 계획]\nbrief 앞부분: ${String(p.brief || '').slice(0, 1500)}\ntasks: ${JSON.stringify(p.tasks || [])}\nmodels: ${JSON.stringify((p.models || []).map(({ memberId, model }) => ({ memberId, model })))}\n\n[사용자 수정 요청]\n${feedback}\n이 요청을 반영해 계획 전체를 다시 낸다.`
    : '';
  const note = '[킥오프 결과로 계획 세우기]\n지금은 킥오프 답변을 받아 실행 계획을 세우는 단계다. 이 계획은 사용자 승인 후 그대로 실행된다.';
  const message = `[프로젝트 목표]\n${p.goal}${attachmentNote(p)}\n\n[킥오프 질문과 사용자 답변]\n${qa}\n\n[이 방 팀원]\n${roster(members)}\n\n[고를 수 있는 모델]
${models.map((m) => `- ${m.key}: ${m.desc}, 사용량 ${m.usage}`).join('\n')}${prev}

[할 일]
1. brief: 모든 팀원이 따를 프로젝트 브리프(Markdown). 목표, 대상, 결과물과 형식, 톤·스타일, 반드시 지킬 것, 하지 말 것, 마감, 결정사항을 담는다. 사용자가 비워 둔 항목은 기본값으로 정하고 "(기본값)"이라고 표시한다. 첨부 파일이 있으면 "참고 자료" 항목에 파일 경로와 핵심 내용을 적는다.
2. tasks: 작업 보드. 작업 3~8개. 각 작업은 담당 1명(owner, 팀원 id), 결과물(deliverable: 형식과 파일 이름), 완료 기준(done), 선행 작업(dependsOn). 꼭 필요한 팀원만 쓴다. 마지막 작업은 팀장의 결과 취합이다.
3. models: 팀장(leader)과 작업을 맡은 팀원 각각의 업무 난이도(1~5)와 중요도(1~5)를 판단해 모델을 고른다.
   - 난이도와 중요도가 모두 3 이하면 sonnet.
   - 어느 하나라도 4 이상이거나, 결과물의 최종 품질을 좌우하는 역할이면 opus.${hasFable ? '\n   - 난이도 5이면서 중요도 5이고 opus로도 부족할 때만 fable.' : ''}
   - 사용자가 사용량 절약을 우선한다고 답했으면 한 단계씩 낮춘다.
   - reason에 판단 근거를 한 줄로 쓴다.
4. message: 사용자에게 할 3줄 이내 요약 (누가 무엇을 하는지, 모델 배정의 핵심).
설명 없이 JSON만 출력한다:
{"title":"프로젝트 이름","brief":"# 제목\\n...","tasks":[{"id":"T1","title":"작업","owner":"팀원 id","deliverable":"결과물","done":"완료 기준","dependsOn":[]}],"models":[{"memberId":"leader","difficulty":3,"importance":5,"model":"opus","reason":"근거"}],"message":"요약"}`;

  (async () => {
    try {
      const { data, reply } = await leaderJson(roomId, leader, note, message, { readFiles: (p.attachments || []).length > 0 });
      const valid = new Set(members.map((m) => m.id));
      const allowed = new Set(models.map((m) => m.key));
      const tasks = (Array.isArray(data.tasks) ? data.tasks : [])
        .filter((t) => t && valid.has(t.owner) && str(t.title, 200))
        .slice(0, 10)
        .map((t, i) => ({
          id: /^T\d+$/.test(String(t.id)) ? String(t.id) : `T${i + 1}`,
          title: str(t.title, 200),
          owner: t.owner,
          deliverable: str(t.deliverable, 300),
          done: str(t.done, 300),
          dependsOn: (Array.isArray(t.dependsOn) ? t.dependsOn : []).map(String).slice(0, 6),
          status: 'todo',
        }));
      if (!tasks.length) throw new Error('팀장이 작업 보드를 만들지 못했습니다.');
      const needed = [LEADER_ID, ...new Set(tasks.map((t) => t.owner))].filter((v, i, a) => a.indexOf(v) === i);
      const given = Object.fromEntries((Array.isArray(data.models) ? data.models : []).filter((m) => m && valid.has(m.memberId)).map((m) => [m.memberId, m]));
      const plan = needed.map((id) => {
        const g = given[id] || {};
        const key = allowed.has(g.model) ? g.model : g.model === 'fable' ? 'opus' : defaultKey(all[id]);
        return {
          memberId: id,
          difficulty: clamp(g.difficulty || 3, 1, 5),
          importance: clamp(g.importance || 3, 1, 5),
          model: key,
          suggested: key,
          reason: str(g.reason, 200) || '팀장 판단 근거 없음 (기본 모델)',
        };
      });
      db.updateProject(roomId, {
        status: 'approval',
        title: str(data.title, 40) || undefined,
        brief: str(data.brief, 12000),
        tasks,
        models: plan,
      });
      postAgent(
        roomId,
        LEADER_ID,
        `${str(data.message, 800) || '계획을 세웠습니다.'}\n\n아래 카드에서 작업 보드와 팀원별 모델 배정을 확인해 주세요. 모델은 바꿀 수 있고, 승인하시면 바로 시작합니다.`,
        { project: 'plan', model: reply.model, durationMs: reply.durationMs, tokens: reply.usage.inputTokens + reply.usage.outputTokens },
      );
    } catch (err) {
      db.updateProject(roomId, { status: feedback ? 'approval' : 'answering' });
      if (!/중단/.test(String(err.message))) postSystem(roomId, `계획을 세우지 못했습니다. ${err.message}`, { error: true });
    }
    emit(roomId);
  })();
  return db.getProject(roomId);
}

// ---------- 3) 승인 → 시작 ----------
export function approvePlan(roomId, choices = {}) {
  const p = db.getProject(roomId);
  if (!p || p.status !== 'approval') throw httpError(409, '지금은 승인할 계획이 없습니다.');
  const { room, all } = roomContext(roomId);
  const allowed = new Set(allowedModels().map((m) => m.key));
  const models = (p.models || []).map((m) => ({ ...m, model: allowed.has(choices[m.memberId]) ? choices[m.memberId] : m.model }));
  const changed = models.filter((m) => m.model !== m.suggested);
  const next = db.updateProject(roomId, { status: 'running', models, approvedAt: new Date().toISOString() });

  // 브리프는 방 폴더에도 저장해 팀원이 언제든 열어 볼 수 있게 한다.
  try {
    fs.writeFileSync(path.join(ensureRoomDir(room), BRIEF_FILE), `${next.brief || ''}\n`, 'utf8');
  } catch (err) {
    console.warn(`[프로젝트] 브리프 저장 실패: ${err.message}`);
  }

  const summary = models.map((m) => `${all[m.memberId]?.name || m.memberId} ${MODEL_INFO[m.model]?.label || m.model}`).join(', ');
  postUser(roomId, `[계획 승인] 모델 배정: ${summary}${changed.length ? ` (직접 바꾼 것: ${changed.map((m) => all[m.memberId]?.name).join(', ')})` : ''}`);
  emit(roomId);

  startLeaderTask(roomId, {
    reason: 'project_start',
    maxRuns: Math.min(30, Math.max(settings.chat?.maxAgentRunsPerRequest || 10, (next.tasks || []).length * 2 + 4)),
    instruction: `[프로젝트 시작]
사용자가 킥오프 계획과 모델 배정을 승인했다. 작업 보드 순서대로 시작하라.
- 선행 작업이 없는 작업의 담당 팀원을 @멘션해 맡긴다. 여러 명이면 한 번에 부른다.
- 맡길 때는 목표, 결과물 형식과 파일 이름, 완료 기준, 참고할 것(브리프 파일 ${BRIEF_FILE}, 선행 결과물), 하지 말 것을 구체적으로 쓴다.
- 팀원 결과가 돌아오면 다음 작업을 맡긴다. 네가 맡은 작업은 직접 한다.
- 중간 검토는 하지 않는다. 검수는 모든 작업이 끝난 뒤 사용자가 요청하면 한 번만 한다.
- 모든 작업이 끝나면 결과 파일 목록과 요약을 보고하고, 사용자에게 "최종 검수"를 눌러 달라고 안내한다.`,
  });
  return next;
}

// ---------- 4) 진행 중 ----------
// 팀원이 이번 프로젝트에서 쓸 모델 (승인된 배정이 있을 때만)
export function projectModelFor(roomId, memberId) {
  const p = db.getProject(roomId);
  if (!p || !['running', 'reviewing', 'reviewed'].includes(p.status)) return null;
  const m = (p.models || []).find((x) => x.memberId === memberId);
  return m ? modelId(m.model) : null;
}

const STATUS_LABEL = { todo: '할 일', doing: '진행 중', done: '완료' };

// 팀원 시스템 프롬프트에 붙일 프로젝트 안내
export function projectNote(roomId, memberId) {
  const p = db.getProject(roomId);
  if (!p || !['running', 'reviewing', 'reviewed'].includes(p.status)) return '';
  const all = people();
  const mine = (p.models || []).find((x) => x.memberId === memberId);
  const brief = String(p.brief || '');
  const lines = [
    `[진행 중인 프로젝트: ${p.title}]`,
    `- 브리프 전문은 방 폴더의 ${BRIEF_FILE} 파일에 있다. 모든 결과물은 브리프를 따른다.`,
    ...(p.attachments?.length ? [`- 사용자가 킥오프에 첨부한 참고 파일: ${p.attachments.map((a) => a.path).join(', ')} (필요하면 Read로 연다)`] : []),
    brief.length > 3500 ? `${brief.slice(0, 3500)}\n…(이하 ${BRIEF_FILE} 참고)` : brief,
    '',
    '[작업 보드]',
    ...(p.tasks || []).map(
      (t) =>
        `- ${t.id} [${STATUS_LABEL[t.status] || t.status}] ${t.title} · 담당 ${all[t.owner]?.name || t.owner} · 결과물: ${t.deliverable || '-'} · 완료 기준: ${t.done || '-'}${t.dependsOn?.length ? ` · 선행: ${t.dependsOn.join(', ')}` : ''}`,
    ),
    '',
    '[작업 보드 규칙]',
    '- 네 작업을 끝내면 답변 마지막 줄에 [완료: T번호] 를 적는다. 여러 개면 [완료: T1, T2]. 시작만 했으면 [진행: T번호].',
    '- 중간 검토를 요청하지 않는다. 검수는 최종 단계에서 팀장이 한 번 한다.',
  ];
  if (mine) lines.push(`- 이번 프로젝트에서 너의 난이도 ${mine.difficulty}/5, 중요도 ${mine.importance}/5로 판단되어 ${MODEL_INFO[mine.model]?.label || mine.model} 모델로 일한다.`);
  return lines.join('\n');
}

// 답변 속 [완료: T1] [진행: T2] 표시를 작업 보드에 반영한다.
export function applyTaskMarkers(roomId, text) {
  const p = db.getProject(roomId);
  if (!p || !['running', 'reviewing', 'reviewed'].includes(p.status) || !p.tasks?.length) return;
  const re = /\[(완료|진행)\s*:?\s*((?:T\d+[\s,·]*)+)\]/g;
  let changed = false;
  const tasks = p.tasks.map((t) => ({ ...t }));
  for (const m of String(text || '').matchAll(re)) {
    const status = m[1] === '완료' ? 'done' : 'doing';
    for (const id of m[2].match(/T\d+/g) || []) {
      const t = tasks.find((x) => x.id === id);
      if (t && t.status !== 'done' && t.status !== status) {
        t.status = status;
        changed = true;
      }
    }
  }
  if (changed) {
    db.updateProject(roomId, { tasks });
    emit(roomId);
  }
}

export function setTaskStatus(roomId, taskId, status) {
  const p = db.getProject(roomId);
  if (!p?.tasks) throw httpError(404, '작업 보드가 없습니다.');
  if (!STATUS_LABEL[status]) throw httpError(400, '알 수 없는 상태입니다.');
  const tasks = p.tasks.map((t) => (t.id === taskId ? { ...t, status } : t));
  db.updateProject(roomId, { tasks });
  emit(roomId);
  return db.getProject(roomId);
}

// ---------- 5) 최종 검수와 마무리 ----------
export function requestFinalReview(roomId) {
  const p = db.getProject(roomId);
  if (!p || !['running', 'reviewed'].includes(p.status)) throw httpError(409, '진행 중인 프로젝트가 없습니다.');
  roomContext(roomId);
  const next = db.updateProject(roomId, { status: 'reviewing' });
  postUser(roomId, '[최종 검수 요청]');
  emit(roomId);
  startLeaderTask(roomId, {
    reason: 'final_review',
    maxRuns: Math.min(20, (next.tasks || []).length + 4),
    instruction: `[최종 검수]
사용자가 최종 검수를 요청했다. 이번 프로젝트의 검수는 이번 한 번뿐이다.
1. 방 폴더의 결과물 파일을 직접 열어 브리프(${BRIEF_FILE})와 각 작업의 완료 기준에 맞는지 확인한다.
2. 채점 기준: 브리프 충족 / 완성도 / 결과물끼리의 일관성(톤·디자인·용어) / 사실 오류와 출처 / 바로 쓸 수 있는지.
3. 작업마다 "통과" 또는 "수정 필요"와 이유를 표로 정리한다.
4. 꼭 고쳐야 할 것은 담당 팀원을 @멘션해 한 번만 고치게 한다. 사소한 것은 네가 직접 고친다.
5. 마지막에 결과 파일 목록과 5줄 이내 요약을 보고한다.`,
  });
  return next;
}

export function onFinalReviewDone(roomId) {
  const p = db.getProject(roomId);
  if (p?.status === 'reviewing') {
    db.updateProject(roomId, { status: 'reviewed' });
    emit(roomId);
  }
}

// 검수가 중단되거나 실패하면 진행 중 상태로 돌린다 (다시 검수를 누를 수 있게).
export function onFinalReviewFailed(roomId) {
  const p = db.getProject(roomId);
  if (p?.status === 'reviewing') {
    db.updateProject(roomId, { status: 'running' });
    emit(roomId);
  }
}

export function finishProject(roomId) {
  const p = db.getProject(roomId);
  if (!p) throw httpError(404, '프로젝트가 없습니다.');
  db.updateProject(roomId, { status: 'done', finishedAt: new Date().toISOString() });
  postSystem(roomId, `프로젝트 "${p.title}"를 마쳤습니다. 이후 대화는 기본 모델로 진행됩니다.`);
  emit(roomId);
  return db.getProject(roomId);
}

// 정리 중인 킥오프 질문·계획 생성을 멈춘다.
export function cancelGeneration(roomId) {
  const c = generating.get(roomId);
  if (!c) return false;
  c.abort();
  return true;
}
