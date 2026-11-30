// 단체방 협업 진행자.
// - 사용자가 @멘션한 팀원이 답한다. 단체방에서 멘션이 없으면 팀장이 받는다.
// - 팀원이 답변에 다른 팀원을 @멘션하면 그 팀원에게 일이 넘어간다.
// - 맡긴 일이 모두 돌아오면 맡긴 팀원이 다시 불려 이어서 마무리한다.
// - 사용자 요청 하나당 팀원 호출 횟수에 상한을 둬서 사용량 폭주를 막는다.
import { randomUUID } from 'node:crypto';
import * as db from './db.mjs';
import { ask, toolsFor } from './claude.mjs';
import { loadPersonas, buildSystemPrompt } from './personas.mjs';
import { requestApproval, cancelApprovalsForJob } from './approvals.mjs';
import { ensureRoomDir, insideDir, toRel, changedFilesSince, fileInfo, UPLOADS_DIR, OUTPUTS_DIR } from './workspace.mjs';
import { broadcast } from './events.mjs';
import { projectModelFor, projectNote, applyTaskMarkers, onFinalReviewDone, onFinalReviewFailed } from './projects.mjs';
import path from 'node:path';

let settings = { maxAgentRunsPerRequest: 10, contextChars: 16000, contextMessages: 30 };
export function configure(chat = {}) {
  settings = { ...settings, ...chat };
}

const jobs = new Map(); // jobId → job
const chains = new Map(); // chainId → chain
const lanes = new Map(); // `${roomId}:${memberId}` → Promise (같은 방의 같은 팀원은 한 번에 하나씩)

const LEADER_ID = 'leader';

// ---------- 도우미 ----------
function membersById() {
  return Object.fromEntries(loadPersonas().map((m) => [m.id, m]));
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 텍스트에서 @멘션된 방 팀원을 찾는다. 코드 블록 안의 @는 무시한다.
export function findMentions(text, roomMembers) {
  let body = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const found = [];
  const candidates = [];
  for (const m of roomMembers) {
    const aliases = new Set([m.name, m.name.replace(/[\s·]/g, ''), m.id]);
    for (const a of aliases) if (a) candidates.push({ m, a });
  }
  candidates.sort((x, y) => y.a.length - x.a.length);
  for (const { m, a } of candidates) {
    const re = new RegExp(`@${escapeRegex(a)}`, 'gi');
    if (re.test(body)) {
      if (!found.includes(m)) found.push(m);
      body = body.replace(re, ' ');
    }
  }
  return found;
}

function publicJob(job) {
  const { controller, chain, ...rest } = job;
  return { ...rest, chainId: chain.id, activity: rest.activity.slice(-8) };
}

function emitJob(job) {
  broadcast('job', publicJob(job));
}

function postSystem(roomId, text, meta = {}) {
  const msg = db.addMessage({ roomId, authorKind: 'system', text, meta });
  broadcast('message', msg);
  return msg;
}

function hhmm(iso) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// 팀원이 지난번 이후 못 본 방 대화를 프롬프트용 글로 만든다.
function transcriptFor(room, member, lastSeenId, hasSession) {
  const people = membersById();
  const { messages, skipped } = db.messagesAfter(room.id, lastSeenId, settings.contextMessages);
  const lines = [];
  let used = 0;
  // 최신 메시지부터 담고, 글자 수 한도를 넘으면 오래된 것을 뺀다.
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (hasSession && m.authorKind === 'agent' && m.authorId === member.id) continue; // 내 답은 이미 기억하고 있다
    const who =
      m.authorKind === 'user' ? '사용자' : m.authorKind === 'system' ? '안내' : `${people[m.authorId]?.name || m.authorId}${m.authorId === member.id ? '(나)' : ''}`;
    let text = m.text.length > 2500 ? `${m.text.slice(0, 2500)}…(이하 생략)` : m.text;
    const extras = [];
    if (m.attachments.length) extras.push(`첨부: ${m.attachments.map((a) => a.path).join(', ')}`);
    if (m.files.length) extras.push(`만든 파일: ${m.files.map((f) => f.path).join(', ')}`);
    const line = `[#${m.id} ${who} ${hhmm(m.createdAt)}] ${text}${extras.length ? `\n  (${extras.join(' / ')})` : ''}`;
    if (used + line.length > settings.contextChars && lines.length) {
      lines.unshift(`(이전 메시지 ${i + 1 + skipped}개는 생략)`);
      return lines.join('\n');
    }
    used += line.length;
    lines.unshift(line);
  }
  if (skipped) lines.unshift(`(이전 메시지 ${skipped}개는 생략)`);
  return lines.join('\n');
}

function roomNote(room, member, roomMembers) {
  const caps = member.capabilities;
  const can = ['첨부 파일과 방 폴더의 파일 읽기'];
  if (caps.includes('web')) can.push('웹 검색, 웹 페이지 읽기');
  if (caps.includes('files')) can.push('방 폴더에 파일 만들기·수정');
  if (caps.includes('code')) can.push('명령 실행(사용자 승인 후)');
  const others = roomMembers.filter((m) => m.id !== member.id).map((m) => m.name);
  const lines = [
    '[지금 있는 곳]',
    `- 방: "${room.name}" (${room.kind === 'dm' ? '사용자와 1:1 대화방' : '단체방'})`,
    `- 방 폴더: ${ensureRoomDir(room)} . 이 방의 모든 파일 작업은 이 폴더 안에서 한다. 같은 방 팀원은 같은 폴더를 함께 쓴다.`,
    `- 사용자가 보낸 첨부 파일은 ${UPLOADS_DIR} 폴더에 있다. 이미지와 PDF도 Read 도구로 열어 볼 수 있다.`,
    caps.includes('files')
      ? `- 결과물 파일은 ${OUTPUTS_DIR} 폴더에 알기 쉬운 한국어 이름으로 저장하고, 답변에 파일 이름을 적는다.`
      : '- 파일을 만들 수는 없다. 결과는 답변으로 준다.',
    `- 쓸 수 있는 도구: ${can.join(', ')}.`,
    '- PPT·Word·Excel 원본 파일 생성은 아직 연결되지 않았다. HTML(시안·슬라이드), Markdown(문서), CSV(표), SVG(그림), 코드 파일로 만든다. 디자인 시안은 브라우저에서 바로 열리는 HTML 한 파일로 만든다.',
    '- 명령 실행과 방 폴더 밖 파일 접근은 사용자 승인 후에만 실행된다. 거부되면 다른 방법을 찾거나 사용자에게 묻는다.',
    '- 대화 기록의 [#번호 이름 시각]은 메시지 번호, 작성자, 시각이다.',
  ];
  if (room.kind === 'group') {
    lines.push(
      '',
      '[단체방 협업 규칙]',
      `- 이 방의 다른 팀원: ${others.join(', ') || '없음'}. 방에 없는 팀원은 부를 수 없다.`,
      '- 다른 팀원에게 일을 맡기려면 답변에 "@이름"과 맡길 일을 구체적으로 쓴다. 여러 명을 부르면 동시에 일한다.',
      '- 맡긴 일의 결과는 모두 모이면 자동으로 너에게 다시 전달된다. 기다리지 말고 지금 답을 마쳐라.',
      '- 사용량을 아끼기 위해 꼭 필요할 때만 부른다. 혼자 할 수 있는 일은 직접 한다. 다른 팀원이 이미 한 일은 반복하지 않고 그 결과를 쓴다.',
      '- 너에게 일을 맡긴 팀원을 다시 @멘션할 필요는 없다. 결과는 자동으로 전달된다.',
    );
    if (member.id === LEADER_ID) {
      lines.push(
        '- 너는 팀장이다. 요청이 여러 전문 분야에 걸치면 먼저 2~4줄로 계획을 밝히고, 필요한 팀원만 골라 @멘션으로 나눠 맡긴다.',
        '- 팀원 결과가 돌아오면 핵심만 정리해 사용자에게 보고하고, 사용자가 정해야 할 것이 있으면 질문 하나로 끝낸다.',
        '- 여러 파트가 필요한 큰 일인데 프로젝트가 진행 중이 아니면, 사용자에게 방 위쪽의 "킥오프" 버튼으로 프로젝트를 시작하자고 제안할 수 있다.',
      );
    }
    const pnote = projectNote(room.id, member.id);
    if (pnote) lines.push('', pnote);
  }
  return lines.join('\n');
}

function instructionFor(job, people) {
  if (job.instruction) return job.instruction;
  if (job.reason === 'delegated') {
    const from = people[job.delegatorId]?.name || job.delegatorId;
    return `[너에게 온 일]\n${from}이(가) 위 대화의 #${job.triggerId} 메시지에서 너에게 일을 맡겼다. 네가 맡은 부분만 처리하고 결과를 답하라. 결과는 자동으로 ${from}에게 전달된다.`;
  }
  if (job.reason === 'resume') {
    const names = job.waitedFor.map((id) => people[id]?.name || id).join(', ');
    return `[이어서 할 일]\n네가 맡긴 팀원(${names})의 답이 모두 도착했다(위 대화 참고). 결과를 바탕으로 이어서 마무리하라.`;
  }
  return '[너에게 온 일]\n위 대화의 마지막 사용자 메시지에 답하라.';
}

function makeCanUseTool(member, job, base) {
  const allow = (input) => ({ behavior: 'allow', updatedInput: input });
  return async (toolName, input, { signal } = {}) => {
    if (toolName === 'WebSearch' || toolName === 'WebFetch') return allow(input);
    const target = input?.file_path ?? input?.notebook_path ?? input?.path;
    if (['Read', 'Glob', 'Grep'].includes(toolName) && insideDir(base, target)) return allow(input);
    if (['Write', 'Edit', 'MultiEdit'].includes(toolName) && member.capabilities.includes('files') && target && insideDir(base, target)) {
      return allow(input);
    }
    job.waitingApproval = true;
    job.activity.push({ at: new Date().toISOString(), text: '사용자 승인을 기다리는 중' });
    emitJob(job);
    const decision = await requestApproval({
      jobId: job.id,
      roomId: job.roomId,
      memberId: member.id,
      memberName: member.name,
      toolName,
      input,
      signal,
    });
    job.waitingApproval = false;
    job.activity.push({ at: new Date().toISOString(), text: decision.allow ? '승인됨' : '거부됨' });
    emitJob(job);
    return decision.allow ? allow(input) : { behavior: 'deny', message: decision.message };
  };
}

// ---------- 체인(사용자 요청 하나에서 이어지는 팀원 호출들) ----------
function newChain(roomId) {
  const chain = { id: randomUUID(), roomId, runs: 0, limitNotified: false, stopped: false, waiters: new Map() };
  chains.set(chain.id, chain);
  if (chains.size > 200) chains.delete(chains.keys().next().value);
  return chain;
}

function schedule(chain, member, ctx) {
  if (chain.stopped) return null;
  const cap = chain.maxRuns || settings.maxAgentRunsPerRequest;
  if (chain.runs >= cap) {
    if (!chain.limitNotified) {
      chain.limitNotified = true;
      postSystem(
        chain.roomId,
        `이번 요청에서 팀원 호출 한도(${cap}회)에 도달해 멈췄습니다. 계속하려면 이어서 요청해 주세요.`,
      );
    }
    return null;
  }
  chain.runs += 1;
  const job = {
    id: randomUUID(),
    roomId: chain.roomId,
    memberId: member.id,
    memberName: member.name,
    status: 'queued',
    reason: ctx.reason,
    triggerId: ctx.triggerId,
    delegatorId: ctx.delegatorId || null,
    waitedFor: ctx.waitedFor || [],
    instruction: ctx.instruction || null,
    activity: [],
    waitingApproval: false,
    createdAt: new Date().toISOString(),
    chain,
    controller: new AbortController(),
  };
  jobs.set(job.id, job);
  if (jobs.size > 300) {
    for (const [id, j] of jobs) {
      if (jobs.size <= 300) break;
      if (!['queued', 'running'].includes(j.status)) jobs.delete(id);
    }
  }
  emitJob(job);
  const key = `${chain.roomId}:${member.id}`;
  const prev = lanes.get(key) || Promise.resolve();
  const next = prev.then(() => runJob(job)).catch(() => {});
  lanes.set(key, next);
  return job;
}

function finishDelegation(job) {
  // job이 누군가에게서 맡은 일이었다면, 맡긴 팀원의 대기 목록에서 지운다.
  if (job.reason !== 'delegated' || !job.delegatorId) return;
  const chain = job.chain;
  const waiting = chain.waiters.get(job.delegatorId);
  if (!waiting) return;
  waiting.delete(job.memberId);
  if (waiting.size === 0) {
    chain.waiters.delete(job.delegatorId);
    const people = membersById();
    const delegator = people[job.delegatorId];
    const room = db.getRoom(chain.roomId);
    if (delegator && room && room.memberIds.includes(delegator.id)) {
      schedule(chain, delegator, { reason: 'resume', triggerId: job.resultMessageId, waitedFor: job.siblings || [job.memberId] });
    }
  }
}

async function runJob(job) {
  const chain = job.chain;
  const room = db.getRoom(job.roomId);
  const people = membersById();
  const member = people[job.memberId];
  if (chain.stopped || job.controller.signal.aborted || !room || !member) {
    job.status = 'cancelled';
    emitJob(job);
    if (job.reason === 'final_review' && room) onFinalReviewFailed(room.id);
    return;
  }

  const base = ensureRoomDir(room);
  const roomMembers = room.memberIds.map((id) => people[id]).filter(Boolean);
  const written = new Set();
  const startedMs = Date.now();

  const attempt = async (useSession) => {
    const sess = db.getSession(room.id, member.id);
    const sessionId = useSession ? sess?.session_id : null;
    const lastSeen = sessionId ? sess?.last_seen_id || 0 : 0;
    const latestId = db.listMessages(room.id, { limit: 1 })[0]?.id || 0;
    const transcript = transcriptFor(room, member, lastSeen, Boolean(sessionId));
    const prompt = `[방 "${room.name}"의 새 대화]\n${transcript || '(새 메시지 없음)'}\n\n${instructionFor(job, people)}`;
    const reply = await ask({
      systemPrompt: buildSystemPrompt(member, { stageNote: roomNote(room, member, roomMembers) }),
      message: prompt,
      model: projectModelFor(room.id, member.id) || member.model,
      tools: toolsFor(member.capabilities),
      canUseTool: makeCanUseTool(member, job, base),
      onStart: () => {
        job.status = 'running';
        job.startedAt = new Date().toISOString();
        emitJob(job);
      },
      onActivity: (text, call) => {
        job.activity.push({ at: new Date().toISOString(), text });
        if (job.activity.length > 40) job.activity.splice(0, job.activity.length - 40);
        const fp = call?.input?.file_path;
        if (['Write', 'Edit', 'MultiEdit'].includes(call?.name) && fp && insideDir(base, fp)) {
          written.add(toRel(base, path.resolve(base, fp)));
          job.writtenFiles = [...written];
        }
        emitJob(job);
      },
      memberId: member.id,
      memberName: member.name,
      resume: sessionId || undefined,
      signal: job.controller.signal,
      cwd: base,
    });
    return { reply, latestId };
  };

  let outcome;
  try {
    try {
      outcome = await attempt(true);
    } catch (err) {
      // 이어가던 세션이 깨졌으면 새 세션으로 한 번 더 시도한다.
      const sess = db.getSession(room.id, member.id);
      if (sess?.session_id && !job.controller.signal.aborted && !/한도|limit|429|중단/.test(String(err.message))) {
        db.clearSession(room.id, member.id);
        job.activity.push({ at: new Date().toISOString(), text: '대화 세션을 새로 시작합니다' });
        emitJob(job);
        outcome = await attempt(false);
      } else {
        throw err;
      }
    }
    const { reply, latestId } = outcome;

    // 결과 파일: 직접 쓴 파일 + (명령 실행 권한이 있으면) 그동안 새로 생긴 파일
    const files = new Map();
    for (const rel of written) {
      const info = fileInfo(base, rel);
      if (info) files.set(info.path, info);
    }
    if (member.capabilities.includes('code')) {
      const others = new Set();
      for (const j of jobs.values()) if (j.id !== job.id && j.roomId === job.roomId) for (const p of j.writtenFiles || []) others.add(p);
      for (const f of changedFilesSince(base, startedMs)) if (!files.has(f.path) && !others.has(f.path)) files.set(f.path, f);
    }

    const tokens = reply.usage.inputTokens + reply.usage.outputTokens;
    const msg = db.addMessage({
      roomId: room.id,
      authorKind: 'agent',
      authorId: member.id,
      text: reply.text || '(답변 없음)',
      files: [...files.values()],
      meta: {
        model: reply.model,
        durationMs: reply.durationMs,
        toolCalls: reply.toolCalls,
        tokens,
        apiEquivalentUsd: reply.costUsd,
        reason: job.reason,
      },
    });
    // 이 팀원이 실제로 본 마지막 메시지까지만 '읽음'으로 둔다.
    // (일하는 동안 다른 팀원이 올린 메시지는 다음 차례에 보이도록)
    db.saveSession(room.id, member.id, { sessionId: reply.sessionId, lastSeenId: latestId });
    broadcast('message', msg);
    if (room.kind === 'group') applyTaskMarkers(room.id, reply.text);
    if (job.reason === 'final_review') onFinalReviewDone(room.id);
    job.status = 'done';
    job.resultMessageId = msg.id;
    job.finishedAt = new Date().toISOString();
    emitJob(job);

    // 답변에서 다른 팀원을 불렀으면 일을 넘긴다.
    if (room.kind === 'group' && !chain.stopped) {
      const targets = findMentions(reply.text, roomMembers).filter((m) => m.id !== member.id && m.id !== job.delegatorId);
      if (targets.length) {
        const ids = targets.map((t) => t.id);
        chain.waiters.set(member.id, new Set(ids));
        for (const t of targets) {
          const child = schedule(chain, t, { reason: 'delegated', triggerId: msg.id, delegatorId: member.id });
          if (child) child.siblings = ids;
          else chain.waiters.get(member.id)?.delete(t.id);
        }
        if (chain.waiters.get(member.id)?.size === 0) chain.waiters.delete(member.id);
      }
    }
  } catch (err) {
    const stopped = job.controller.signal.aborted || chain.stopped;
    job.status = stopped ? 'cancelled' : 'error';
    job.error = String(err.message || err);
    job.finishedAt = new Date().toISOString();
    emitJob(job);
    if (job.reason === 'final_review') onFinalReviewFailed(room.id);
    if (!stopped) {
      postSystem(room.id, `${member.name}: 작업 중 문제가 생겼습니다. ${friendly(job.error)}`, { memberId: member.id, error: true });
    }
  } finally {
    cancelApprovalsForJob(job.id);
    if (!chain.stopped) finishDelegation(job);
  }
}

function friendly(msg) {
  if (/log ?in|auth|credential|401|unauthorized|oauth/i.test(msg)) return `Claude 로그인이 필요해 보입니다. PowerShell에서 claude 를 실행해 로그인하세요. (${msg})`;
  if (/rate.?limit|429|usage limit/i.test(msg)) return `사용량 한도에 닿았을 수 있습니다. 초기화 후 다시 시도하세요. (${msg})`;
  return msg;
}

// ---------- 바깥에서 부르는 함수 ----------
export function handleUserMessage(roomId, { text, attachments = [] }) {
  const room = db.getRoom(roomId);
  if (!room) throw Object.assign(new Error('방을 찾을 수 없습니다.'), { status: 404 });
  const people = membersById();
  const roomMembers = room.memberIds.map((id) => people[id]).filter(Boolean);

  const msg = db.addMessage({ roomId, authorKind: 'user', text, attachments });
  broadcast('message', msg);

  let targets;
  if (room.kind === 'dm') targets = roomMembers.slice(0, 1);
  else {
    targets = findMentions(text, roomMembers);
    if (!targets.length) {
      const leader = roomMembers.find((m) => m.id === LEADER_ID);
      if (leader) targets = [leader];
    }
  }
  if (!targets.length) {
    postSystem(roomId, '이 방에는 팀장이 없어서 답할 팀원이 정해지지 않았습니다. @이름 으로 팀원을 불러 주세요.');
    return { message: msg, jobs: [] };
  }
  const chain = newChain(roomId);
  const created = targets.map((t) => schedule(chain, t, { reason: 'user', triggerId: msg.id })).filter(Boolean);
  return { message: msg, jobs: created.map(publicJob) };
}

// 팀장에게 정해진 지시로 일을 시작시킨다 (프로젝트 시작, 최종 검수).
export function startLeaderTask(roomId, { reason, instruction, maxRuns } = {}) {
  const room = db.getRoom(roomId);
  const leader = membersById()[LEADER_ID];
  if (!room || !leader || !room.memberIds.includes(LEADER_ID)) return null;
  const chain = newChain(roomId);
  if (maxRuns) chain.maxRuns = maxRuns;
  const triggerId = db.listMessages(roomId, { limit: 1 })[0]?.id || 0;
  const job = schedule(chain, leader, { reason, triggerId, instruction });
  return job ? publicJob(job) : null;
}

export function stopRoom(roomId) {
  let n = 0;
  for (const chain of chains.values()) if (chain.roomId === roomId && !chain.stopped) chain.stopped = true;
  for (const job of jobs.values()) {
    if (job.roomId === roomId && ['queued', 'running'].includes(job.status)) {
      job.controller.abort();
      if (job.status === 'queued') {
        job.status = 'cancelled';
        emitJob(job);
      }
      n += 1;
    }
  }
  if (n) postSystem(roomId, `진행 중이던 작업 ${n}건을 중단했습니다.`);
  return n;
}

export function activeJobs() {
  return [...jobs.values()].filter((j) => ['queued', 'running'].includes(j.status)).map(publicJob);
}

export function resetMemberSession(roomId, memberId) {
  db.clearSession(roomId, memberId);
}
