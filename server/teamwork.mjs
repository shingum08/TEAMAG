// 팀장 중심 협업 (사용자가 정한 5원칙)
//  1. 팀장이 중심 — 단체방 팀장은 Opus·노력 높음 (설정에서 바꿀 수 있음)
//  2. 팀장이 필요한 팀원을 부르고, 부를 때마다 등급을 정한다: @이름[opus] / @이름[sonnet/low]
//  3. 같은 분야 2명 이상: 바로 각자 만들지 않고 방향·뼈대를 글로 논의 → 최고안 1명이 진행 → 나머지는 보조·평가·피드백·개선
//     (디자이너는 designRelay.mjs의 "함께 만들기", 그 밖의 분야는 runClassTeam)
//  4. 토픽 공유 — 모든 팀원이 요청을 보고 짧게 판단만 남긴다. 실제 결과물을 낼지는 팀장이 정한다
//  5. 상호 코멘트 — 결과를 낸 팀원끼리 @멘션으로 짧은 댓글을 주고받고, 고칠 점은 결과물에 반영한다
import { loadTeams, teamMembers } from './teams.mjs';
import { reviewAxesLine } from './craft.mjs';
import * as db from './db.mjs';
import { broadcast } from './events.mjs';
import { getPrefs, freeMode } from './prefs.mjs';
import { loadPersonas } from './personas.mjs';
import { runTask, findMentions, jamThreadNote, isDesigner } from './orchestrator.mjs';
import { allowedModels } from './projects.mjs';

const LEADER_ID = 'leader';
const MODEL_KEYS = ['haiku', 'sonnet', 'opus', 'fable'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const oneLine = (s, n = 400) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const people = () => Object.fromEntries(loadPersonas().map((m) => [m.id, m]));
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- 2. 등급 ----------
// 요금제에서 못 쓰는 등급은 한 단계 낮춘다 (fable → opus)
export function gradeModel(key) {
  const k = String(key || '').toLowerCase();
  if (!MODEL_KEYS.includes(k)) return null;
  if (k === 'fable') {
    const ok = allowedModels().some((m) => m.key === 'fable');
    return ok ? 'claude-fable-5-2' : 'opus';
  }
  return k;
}

// "@리서처[opus]", "@디자이너(sonnet/high)" → Map(memberId → { model, effort, key })
export function parseGrades(text, members) {
  const out = new Map();
  const body = String(text || '');
  for (const m of members) {
    const aliases = [...new Set([m.name, m.name.replace(/[\s·]/g, ''), m.id, m.nick, m.nick && m.nick.replace(/\s/g, '')])].filter(Boolean).sort((a, b) => b.length - a.length);
    for (const a of aliases) {
      const re = new RegExp(`@${escapeRegex(a)}\\s*[\\[(]\\s*(haiku|sonnet|opus|fable)\\s*(?:[/,·]\\s*(low|medium|high|xhigh|max))?\\s*[\\])]`, 'i');
      const hit = body.match(re);
      if (hit) {
        const key = hit[1].toLowerCase();
        out.set(m.id, { key, model: gradeModel(key), effort: hit[2] && EFFORTS.includes(hit[2].toLowerCase()) ? hit[2].toLowerCase() : null });
        break;
      }
    }
  }
  return out;
}

export const gradeGuide = () => [
  '- 팀원을 부를 때마다 등급을 붙인다: @이름[sonnet], 노력까지 정하려면 @이름[opus/high]. 등급을 안 붙이면 sonnet.',
  '  · haiku: 형식 정리·요약·단순 변환 · sonnet: 일반 조사·작성·시안·평가 (기본) · opus: 한 요청에 팀원 1명까지 — 판단이 가장 어려운 일 하나에 (큰 원본 탐색은 탐색원이 먼저 하므로 판단에 집중한다). 2명째부터는 서버가 sonnet으로 낮춘다',
  `  · fable: ${allowedModels().some((m) => m.key === 'fable') ? '가장 어렵고 중요한 일 하나에만 (사용량 매우 많음)' : '이 요금제에서는 쓸 수 없다 (opus로 바뀐다)'}`,
  '  · 노력: low(짧은 의견) / medium(보통) / high(꼼꼼한 결과물). 사용량은 opus·high일수록 크게 늘어난다. 필요한 곳에만 높인다.',
].join('\n');

// 같은 분야 묶기: 디자이너는 하나로, 나머지는 바탕 역할(base)로
export const classKey = (m) => (isDesigner(m) ? 'designer' : m.base || m.id);

// ---------- 4. 토픽 공유 ----------
const P_TAKE = `[토픽 공유 — 판단만 한다. 결과물·파일을 만들지 않는다]
사용자 요청:
{{text}}

네 분야 관점에서 2줄 이내로 답한다.
첫 줄: "할 일 있음" 또는 "할 일 없음"
둘째 줄(할 일 있을 때만): @팀장 네가 할 수 있는 일, 또는 꼭 짚어야 할 위험·전제 한 줄 (구체적으로)
다른 팀원을 부르지 않는다. 인사·칭찬·일반론 금지.`;

export function shouldShareTopic(text, attachments = []) {
  if (!getPrefs().topicShare || freeMode()) return false;
  return String(text || '').trim().length >= 12 || attachments.length > 0;
}

// 결과: [{ id, name, take, act }]  (act = 할 일 있음)
export async function runTopicScan(roomId, { msg, chain }) {
  const room = db.getRoom(roomId);
  const all = people();
  let members = (room?.memberIds || []).map((id) => all[id]).filter((m) => m && m.id !== LEADER_ID && !m.hidden);
  if (!members.length) return [];
  // 팀원이 많으면 팀마다 대표 1명만 판단을 남긴다 (24명 전원이 매번 답하면 그것만으로 사용량이 크다)
  if (members.length > 8 && loadTeams().length) {
    const reps = [];
    const inTeam = new Set();
    for (const t of loadTeams()) {
      const ms = teamMembers(t, members);
      ms.forEach((m) => inTeam.add(m.id));
      const rep = ms.find((m) => (t.core || []).includes(m.id)) || ms[0];
      if (rep && !reps.includes(rep)) reps.push(rep);
    }
    members = [...reps, ...members.filter((m) => !inTeam.has(m.id) && m.id !== 'operator')];
  }
  jamThreadNote(roomId, chain.threadId, `토픽 공유: 팀원 ${members.length}명이 요청을 보고 짧게 판단을 남깁니다. 실제 작업은 팀장이 정합니다.`);
  const attach = msg.attachments?.length ? `\n첨부: ${msg.attachments.map((a) => a.path).join(', ')}` : '';
  const text = P_TAKE.replace('{{text}}', `${String(msg.text || '').slice(0, 3000)}${attach}`);
  const res = await Promise.all(
    members.map((m) =>
      runTask(roomId, m.id, text, {
        chain, internal: true, phase: 'topic', noTranscript: true, fresh: true, noSession: true, noDelegate: true,
        noTools: true, model: getPrefs().topicModel || 'haiku', effort: 'low', quietIf: '^\\s*\\**\\s*할\\s*일\\s*없음',
      }),
    ),
  );
  const takes = members.map((m, i) => {
    const t = (res[i].text || '').trim();
    return { id: m.id, name: m.name, take: t, act: Boolean(t) && !/^\s*\**\s*할\s*일\s*없음/.test(t) };
  });
  const idle = takes.filter((t) => !t.act).map((t) => t.name);
  if (idle.length) jamThreadNote(roomId, chain.threadId, `할 일 없음: ${idle.join(', ')}`);
  return takes;
}

export function takesBlock(takes) {
  const act = takes.filter((t) => t.act);
  if (!takes.length) return '';
  return [
    '[토픽 공유 결과 — 팀원들의 판단]',
    ...act.map((t) => `- ${t.name}: ${oneLine(t.take.replace(/^\s*\**\s*할\s*일\s*있음\**\s*/, ''), 300)}`),
    act.length ? '' : '- 모두 "할 일 없음"',
    `할 일 없음: ${takes.filter((t) => !t.act).map((t) => t.name).join(', ') || '없음'}`,
    '',
    '이 판단을 참고해 직접 답할지, 누구에게 어떤 등급으로 실제 결과물을 맡길지 정하라. "할 일 있음"이라고 한 팀원을 모두 부를 필요는 없다.',
  ].filter((x) => x !== undefined).join('\n');
}

// ---------- 3. 같은 분야 2명 이상 (디자이너 외) ----------
const P_PROPOSE = `[같은 분야 협업 1단계 — 방향과 뼈대 제안. 파일을 만들지 않는다]
함께하는 팀원: {{team}}
일:
{{brief}}

8줄 이내, 아래 형식으로만 답한다.
방향 이름:
결과물 뼈대: (목차·구성을 3~6개 항목으로)
접근법: (무엇을 근거로, 어떻게 만들지)
이 방향이 가장 나은 이유: 1줄
실패할 위험: 1줄
형용사·일반론 금지.`;

const P_PICK = `[같은 분야 협업 — 최고안 고르기. 파일을 만들지 않는다]
일:
{{brief}}

제안:
{{proposals}}

결과 품질이 가장 높을 제안 1개를 고르고, 나머지 팀원에게 보조 역할을 준다.
형식:
선택: (번호)
흡수: (다른 제안에서 가져올 점 1개, 없으면 "없음")
보조: (팀원 이름) — (진행자를 위해 준비할 것 1줄)   ← 나머지 팀원마다 한 줄`;

const P_ASSIST = `[같은 분야 협업 2단계 — 보조]
진행자: {{lead}} (방향: {{chosen}})
네 보조 역할: {{role}}
일:
{{brief}}

진행자가 바로 쓸 수 있는 자료만 12줄 이내로 준비한다 (근거·출처·예시·데이터). 결과물 전체를 만들지 않는다.
답변 첫 줄은 "@{{lead}}" 로 시작한다.`;

const P_LEAD = `[같은 분야 협업 3단계 — 진행]
네가 고른 방향으로 결과물을 만든다. 다른 팀원은 보조·평가를 맡았다.
일:
{{brief}}

선택된 방향:
{{chosen}}
흡수할 점: {{absorb}}

보조 자료:
{{assists}}

결과물은 파일로 만들고, 답변은 무엇을 만들었는지 5줄 이내로 쓴다.`;

const P_REVIEW = `[같은 분야 협업 4단계 — 평가·피드백. 고치지 말고 짧게 댓글만]
진행자 {{lead}}의 결과:
{{result}}
파일: {{files}}

{{axes}}
파일을 Read로 열어 보고, 위 관점과 그 분야 원칙 문서의 점검표로 판단해 댓글 형식으로 3줄 이내:
@{{lead}} 고칠 점: (구체적 위치와 이유, 1개)
@{{lead}} 해 볼 것: (1개, 없으면 생략)
고칠 것이 없으면 "@{{lead}} 고칠 점 없음".`;

const P_IMPROVE = `[같은 분야 협업 5단계 — 개선]
받은 댓글:
{{comments}}

고칠 점은 반드시 반영하고(못 하면 이유 1줄), 해 볼 것은 채택/보류를 정한다. 결과 파일을 Edit로 고친다. 전체를 새로 쓰지 않는다.
답변 5줄 이내: 반영한 것 / 보류한 것과 이유 / 최종 파일 이름.`;

const fill = (tpl, v) => String(tpl).replace(/\{\{(\w+)\}\}/g, (_, k) => (v[k] === undefined ? '' : String(v[k])));

export async function runClassTeam(roomId, { members, brief, chain, grades = new Map(), finalInternal = true }) {
  const room = db.getRoom(roomId);
  if (!room || members.length < 2) throw new Error('같은 분야 협업에는 2명 이상이 필요합니다.');
  const hasLeader = room.memberIds.includes(LEADER_ID);
  const before = { calls: chain.calls || 0, tokens: chain.tokens || 0 };
  const common = { chain, internal: true, phase: 'team', noTranscript: true, fresh: true, noSession: true, noDelegate: true };
  const team = members.map((m) => `${m.name}(${m.perspective || m.role})`).join(', ');
  jamThreadNote(roomId, chain.threadId, `같은 분야 협업: ${members.map((m) => m.name).join(', ')} — 방향·뼈대 논의 → 최고안 1명이 진행 → 나머지는 보조·평가·개선합니다.`);

  // 1. 방향과 뼈대 제안 (텍스트)
  const props = await Promise.all(members.map((m) => runTask(roomId, m.id, fill(P_PROPOSE, { team, brief }), { ...common, noTools: true, model: 'sonnet', effort: 'low' })));
  if (chain.stopped) return { ok: false, text: '', files: [] };
  const list = members.map((m, i) => ({ m, text: (props[i].text || '').trim() })).filter((x) => x.text);
  if (!list.length) throw new Error('방향 제안이 없습니다.');

  // 2. 최고안 고르기 (팀장, 없으면 첫 제안)
  let pickIdx = 0;
  let absorb = '없음';
  const roles = new Map();
  if (hasLeader && list.length > 1) {
    const pick = await runTask(
      roomId,
      LEADER_ID,
      fill(P_PICK, { brief, proposals: list.map((x, i) => `--- ${i + 1}. ${x.m.name}\n${x.text}`).join('\n') }),
      { ...common, noTools: true, model: 'sonnet', effort: 'low' },
    );
    if (chain.stopped) return { ok: false, text: '', files: [] };
    const n = Number(pick.text.match(/선택\s*[:：]\s*(\d)/)?.[1]);
    if (n >= 1 && n <= list.length) pickIdx = n - 1;
    absorb = pick.text.match(/흡수\s*[:：]([^\n]*)/)?.[1]?.trim() || '없음';
    for (const line of pick.text.split('\n')) {
      const mm = line.match(/보조\s*[:：]?\s*(.+?)\s*[—-]\s*(.+)/);
      if (!mm) continue;
      const who = list.find((x) => mm[1].includes(x.m.name));
      if (who) roles.set(who.m.id, mm[2].trim());
    }
  }
  const lead = list[pickIdx].m;
  const helpers = list.filter((_, i) => i !== pickIdx).map((x) => x.m);
  const chosen = list[pickIdx].text;
  const g = grades.get(lead.id) || {};

  // 3a. 보조 (동시에, 짧게)
  const assists = await Promise.all(
    helpers.map((h) =>
      runTask(roomId, h.id, fill(P_ASSIST, { lead: lead.name, chosen: oneLine(chosen, 300), role: roles.get(h.id) || '근거 자료와 빠진 관점 보완', brief }), {
        ...common, model: grades.get(h.id)?.model || 'sonnet', effort: 'low', maxTurns: 10,
      }),
    ),
  );
  if (chain.stopped) return { ok: false, text: '', files: [] };

  // 3b. 진행자가 결과물을 만든다 (팀장이 정한 등급)
  const made = await runTask(
    roomId,
    lead.id,
    fill(P_LEAD, { brief, chosen, absorb, assists: helpers.map((h, i) => `--- ${h.name}\n${(assists[i].text || '').trim() || '(없음)'}`).join('\n') }),
    { ...common, model: g.model || 'sonnet', effort: g.effort || 'medium' },
  );
  if (chain.stopped) return { ok: false, text: '', files: [] };
  const files = [...(made.message?.files || [])];

  // 4. 평가·피드백 (댓글)
  const reviews = await Promise.all(
    helpers.map((h) =>
      runTask(roomId, h.id, fill(P_REVIEW, { axes: reviewAxesLine(lead), lead: lead.name, result: oneLine(made.text, 800), files: files.map((f) => f.path).join(', ') || '(파일 없음 — 답변 내용으로 평가)' }), {
        ...common, model: 'sonnet', effort: 'low', tools: ['Read'], maxTurns: 5,
      }),
    ),
  );
  if (chain.stopped) return { ok: false, text: '', files: [] };
  const comments = helpers.map((h, i) => ({ name: h.name, text: (reviews[i].text || '').trim() })).filter((c) => c.text && !/고칠\s*점\s*없음/.test(c.text));

  // 5. 개선
  let final = made;
  if (comments.length) {
    final = await runTask(roomId, lead.id, fill(P_IMPROVE, { comments: comments.map((c) => `--- ${c.name}\n${c.text}`).join('\n') }), {
      ...common, internal: finalInternal, model: g.model || 'sonnet', effort: 'low', tools: ['Read', 'Edit', 'Write'], maxTurns: 10, extraFiles: files,
    });
    for (const f of final.message?.files || []) if (!files.some((x) => x.path === f.path)) files.push(f);
  }
  let message = final.message || made.message;
  if (!finalInternal && final === made && made.message) {
    // 고칠 점이 없어 개선 단계가 없었으면 진행자의 결과를 채널에 올린다
    message = db.addMessage({ roomId, authorKind: 'agent', authorId: lead.id, text: made.text || '(답변 없음)', files, meta: { team: true } });
    broadcast('message', message);
  }
  return {
    ok: made.ok,
    lead: lead.id,
    text: [made.text, final !== made ? final.text : ''].filter(Boolean).join('\n\n'),
    message,
    files,
    usage: { calls: (chain.calls || 0) - before.calls, tokens: (chain.tokens || 0) - before.tokens },
  };
}

// ---------- 5. 상호 코멘트 ----------
const P_COMMENT = `[상호 코멘트 — 짧은 댓글만. 고치지 않는다]
같은 요청에서 다른 팀원들이 낸 결과:
{{others}}

네 결과: {{mine}}

다른 팀원 결과 중 최종 결과물에 반영해야 할 것을 댓글로 남긴다. 최대 2개, 각 1~2줄.
형식: @이름 (구체적 지적·보완 제안. 네 분야 관점의 근거 포함)
결과가 서로 어긋나는 곳(숫자·방향·용어)이 있으면 그것부터 짚는다.
남길 말이 없으면 "코멘트 없음"만 쓴다. 칭찬 금지.`;

const P_APPLY = `[상호 코멘트 반영]
너의 결과에 달린 댓글:
{{comments}}

타당한 지적은 결과 파일에 Edit로 반영한다(전체를 새로 쓰지 않는다). 동의하지 않으면 이유 1줄.
답변 3줄 이내: 반영한 것 / 반영하지 않은 것과 이유.`;

// results: [{ memberId, name, text, files }]  (2명 이상일 때만 의미가 있다)
export async function runCrossComments(roomId, { chain, results }) {
  const room = db.getRoom(roomId);
  const all = people();
  const parts = results.filter((r) => all[r.memberId]);
  if (!room || parts.length < 2 || !getPrefs().crossComments || freeMode()) return { comments: [], applied: [] };
  const roomMembers = room.memberIds.map((id) => all[id]).filter(Boolean);
  const common = { chain, internal: true, phase: 'comment', noTranscript: true, fresh: true, noSession: true, noDelegate: true };
  const summary = (r) => `${r.name}: ${oneLine(r.text, 500)}${r.files?.length ? ` (파일: ${r.files.map((f) => f.path).join(', ')})` : ''}${reviewAxesLine(all[r.memberId]) ? `\n  └ ${reviewAxesLine(all[r.memberId])}` : ''}`;
  jamThreadNote(roomId, chain.threadId, `상호 코멘트: ${parts.map((p) => p.name).join(', ')} — 서로의 결과에 짧은 댓글을 남기고 반영합니다.`);

  const res = await Promise.all(
    parts.map((p) =>
      runTask(roomId, p.memberId, fill(P_COMMENT, { others: parts.filter((o) => o !== p).map(summary).join('\n'), mine: oneLine(p.text, 300) }), {
        ...common, model: 'sonnet', effort: 'low', tools: ['Read'], maxTurns: 4, quietIf: '^\\s*코멘트\\s*없음\\s*$',
      }),
    ),
  );
  if (chain.stopped) return { comments: [], applied: [] };
  // 댓글을 받는 사람별로 모은다
  const inbox = new Map();
  const comments = [];
  parts.forEach((p, i) => {
    const text = (res[i].text || '').trim();
    if (!text || /^코멘트\s*없음/.test(text)) return;
    comments.push({ from: p.name, text });
    for (const line of text.split('\n')) {
      for (const t of findMentions(line, roomMembers)) {
        if (t.id === p.memberId || !parts.some((x) => x.memberId === t.id)) continue;
        if (!inbox.has(t.id)) inbox.set(t.id, []);
        inbox.get(t.id).push(`${p.name}: ${line.trim()}`);
      }
    }
  });
  // 파일을 만든 팀원만 직접 반영한다 (글로만 답한 팀원 몫은 팀장이 최종 보고에 반영)
  const applied = await Promise.all(
    [...inbox.entries()].map(async ([id, lines]) => {
      const p = parts.find((x) => x.memberId === id);
      if (!p?.files?.length || !all[id]?.capabilities.includes('files')) return null;
      const r = await runTask(roomId, id, fill(P_APPLY, { comments: lines.join('\n') }), {
        ...common, model: 'sonnet', effort: 'low', tools: ['Read', 'Edit'], maxTurns: 8,
      });
      return { name: p.name, text: r.text };
    }),
  );
  return { comments, applied: applied.filter(Boolean) };
}
