// 단체방 프로젝트 진행 (2단계: 팀으로 일하기)
// 1) 킥오프: (선택) 팀장이 각 파트 질문을 모은다. 기본은 질문 없이 팀장 판단으로 바로 계획
// 2) 계획: 팀장이 브리프·작업 보드(=최종 보고서의 섹션)·팀원별 모델(난이도·중요도 판단)을 짠다
// 3) 승인: 사용자가 모델 배정을 확인·수정하고 승인해야 시작된다 (킥오프에서 자동 승인을 고를 수 있다)
// 4) 진행 (사용자 개입 없이 팀이 알아서):
//    회의 — 담당 팀원이 짧게 코멘트·서로 요청(@멘션) → 요청받은 팀원 답변 → 팀장이 결정사항 정리
//    작성 — 담당자가 각자 섹션 파일만 쓴다 (동시에, 선행 작업 순서대로)
//    상호 피드백 — 서로의 섹션에 꼭 필요한 지적만 1회 → 담당자가 반영
//    취합 — 팀장이 요약만 쓰고 Team AG가 섹션을 이어 붙여 최종 보고서 1개(.md + .html)로 만든다
// 5) 사용자에게는 최종 보고 메시지 하나와 보고서 파일만 보인다 (회의·작성 과정은 접힌 기록)
import fs from 'node:fs';
import path from 'node:path';
import * as db from './db.mjs';
import { ask } from './claude.mjs';
import { loadPersonas, buildSystemPrompt } from './personas.mjs';
import { broadcast } from './events.mjs';
import { ensureRoomDir, insideDir, fileInfo, OUTPUTS_DIR } from './workspace.mjs';
import { startLeaderTask, runTask, newTaskChain, findMentions, usageBlocked, fiveHourPercent, WORK_DIR, runDesignTeam, pickJamDesigners, isDesigner } from './orchestrator.mjs';
import { reportHtml } from './markdown.mjs';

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
  // 내부 진행 메시지는 프로젝트 스레드에 단다.
  const threadId = meta.internal ? db.getProject(roomId)?.threadId || null : null;
  const msg = db.addMessage({ roomId, authorKind: 'agent', authorId: memberId, text, meta, threadId });
  broadcast('message', msg);
  if (threadId) broadcast('thread', db.threadSummary(roomId, threadId));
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
  return members.map((m) => `- ${m.id}: ${m.name} (${m.role})${m.perspective ? ` — 관점: ${m.perspective}` : ''}`).join('\n');
}

// 첨부 파일 목록을 프롬프트용 글로
function attachmentNote(p) {
  const list = p?.attachments || [];
  if (!list.length) return '';
  return `\n\n[사용자가 킥오프에 첨부한 파일]\n${list.map((a) => `- ${a.path} (${a.name})${a.unzipped ? ` — zip은 서버가 ${a.unzipped.dir}/ 에 풀었다. ${a.unzipped.outline} 만 읽고 판단한다` : ''}`).join('\n')}\nRead 도구로 모두 열어 내용을 확인한 뒤 판단한다 (zip은 목차만, 100KB 넘는 파일은 필요한 부분만). 이미지·PDF도 Read로 볼 수 있다. 파일에서 이미 알 수 있는 것은 다시 묻지 않는다.`;
}

async function leaderJson(roomId, leader, note, message, { readFiles = false, effort = 'medium' } = {}) {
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
      effort,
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
export function startKickoff(roomId, goalText, attachments = [], { skipQuestions = true, autoApprove = false } = {}) {
  const goal = str(goalText, 4000);
  if (!goal) throw httpError(400, '프로젝트 목표를 적어 주세요.');
  const { leader, members } = roomContext(roomId);
  const cur = db.getProject(roomId);
  if (cur && ['asking', 'planning', 'reviewing'].includes(cur.status)) throw httpError(409, '팀장이 이미 정리 중입니다. 잠시 기다려 주세요.');
  if (cur && ['running', 'paused'].includes(cur.status)) throw httpError(409, '진행 중인 프로젝트가 있습니다. 먼저 마쳐 주세요.');

  db.startProject(roomId, { title: goal.slice(0, 30), goal });
  const kmsg = db.addMessage({ roomId, authorKind: 'user', text: `[킥오프] ${goal}`, attachments });
  broadcast('message', kmsg);
  // 킥오프 메시지가 이 프로젝트의 스레드가 된다 (회의·작성·피드백 대화가 여기에 달린다)
  const started = db.updateProject(roomId, { attachments, autoApprovePlan: Boolean(autoApprove), skipQuestions: Boolean(skipQuestions), threadId: kmsg.id });
  emit(roomId);
  if (skipQuestions) {
    // 질문 없이 팀장 판단으로 바로 계획을 세운다.
    db.updateProject(roomId, { questions: [], answers: {} });
    return makePlan(roomId);
  }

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
  const note = '[킥오프 결과로 계획 세우기]\n지금은 실행 계획을 세우는 단계다. 승인되면 팀이 사용자 개입 없이 회의 → 섹션 작성 → 상호 피드백 → 보고서 1개 취합 순서로 진행한다.';
  const qaBlock = qa
    ? `[킥오프 질문과 사용자 답변]\n${qa}`
    : '[킥오프 질문 없음]\n사용자는 질문 없이 팀장 판단으로 진행하길 원한다. 목표와 첨부로 판단하고, 정해지지 않은 것은 합리적으로 가정해 브리프에 "(가정)"으로 표시한다.';
  const message = `[프로젝트 목표]\n${p.goal}${attachmentNote(p)}\n\n${qaBlock}\n\n[이 방 팀원]\n${roster(members)}\n\n[고를 수 있는 모델]
${models.map((m) => `- ${m.key}: ${m.desc}, 사용량 ${m.usage}`).join('\n')}${prev}

[할 일]
1. brief: 모든 팀원이 따를 프로젝트 브리프(Markdown). 목표, 대상, 결과물과 형식, 톤·스타일, 반드시 지킬 것, 하지 말 것, 마감, 결정사항을 담는다. 사용자가 비워 둔 항목은 기본값으로 정하고 "(기본값)"이라고 표시한다. 첨부 파일이 있으면 "참고 자료" 항목에 파일 경로와 핵심 내용을 적는다.
2. tasks: 작업 보드. 결과는 최종 보고서 1개로 합쳐지므로, 작업은 대부분 그 보고서의 "섹션"이다.
   - 작업 2~6개. 각 작업은 담당 1명(owner, 팀원 id), 섹션 제목(title), 담을 내용(deliverable), 완료 기준(done), 선행 작업(dependsOn).
   - kind: 보고서 섹션이면 "section", 디자인 시안(HTML)·코드처럼 별도 파일이 꼭 필요하면 "file".
   - 꼭 필요한 팀원만 쓴다. 같은 팀원에게 작업을 둘 이상 주지 말고 하나로 합친다. "취합" 작업은 넣지 않는다 (자동으로 한다).${jamHint(members)}
3. models: 팀장(leader)과 작업을 맡은 팀원 각각의 업무 난이도(1~5)와 중요도(1~5)를 판단해 모델을 고른다. 사용량이 한정돼 있으니 아껴 쓴다.
   - 기본은 sonnet. 문서 작성·조사·정리는 sonnet으로 충분하다.
   - opus는 팀장(회의 정리·최종 요약)과, 난이도 5이거나 결과 품질을 결정적으로 좌우하는 팀원 1명까지만.${hasFable ? '\n   - fable은 난이도 5이면서 중요도 5이고 opus로도 부족할 때만.' : ''}
   - 사용자가 사용량 절약을 우선한다고 했으면 전원 sonnet.
   - reason에 판단 근거를 한 줄로 쓴다.
4. message: 사용자에게 할 3줄 이내 요약 (누가 무엇을 하는지, 모델 배정의 핵심).
설명 없이 JSON만 출력한다:
{"title":"프로젝트 이름","brief":"# 제목\\n...","tasks":[{"id":"T1","title":"섹션 제목","owner":"팀원 id","kind":"section","deliverable":"담을 내용","done":"완료 기준","dependsOn":[]}],"models":[{"memberId":"leader","difficulty":3,"importance":5,"model":"opus","reason":"근거"}],"message":"요약"}`;

  (async () => {
    try {
      const { data, reply } = await leaderJson(roomId, leader, note, message, { readFiles: (p.attachments || []).length > 0, effort: 'high' });
      const valid = new Set(members.map((m) => m.id));
      const allowed = new Set(models.map((m) => m.key));
      const tasks = (Array.isArray(data.tasks) ? data.tasks : [])
        .filter((t) => t && valid.has(t.owner) && str(t.title, 200))
        .slice(0, 8)
        .map((t, i) => ({
          id: /^T\d+$/.test(String(t.id)) ? String(t.id) : `T${i + 1}`,
          title: str(t.title, 200),
          owner: t.owner,
          kind: t.kind === 'file' ? 'file' : 'section',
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
        const key = allowed.has(g.model) ? g.model : g.model === 'fable' ? 'opus' : id === LEADER_ID ? defaultKey(all[id]) : 'sonnet';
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
      const autoGo = db.getProject(roomId)?.autoApprovePlan;
      postAgent(
        roomId,
        LEADER_ID,
        `${str(data.message, 800) || '계획을 세웠습니다.'}\n\n${autoGo ? '킥오프에서 자동 승인을 고르셔서 바로 시작합니다. 최종 보고서가 나오면 알려 드릴게요.' : '아래 카드에서 작업 보드와 팀원별 모델 배정을 확인해 주세요. 모델은 바꿀 수 있고, 승인하시면 팀이 회의부터 보고서까지 알아서 진행합니다.'}`,
        { project: 'plan', model: reply.model, durationMs: reply.durationMs, tokens: reply.usage.inputTokens + reply.usage.outputTokens },
      );
      if (autoGo) {
        emit(roomId);
        approvePlan(roomId, {});
        return;
      }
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
  const next = db.updateProject(roomId, {
    status: 'running',
    models,
    approvedAt: new Date().toISOString(),
    stage: 'meeting',
    usage: { calls: 0, tokens: 0, fiveStart: fiveHourPercent() },
  });

  // 브리프는 방 폴더에도 저장해 팀원이 언제든 열어 볼 수 있게 한다.
  try {
    fs.writeFileSync(path.join(ensureRoomDir(room), BRIEF_FILE), `${next.brief || ''}\n`, 'utf8');
  } catch (err) {
    console.warn(`[프로젝트] 브리프 저장 실패: ${err.message}`);
  }

  const summary = models.map((m) => `${all[m.memberId]?.name || m.memberId} ${MODEL_INFO[m.model]?.label || m.model}`).join(', ');
  postUser(roomId, `[계획 승인] 모델 배정: ${summary}${changed.length ? ` (직접 바꾼 것: ${changed.map((m) => all[m.memberId]?.name).join(', ')})` : ''}`);
  db.updateProject(roomId, { stage: 'meeting' });
  emit(roomId);
  runPipeline(roomId);
  return db.getProject(roomId);
}

// ---------- 4) 진행 중 ----------
// 팀원이 이번 프로젝트에서 쓸 모델 (승인된 배정이 있을 때만)
export function projectModelFor(roomId, memberId) {
  const p = db.getProject(roomId);
  if (!p || !['running', 'paused', 'reviewing', 'reviewed'].includes(p.status)) return null;
  const m = (p.models || []).find((x) => x.memberId === memberId);
  return m ? modelId(m.model) : null;
}

const STATUS_LABEL = { todo: '할 일', doing: '진행 중', done: '완료' };

// 팀원 시스템 프롬프트에 붙일 프로젝트 안내
export function projectNote(roomId, memberId) {
  const p = db.getProject(roomId);
  if (!p || !['running', 'paused', 'reviewing', 'reviewed'].includes(p.status)) return '';
  const all = people();
  const mine = (p.models || []).find((x) => x.memberId === memberId);
  const brief = String(p.brief || '');
  const lines = [
    `[진행 중인 프로젝트: ${p.title}]`,
    `- 브리프 전문은 방 폴더의 ${BRIEF_FILE} 파일에 있다. 모든 결과물은 브리프를 따른다.`,
    ...(p.attachments?.length ? [`- 사용자가 킥오프에 첨부한 참고 파일: ${p.attachments.map((a) => (a.unzipped ? `${a.path} (서버가 ${a.unzipped.dir}/ 에 풀어 둠, 목차 ${a.unzipped.outline}${(a.unzipped.digests || []).length ? `·공용 자료 ${a.unzipped.digests.join(', ')}` : ''} 먼저)` : a.path)).join(', ')} (필요하면 Read로 연다)`] : []),
    brief.length > 3500 ? `${brief.slice(0, 3500)}\n…(이하 ${BRIEF_FILE} 참고)` : brief,
    '',
    '[작업 보드]',
    ...(p.tasks || []).map(
      (t) =>
        `- ${t.id} [${STATUS_LABEL[t.status] || t.status}] ${t.title} · 담당 ${all[t.owner]?.name || t.owner} · 결과물: ${t.deliverable || '-'} · 완료 기준: ${t.done || '-'}${t.dependsOn?.length ? ` · 선행: ${t.dependsOn.join(', ')}` : ''}`,
    ),
    '',
    '[진행 방식]',
    '- 결과는 최종 보고서 1개로 합쳐진다. 섹션 초안은 work/sections 폴더에 있다.',
    '- 네 작업을 끝내면 답변 마지막 줄에 [완료: T번호] 를 적는다.',
    ...(p.meetingNotes ? ['', '[회의 결정사항]', String(p.meetingNotes).slice(0, 2500)] : []),
    ...(p.finalReport ? [`- 최종 보고서: ${p.finalReport.md}`] : []),
  ];
  if (mine) lines.push(`- 이번 프로젝트에서 너의 난이도 ${mine.difficulty}/5, 중요도 ${mine.importance}/5로 판단되어 ${MODEL_INFO[mine.model]?.label || mine.model} 모델로 일한다.`);
  return lines.join('\n');
}

// 답변 속 [완료: T1] [진행: T2] 표시를 작업 보드에 반영한다.
export function applyTaskMarkers(roomId, text) {
  const p = db.getProject(roomId);
  if (!p || !['running', 'paused', 'reviewing', 'reviewed'].includes(p.status) || !p.tasks?.length) return;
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
  if (!p || p.status !== 'reviewed') throw httpError(409, '최종 보고서가 나온 뒤에 추가 검수를 할 수 있습니다.');
  roomContext(roomId);
  const next = db.updateProject(roomId, { status: 'reviewing' });
  postUser(roomId, '[최종 검수 요청]');
  emit(roomId);
  startLeaderTask(roomId, {
    reason: 'final_review',
    threadId: next.threadId || null,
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
  const pl = pipelines.get(roomId);
  if (pl) pl.stopped = true;
  const c = generating.get(roomId);
  if (!c) return Boolean(pl);
  c.abort();
  return true;
}


// =====================================================================
// 진행 파이프라인: 회의 → 섹션 작성 → 상호 피드백 → 보고서 1개 취합
// =====================================================================
const pipelines = new Map(); // roomId → { stopped }
const STAGES = ['meeting', 'work', 'feedback', 'compile'];
export const STAGE_LABEL = { meeting: '팀 회의', work: '섹션 작성', feedback: '상호 피드백', compile: '보고서 정리' };
const commentModel = () => settings.models?.comment || 'sonnet';
const fileSlug = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').slice(0, 40) || '보고서';
const sectionPath = (t) => `${WORK_DIR}/sections/${t.id}_${fileSlug(t.title)}.md`;
const COMMENT_OPTS = (phase, chain) => ({ model: commentModel(), effort: 'low', noTools: true, maxTurns: 2, internal: true, phase, noTranscript: true, fresh: true, noSession: true, chain });

// 이 프로젝트에 Team AG가 쓴 양을 모은다 (호출 수, 토큰)
function track(roomId, results) {
  const list = (Array.isArray(results) ? results : [results]).filter(Boolean);
  if (!list.length) return;
  const p = db.getProject(roomId);
  if (!p) return;
  // 디자인 잼처럼 여러 번 부른 결과는 r.usage에 합계가 있다
  const calls = (p.usage?.calls || 0) + list.reduce((a, r) => a + (r.usage ? r.usage.calls : r.message ? 1 : 0), 0);
  const tokens = (p.usage?.tokens || 0) + list.reduce((a, r) => a + (r.usage ? r.usage.tokens : r.message?.meta?.tokens || 0), 0);
  db.updateProject(roomId, { usage: { ...(p.usage || {}), calls, tokens } });
}

function readRoomFile(roomId, rel) {
  const room = db.getRoom(roomId);
  if (!room) return null;
  const full = path.join(ensureRoomDir(room), rel);
  try {
    return fs.readFileSync(full, 'utf8');
  } catch {
    return null;
  }
}

function writeRoomFile(roomId, rel, text) {
  const room = db.getRoom(roomId);
  const full = path.join(ensureRoomDir(room), rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
}

// 팀원에게 주는 공통 맥락 (브리프·회의 결정·작업 보드). 대화 기록 대신 이것만 준다 → 사용량 절약
function contextBlock(p) {
  const all = people();
  const brief = String(p.brief || '');
  return [
    `[프로젝트: ${p.title}]`,
    `목표: ${p.goal}`,
    '',
    '[브리프]',
    brief.length > 4000 ? `${brief.slice(0, 4000)}\n…(전문: ${BRIEF_FILE})` : brief,
    ...(p.attachments?.length ? ['', `[사용자 첨부] ${p.attachments.map((a) => (a.unzipped ? `${a.path} (서버가 ${a.unzipped.dir}/ 에 풀어 둠, 목차 ${a.unzipped.outline}${(a.unzipped.digests || []).length ? `·공용 자료 ${a.unzipped.digests.join(', ')}` : ''} 먼저)` : a.path)).join(', ')} (필요하면 Read)`] : []),
    ...(p.meetingNotes ? ['', '[회의 결정사항]', String(p.meetingNotes).slice(0, 3000)] : []),
    '',
    '[작업 보드]',
    ...(p.tasks || []).map((t) => `- ${t.id} ${t.title} · 담당 ${all[t.owner]?.name || t.owner} · ${t.deliverable || ''}`),
  ].join('\n');
}

function pause(roomId, reason) {
  const p = db.getProject(roomId);
  if (!p || p.status !== 'running') return;
  const tasks = (p.tasks || []).map((t) => (t.status === 'doing' ? { ...t, status: 'todo' } : t));
  db.updateProject(roomId, { status: 'paused', pausedReason: reason, tasks });
  postSystem(roomId, `프로젝트를 잠시 멈췄습니다 (${reason}). 아래 프로젝트 바의 "이어서 진행"을 누르면 멈춘 단계(${STAGE_LABEL[p.stage] || p.stage})부터 다시 합니다.`);
  emit(roomId);
}

export async function runPipeline(roomId) {
  if (pipelines.has(roomId)) return;
  const ctl = { stopped: false };
  pipelines.set(roomId, ctl);
  try {
    for (;;) {
      const p = db.getProject(roomId);
      if (!p || p.status !== 'running') return;
      const stage = STAGES.includes(p.stage) ? p.stage : 'meeting';
      const blocked = usageBlocked();
      if (blocked) return pause(roomId, `5시간 사용량 ${blocked.now}%, 멈춤 기준 ${blocked.limit}%`);
      let ok = false;
      try {
        if (stage === 'meeting') ok = await stageMeeting(roomId, ctl);
        else if (stage === 'work') ok = await stageWork(roomId, ctl);
        else if (stage === 'feedback') ok = await stageFeedback(roomId, ctl);
        else ok = await stageCompile(roomId, ctl);
      } catch (err) {
        console.warn(`[프로젝트] ${stage} 단계 오류: ${err.stack || err.message}`);
        postSystem(roomId, `${STAGE_LABEL[stage]} 단계에서 문제가 생겼습니다. ${err.message}`, { error: true });
      }
      if (ctl.stopped) return pause(roomId, '사용자가 중단');
      if (ok === 'paused') return;
      if (!ok) return pause(roomId, `${STAGE_LABEL[stage]} 단계에서 문제가 생김`);
      if (stage === 'compile') return;
    }
  } finally {
    pipelines.delete(roomId);
  }
}

export function resumeProject(roomId) {
  const p = db.getProject(roomId);
  if (!p || p.status !== 'paused') throw httpError(409, '멈춘 프로젝트가 없습니다.');
  db.updateProject(roomId, { status: 'running', pausedReason: '' });
  postUser(roomId, `[이어서 진행] ${STAGE_LABEL[p.stage] || ''} 단계부터`);
  emit(roomId);
  runPipeline(roomId);
  return db.getProject(roomId);
}

// 서버가 다시 켜지면, 돌던 프로젝트는 멈춤 상태로 둔다 (사용자가 이어서 진행).
export function recoverProjects() {
  for (const p of db.listProjects()) {
    if (['running', 'asking', 'planning'].includes(p.status)) {
      db.updateProject(p.roomId, { status: p.status === 'running' ? 'paused' : 'cancelled', pausedReason: 'Team AG가 다시 켜짐' });
    }
    if (p.status === 'reviewing') db.updateProject(p.roomId, { status: 'reviewed' });
  }
}

// ---------- 회의 ----------
async function stageMeeting(roomId, ctl) {
  const p = db.getProject(roomId);
  const all = people();
  const room = db.getRoom(roomId);
  const roomMembers = room.memberIds.map((id) => all[id]).filter(Boolean);
  const owners = [...new Set((p.tasks || []).map((t) => t.owner))].filter((id) => id !== LEADER_ID && all[id]);
  if (owners.length <= 1) {
    // 일하는 팀원이 한 명뿐이면 회의는 건너뛴다 (사용량 절약). 브리프만으로 바로 작업.
    db.updateProject(roomId, { stage: 'work' });
    emit(roomId);
    return true;
  }
  const chain = newTaskChain(roomId, db.getProject(roomId)?.threadId || null);
  const ctx = contextBlock(p);
  postAgent(
    roomId,
    LEADER_ID,
    `회의를 시작합니다. **${p.title}**\n${(p.tasks || []).map((t) => `- ${t.id} ${t.title} → @${all[t.owner]?.name || t.owner}`).join('\n')}\n각자 맡은 파트 기준으로 진행 방향, 다른 파트에 필요한 것, 위험 요소를 짧게 말씀해 주세요.`,
    { internal: true, phase: 'meeting' },
  );

  // 1라운드: 담당 팀원이 동시에 짧게 코멘트 (도구 없이)
  const r1 = await Promise.all(
    owners.map((id) => {
      const mine = (p.tasks || []).filter((t) => t.owner === id).map((t) => `${t.id} ${t.title}`).join(', ');
      return runTask(
        roomId,
        id,
        `${ctx}\n\n[팀 회의 1라운드]\n팀장이 회의를 열었다. 너의 담당: ${mine}.\n네 전문 분야 관점에서 꼭 필요한 말만 8줄 이내로 한다:\n- 네 섹션을 어떤 방향으로 쓸지 1~2줄\n- 다른 팀원에게 필요한 정보나 맞춰야 할 것이 있으면 "@이름 요청 내용"\n- 놓치기 쉬운 위험 요소\n할 말이 없으면 "PASS"만 쓴다. 인사·요약·반복 금지.`,
        COMMENT_OPTS('meeting', chain),
      );
    }),
  );
  track(roomId, r1);
  if (ctl.stopped) return false;
  const log = r1.map((r, i) => ({ id: owners[i], text: r.ok ? r.text.trim() : '' })).filter((x) => x.text && x.text !== 'PASS');

  // 2라운드: 요청받은 팀원만 답한다
  const asks = {};
  for (const c of log) {
    for (const t of findMentions(c.text, roomMembers)) {
      if (t.id !== c.id && t.id !== LEADER_ID) (asks[t.id] = asks[t.id] || []).push(`${all[c.id]?.name}: ${c.text}`);
    }
  }
  const askIds = Object.keys(asks);
  if (askIds.length) {
    const r2 = await Promise.all(
      askIds.map((id) =>
        runTask(
          roomId,
          id,
          `${ctx}\n\n[팀 회의 2라운드]\n아래 팀원이 회의에서 너에게 요청했다.\n${asks[id].join('\n---\n')}\n\n요청에만 답한다. 6줄 이내. 답할 사람은 "@이름"으로 시작한다.`,
          COMMENT_OPTS('meeting', chain),
        ),
      ),
    );
    track(roomId, r2);
    if (ctl.stopped) return false;
    r2.forEach((r, i) => r.ok && r.text.trim() && log.push({ id: askIds[i], text: r.text.trim() }));
  }

  // 팀장 정리: 결정사항과 파트별 작성 지침
  const transcript = log.map((c) => `[${all[c.id]?.name}] ${c.text.slice(0, 1500)}`).join('\n\n') || '(팀원 코멘트 없음)';
  const wrap = await runTask(
    roomId,
    LEADER_ID,
    `${ctx}\n\n[회의 기록]\n${transcript}\n\n[회의 정리]\n회의를 마무리한다. 서로 다른 의견은 조율해 결정한다. 25줄 이내 Markdown으로:\n## 결정사항\n## 파트별 작성 지침 (담당자별 1~3줄: 꼭 담을 것, 다른 섹션과 겹치지 않게 할 것)\n## 보고서 전체 톤과 분량\n도구는 쓰지 않는다.`,
    { noTools: true, effort: 'medium', maxTurns: 2, internal: true, phase: 'meeting', noTranscript: true, fresh: true, chain },
  );
  track(roomId, wrap);
  if (ctl.stopped || !wrap.ok) return false;
  const notes = wrap.text.trim();
  try {
    writeRoomFile(roomId, BRIEF_FILE, `${p.brief || ''}\n\n---\n\n# 회의 결정사항\n\n${notes}\n`);
  } catch {
    /* 브리프 파일 갱신 실패는 무시 */
  }
  db.updateProject(roomId, { stage: 'work', meetingNotes: notes });
  emit(roomId);
  return true;
}

// ---------- 섹션 작성 ----------
function workInstruction(p, t, member) {
  const deps = (t.dependsOn || [])
    .map((d) => (p.tasks || []).find((x) => x.id === d))
    .filter(Boolean)
    .map((d) => `- ${d.id} ${d.title}: ${sectionPath(d)}`);
  const sp = sectionPath(t);
  const canWrite = member.capabilities.includes('files');
  return `${contextBlock(p)}
${deps.length ? `\n[먼저 끝난 섹션 (Read로 참고)]\n${deps.join('\n')}\n` : ''}
[네 작업: ${t.id} ${t.title}]
- 담을 내용: ${t.deliverable || '-'}
- 완료 기준: ${t.done || '-'}
- 팀의 결과는 최종 보고서 1개로 합쳐진다. 너는 네 섹션만 쓴다. 다른 섹션 내용은 반복하지 않는다.
${canWrite ? `- 섹션은 ${sp} 파일에 Markdown으로 쓴다. 첫 줄은 "## ${t.title}".` : '- 너는 파일을 쓸 수 없다. 섹션 전문을 답변으로 쓴다. 첫 줄은 "## ' + t.title + '".'}
- 분량: 한국어 2,000~5,000자. 표와 목록으로 핵심만. 근거가 필요한 숫자에는 출처를 단다.
${t.kind === 'file' ? `- 별도 결과물 파일(디자인 시안·코드 등)은 ${OUTPUTS_DIR} 폴더에 만들고, 섹션에는 그 파일 이름과 핵심 설명(10줄 이내)을 쓴다.\n` : ''}${member.capabilities.includes('shot') ? '- 디자이너 작업 순서(현재 화면 캡처 → 진단 → 스타일 DNA에서 3방향 → 시안 → 마지막에 캡처로 한 번 확인)를 지킨다. 분량 제한은 섹션 글에만 적용된다.\n' : ''}- 웹 조사는 꼭 필요한 만큼만(검색 5회 이내). 스크립트·변환기·미리보기 파일은 만들지 않는다. 임시 파일이 필요하면 ${WORK_DIR}/tmp 에 둔다.
- 끝나면 ${canWrite ? '답변은 3줄 이내 요약과' : '답변 마지막에'} [완료: ${t.id}] 를 쓴다.`;
}

// 방에 디자이너가 여럿이면 계획 단계에서 디자인 잼을 알려 준다
function jamHint(members) {
  const ds = members.filter(isDesigner);
  if (ds.length < 2 || !pickJamDesigners(ds)) return '';
  return `\n   - 이 방에는 디자이너가 ${ds.length}명 있다 (${ds.map((m) => m.name).join(', ')}). 디자인 과제는 대표 디자이너 1명에게 하나로 준다. 같은 차례에 다른 일이 없는 디자이너는 자동으로 "디자인 잼"(각자 시안 → 서로 비평 → 대표가 통합)에 참여한다. 같은 디자인을 디자이너별 과제로 쪼개지 않는다. 디자인이 결과의 핵심이 아니면 디자이너 과제를 만들지 않는다.`;
}

// 디자인 잼용 브리프: 과제 설명만 주고, 섹션 글은 잼이 끝난 뒤 서버가 정리한다.
function jamBrief(p, t) {
  const deps = (t.dependsOn || [])
    .map((d) => (p.tasks || []).find((x) => x.id === d))
    .filter(Boolean)
    .map((d) => `- ${d.id} ${d.title}: ${sectionPath(d)}`);
  return `${contextBlock(p)}
${deps.length ? `\n[먼저 끝난 섹션 (Read로 참고)]\n${deps.join('\n')}\n` : ''}
[디자인 과제: ${t.id} ${t.title}]
- 담을 내용: ${t.deliverable || '-'}
- 완료 기준: ${t.done || '-'}
- 웹 조사는 꼭 필요한 만큼만(검색 3회 이내).`;
}

// 이 과제를 디자인 잼으로 할지: 담당이 디자이너이고, 이번 차례에 다른 일이 없는 디자이너가 방에 더 있을 때
function jamTeamFor(roomId, t, wave, all) {
  const owner = all[t.owner];
  if (!isDesigner(owner)) return null;
  const room = db.getRoom(roomId);
  const busy = new Set(wave.filter((w) => w.id !== t.id).map((w) => w.owner));
  const free = (room?.memberIds || []).map((id) => all[id]).filter((m) => isDesigner(m) && m.id !== owner.id && !busy.has(m.id));
  return free.length ? pickJamDesigners([owner, ...free], owner.id) : null;
}

async function stageWork(roomId, ctl) {
  const all = people();
  const chain = newTaskChain(roomId, db.getProject(roomId)?.threadId || null);
  for (;;) {
    const p = db.getProject(roomId);
    const pending = (p.tasks || []).filter((t) => t.status !== 'done');
    if (!pending.length) break;
    const blocked = usageBlocked();
    if (blocked) {
      pause(roomId, `5시간 사용량 ${blocked.now}%, 멈춤 기준 ${blocked.limit}%`);
      return 'paused';
    }
    const doneIds = new Set((p.tasks || []).filter((t) => t.status === 'done').map((t) => t.id));
    const known = new Set((p.tasks || []).map((t) => t.id));
    let wave = pending.filter((t) => (t.dependsOn || []).every((d) => doneIds.has(d) || !known.has(d)));
    if (!wave.length) wave = pending; // 순환 의존이면 남은 것을 한꺼번에
    // 같은 팀원 작업은 한 번에 하나만 (같은 레인에서 순서대로 돈다)
    const ids = new Set(wave.map((t) => t.id));
    db.updateProject(roomId, { tasks: p.tasks.map((t) => (ids.has(t.id) ? { ...t, status: 'doing' } : t)) });
    emit(roomId);
    const jamUsed = new Set();
    const results = await Promise.all(
      wave.map((t) => {
        const member = all[t.owner];
        // 디자이너가 여럿이면 디자인 잼: 각자 시안 → 서로 비평 → 담당 디자이너가 통합
        const team = jamTeamFor(roomId, t, wave, all)?.filter((m) => m.id === t.owner || !jamUsed.has(m.id));
        if (team && team.length >= 2) {
          team.forEach((m) => jamUsed.add(m.id));
          return runDesignTeam(roomId, { designers: team, brief: jamBrief(p, t), chain, finalInternal: true, finalPhase: 'work' }).then((r) => {
            if (r.ok) {
              const list = r.files.map((f) => `- ${f.path}`).join('\n');
              writeRoomFile(roomId, sectionPath(t), `## ${t.title}\n\n${r.text.replace(/\[완료[^\]]*\]/g, '').trim()}\n\n**결과물 파일**\n${list}\n`);
            }
            return { ok: r.ok, status: r.ok ? 'done' : 'error', text: r.text || '', message: r.message || null, usage: r.usage };
          });
        }
        const design = member?.capabilities.includes('shot') || t.kind === 'file';
        return runTask(roomId, t.owner, workInstruction(p, t, member), {
          internal: true,
          phase: 'work',
          // 디자인·별도 결과물은 깊게 생각하고 캡처로 확인할 여유를 준다
          effort: design ? 'high' : 'medium',
          maxTurns: member?.capabilities.includes('code') ? 40 : design ? 40 : 18,
          noTranscript: true,
          fresh: true,
          chain,
        });
      }),
    );
    track(roomId, results);
    if (ctl.stopped) return false;
    const now = db.getProject(roomId);
    let failed = false;
    const tasks = now.tasks.map((t) => {
      const i = wave.findIndex((w) => w.id === t.id);
      if (i < 0) return t;
      const r = results[i];
      if (!r.ok) {
        failed = true;
        return { ...t, status: 'todo' };
      }
      // 파일을 못 쓰는 팀원이거나 파일을 안 남겼으면 답변을 섹션으로 저장
      if (!readRoomFile(roomId, sectionPath(t)) && r.text.trim().length > 300) {
        const body = r.text.replace(/\[완료[^\]]*\]/g, '').trim();
        writeRoomFile(roomId, sectionPath(t), body.startsWith('#') ? body : `## ${t.title}\n\n${body}`);
      }
      return { ...t, status: 'done', section: sectionPath(t) };
    });
    db.updateProject(roomId, { tasks });
    emit(roomId);
    if (failed) return false;
  }
  db.updateProject(roomId, { stage: 'feedback' });
  emit(roomId);
  return true;
}

// ---------- 상호 피드백 (1회) ----------
async function stageFeedback(roomId, ctl) {
  const p = db.getProject(roomId);
  const all = people();
  const room = db.getRoom(roomId);
  const roomMembers = room.memberIds.map((id) => all[id]).filter(Boolean);
  const sections = (p.tasks || []).map((t) => ({ t, text: readRoomFile(roomId, sectionPath(t)) })).filter((x) => x.text);
  const owners = [...new Set(sections.map((x) => x.t.owner))].filter((id) => id !== LEADER_ID);
  if (sections.length < 2 || owners.length < 2) {
    db.updateProject(roomId, { stage: 'compile' });
    emit(roomId);
    return true;
  }
  const chain = newTaskChain(roomId, db.getProject(roomId)?.threadId || null);
  postAgent(roomId, LEADER_ID, '섹션 초안이 모두 나왔습니다. 서로의 섹션을 보고 꼭 고쳐야 할 것만 짚어 주세요. (한 번만 합니다)', { internal: true, phase: 'feedback' });
  const reviews = await Promise.all(
    owners.map((id) => {
      const others = sections
        .filter((x) => x.t.owner !== id)
        .map((x) => `### ${x.t.id} ${x.t.title} (담당 ${all[x.t.owner]?.name})\n${x.text.slice(0, 3000)}${x.text.length > 3000 ? '\n…(이하 생략)' : ''}`)
        .join('\n\n')
        .slice(0, 15000);
      return runTask(
        roomId,
        id,
        `${contextBlock(p)}\n\n[다른 팀원의 섹션 초안]\n${others}\n\n[상호 피드백]\n네 전문 분야 관점에서 꼭 고쳐야 할 것만 짚는다 (사실 오류, 네 섹션과의 충돌, 빠진 핵심, 법·수치 위험).\n형식: "@담당자이름 T번호: 문제 → 고칠 방향" 한 줄씩, 최대 5줄. 사소한 표현·취향은 말하지 않는다. 고칠 것이 없으면 "PASS"만.`,
        COMMENT_OPTS('feedback', chain),
      );
    }),
  );
  track(roomId, reviews);
  if (ctl.stopped) return false;
  const fb = {};
  reviews.forEach((r, i) => {
    if (!r.ok) return;
    for (const line of r.text.split('\n')) {
      for (const t of findMentions(line, roomMembers)) {
        if (t.id !== owners[i] && owners.includes(t.id)) (fb[t.id] = fb[t.id] || []).push(`${all[owners[i]]?.name}: ${line.trim()}`);
      }
    }
  });
  const fixIds = Object.keys(fb);
  if (fixIds.length) {
    const fixes = await Promise.all(
      fixIds.map((id) => {
        const mine = sections.filter((x) => x.t.owner === id).map((x) => x.t);
        return runTask(
          roomId,
          id,
          `${contextBlock(p)}\n\n[네 섹션 파일]\n${mine.map((t) => `- ${sectionPath(t)}`).join('\n')}\n\n[받은 피드백]\n${fb[id].join('\n')}\n\n[피드백 반영]\n타당한 피드백만 네 섹션 파일에 반영한다 (Read → Edit). 분량을 늘리지 않는다. 받아들이지 않은 것은 이유를 한 줄로. 답변은 3줄 이내.`,
          { tools: ['Read', 'Edit', 'Write'], effort: 'medium', maxTurns: 8, internal: true, phase: 'feedback', noTranscript: true, fresh: true, chain },
        );
      }),
    );
    track(roomId, fixes);
    if (ctl.stopped) return false;
    if (fixes.some((r) => r.status === 'cancelled')) return false;
  }
  db.updateProject(roomId, { stage: 'compile' });
  emit(roomId);
  return true;
}

// ---------- 취합: 보고서 1개 ----------
async function stageCompile(roomId, ctl) {
  const p = db.getProject(roomId);
  const all = people();
  const room = db.getRoom(roomId);
  const base = ensureRoomDir(room);
  const sections = (p.tasks || []).map((t) => ({ t, text: readRoomFile(roomId, sectionPath(t)) })).filter((x) => x.text);
  const heads = sections.map((x) => `### ${x.t.id} ${x.t.title} (담당 ${all[x.t.owner]?.name})\n${x.text.slice(0, 1500)}${x.text.length > 1500 ? '\n…' : ''}`).join('\n\n');
  const chain = newTaskChain(roomId, db.getProject(roomId)?.threadId || null);
  const r = await runTask(
    roomId,
    LEADER_ID,
    `${contextBlock(p)}\n\n[섹션 앞부분]\n${heads}\n\n[최종 정리]\n보고서 맨 앞에 붙일 요약과, 채팅으로 사용자에게 보낼 최종 보고를 쓴다. 섹션 본문은 Team AG가 그대로 이어 붙이므로 다시 쓰지 않는다. 도구는 쓰지 않는다.\n아래 형식을 정확히 지킨다:\n<<<요약>>>\n## 한눈에 보기\n(핵심 결론 3~6개, 사용자가 결정해야 할 것, 다음에 할 일. 30줄 이내)\n## 확인 필요\n(섹션들에서 \"확인 필요\"로 표시된 항목, 출처 없이 쓰인 핵심 숫자, 섹션끼리 어긋나는 숫자를 모은다. 항목마다 어느 섹션인지 적는다. 없으면 \"없음\")\n<<<보고>>>\n(사용자에게 보낼 최종 보고. 8줄 이내. 결론 먼저. 파일 이름은 쓰지 않는다)`,
    { noTools: true, effort: 'medium', maxTurns: 2, internal: true, phase: 'compile', noTranscript: true, fresh: true, chain },
  );
  track(roomId, r);
  if (ctl.stopped || !r.ok) return false;
  const text = r.text || '';
  const summary = (text.split('<<<요약>>>')[1] || '').split('<<<보고>>>')[0].trim() || '## 한눈에 보기\n(요약 없음)';
  const report = (text.split('<<<보고>>>')[1] || '').trim() || '최종 보고서를 정리했습니다.';

  const date = new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
  const norm = (s) => s.trim().replace(/^#\s+/, '## ').replace(/\[완료[^\]]*\]\s*$/g, '').trim();
  const fileOutputs = [];
  for (const x of sections) if (x.t.kind === 'file') fileOutputs.push(x.t);
  const md = [
    `# ${p.title}`,
    '',
    `${date} · Team AG (${[...new Set(sections.map((x) => all[x.t.owner]?.name))].join(', ')})`,
    '',
    summary,
    '',
    '## 목차',
    ...sections.map((x, i) => `${i + 1}. ${x.t.title}`),
    '',
    ...sections.flatMap((x) => [norm(x.text), '']),
    '---',
    '',
    '## 부록',
    `- 프로젝트 목표: ${p.goal}`,
    `- 브리프와 회의 결정사항: ${BRIEF_FILE}`,
    ...sections.map((x) => `- ${x.t.id} ${x.t.title}: ${all[x.t.owner]?.name}`),
  ].join('\n');
  const name = `${fileSlug(p.title)}_최종보고서`;
  const mdRel = `${OUTPUTS_DIR}/${name}.md`;
  const htmlRel = `${OUTPUTS_DIR}/${name}.html`;
  writeRoomFile(roomId, mdRel, md);
  writeRoomFile(roomId, htmlRel, reportHtml(p.title, md));

  // 별도 결과물(디자인·코드) 중 최근 만들어진 outputs 파일
  const files = [fileInfo(base, htmlRel), fileInfo(base, mdRel)].filter(Boolean);
  const msg = db.addMessage({
    roomId,
    authorKind: 'agent',
    authorId: LEADER_ID,
    text: `${report}\n\n최종 보고서 1개로 정리했습니다. **HTML**은 브라우저에서 바로 읽고 인쇄(PDF 저장)할 수 있고, **MD**는 앱 안에서 바로 열립니다. 고칠 점은 이 방에 말씀해 주세요.`,
    files,
    meta: {
      project: 'final',
      phase: 'final',
      model: r.message?.meta?.model,
      threadRoot: p.threadId || null,
      usage: { ...(db.getProject(roomId)?.usage || {}), fiveEnd: fiveHourPercent() },
    },
  });
  broadcast('message', msg);
  db.updateProject(roomId, { status: 'reviewed', stage: 'done', finalReport: { md: mdRel, html: htmlRel }, fileTasks: fileOutputs.map((t) => t.id) });
  emit(roomId);
  return true;
}
