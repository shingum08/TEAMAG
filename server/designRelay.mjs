// 디자인 함께 만들기 (릴레이 캔버스)
// 디자이너 2~3명이 각자 완성 시안을 만드는 대신, 하나의 HTML 캔버스를 라운드마다 돌아가며 고친다.
//  ① 브리프 정렬(텍스트) → ①b 합의 → ② 방향 스펙(텍스트, 슬롯별 강제 축) → ②b 방향 선택(사용자 또는 팀장)
//  → ③ 골격 1명 → ④ 라운드: 조언자 코멘트(앵커·수치 강제) → 작성자 패치(자기 구역만, Edit만) → 서버 캡처
//  → ⑤ 마감 → 서버가 토큰을 합쳐 outputs/최종_디자인_*.html 저장 → ⑥ 팀장 체크리스트 검토
// 프롬프트를 어긴 결과는 파일 가드가 되돌리고, 규칙(토큰·앵커·글꼴)은 코드 검사로 확인한다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as db from './db.mjs';
import { getPrefs } from './prefs.mjs';
import { designSeedNote } from './designSeed.mjs';
import { ensureRoomDir, fileInfo, OUTPUTS_DIR } from './workspace.mjs';
import { broadcast } from './events.mjs';
import { runTask, jamThreadNote, reserveJamStamp, fiveHourPercent, WORK_DIR, SHOT_SCRIPT } from './orchestrator.mjs';
import * as P from './prompts.designRelay.mjs';
import { guardTask, snapshot, restore } from './fsGuard.mjs';
import { failedChecks, mustFixCount, mustFixLines, adviceValid, ledgerCounts } from './designChecks.mjs';

const LEADER_ID = 'leader';
const SECTIONS = ['hero', 'proof', 'demo', 'detail', 'cta'];
const GATE_MS = 5 * 60 * 1000;
const pendingChoices = new Map(); // stamp → { roomId, options, resolve }

// ---------- 사용자 방향 선택 (오너 게이트) ----------
export function chooseDesign(stamp, choice, note = '') {
  const p = pendingChoices.get(stamp);
  if (!p) return false;
  const opt = p.options.find((o) => o.id === Number(choice));
  if (!opt) return false;
  pendingChoices.delete(stamp);
  p.resolve({ id: opt.id, note: String(note || '').slice(0, 300), by: 'user' });
  return true;
}

function waitForChoice(stamp, roomId, options, chain) {
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (chain.stopped && pendingChoices.has(stamp)) {
        pendingChoices.delete(stamp);
        clearInterval(timer);
        resolve(null);
      }
    }, 2000);
    const timeout = setTimeout(() => {
      if (!pendingChoices.has(stamp)) return;
      pendingChoices.delete(stamp);
      clearInterval(timer);
      console.log(`OWNER_GATE timeout ${stamp}`);
      resolve({ timeout: true });
    }, GATE_MS);
    pendingChoices.set(stamp, {
      roomId,
      options,
      resolve: (v) => {
        clearTimeout(timeout);
        clearInterval(timer);
        resolve(v);
      },
    });
  });
}

// ---------- 도우미 ----------
function serverShot(base, src, out, w = 1440, h = 2400) {
  return new Promise((resolve) => {
    fs.mkdirSync(path.dirname(path.join(base, out)), { recursive: true });
    const child = spawn(process.execPath, [SHOT_SCRIPT, src, out, String(w), String(h)], { cwd: base, stdio: 'ignore', windowsHide: true });
    const kill = setTimeout(() => child.kill(), 90 * 1000);
    child.on('exit', () => {
      clearTimeout(kill);
      resolve(fs.existsSync(path.join(base, out)));
    });
    child.on('error', () => {
      clearTimeout(kill);
      resolve(false);
    });
  });
}

const read = (base, rel) => {
  try {
    return fs.readFileSync(path.join(base, rel), 'utf8');
  } catch {
    return '';
  }
};
const append = (base, rel, text) => fs.appendFileSync(path.join(base, rel), text, 'utf8');
const oneLine = (s, n = 300) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

// 슬롯(강제 축)과 섹션 소유를 정한다. 기본 디자이너 id가 아니면 남은 축을 차례로 준다.
function assignSlots(designers) {
  const keys = Object.keys(P.AXES);
  const taken = new Set(designers.map((m) => m.id).filter((id) => P.AXES[id]));
  const free = keys.filter((k) => !taken.has(k));
  const slot = new Map();
  for (const m of designers) {
    if (P.AXES[m.id]) slot.set(m.id, { key: m.id, ...P.AXES[m.id] });
    else if (free.length) {
      const k = free.shift();
      slot.set(m.id, { key: k, ...P.AXES[k] });
    } else slot.set(m.id, { key: 'designer', ...P.AXES.designer });
  }
  const owner = new Map(); // 섹션 → 팀원
  for (const m of designers) for (const sec of slot.get(m.id).owns) if (!owner.has(sec)) owner.set(sec, m);
  for (const sec of SECTIONS) if (!owner.has(sec)) owner.set(sec, designers[0]); // 빠진 슬롯의 구역은 대표가 겸한다
  const secsOf = (m) => SECTIONS.filter((sec) => owner.get(sec)?.id === m.id);
  const ownership = designers.map((m) => `${secsOf(m).join('·') || '(없음)'}→${m.name}`).join(', ');
  return { slot, owner, secsOf, ownership };
}

// 방향 스펙 글에서 이름·팔레트·위험을 뽑아 카드용 데이터로
function parseSpec(text) {
  const t = String(text || '');
  const pick = (re) => (t.match(re)?.[1] || '').trim();
  const paletteLine = pick(/팔레트\s*[:：]([^\n]*)/);
  return {
    name: pick(/방향\s*이름\s*[:：]([^\n]*)/).slice(0, 40) || '이름 없는 방향',
    concept: pick(/한\s*줄\s*컨셉\s*[:：]([^\n]*)/).slice(0, 120),
    palette: (paletteLine.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) || []).slice(0, 7),
    fonts: pick(/글꼴\s*[:：]([^\n]*)/).slice(0, 80),
    risk: pick(/실패할\s*위험\s*[:：]([^\n]*)/).slice(0, 120),
    wire: (t.match(/[┌╭][\s\S]*?[┘╯]/) || [''])[0].slice(0, 1200),
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function specsHtml(options) {
  const cards = options
    .map(
      (o) => `<article><div class="ax">${esc(o.axis)} · ${esc(o.member)}</div><h2>${o.id}. ${esc(o.name)}</h2>
<div class="sw">${o.palette.map((c) => `<i style="background:${c}" title="${c}"></i>`).join('')}</div>
<p>${esc(o.concept)}</p><p class="f">${esc(o.fonts)}</p><pre>${esc(o.wire)}</pre><p class="r">위험: ${esc(o.risk || '-')}</p></article>`,
    )
    .join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<title>방향 스펙</title><style>
body{margin:0;padding:40px;background:#f4f4f1;font-family:"Pretendard Variable",Pretendard,sans-serif;color:#1d1d1f}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:20px}
article{background:#fff;border-radius:16px;padding:22px;box-shadow:0 1px 2px rgba(0,0,0,.06),0 8px 24px rgba(0,0,0,.06)}
.ax{font-size:12px;color:#6b6b70;font-weight:600}h2{margin:6px 0 12px;font-size:20px}
.sw{display:flex;gap:6px;margin-bottom:12px}.sw i{width:36px;height:36px;border-radius:8px;border:1px solid rgba(0,0,0,.08)}
p{margin:6px 0;font-size:14px;line-height:1.6}.f{color:#55555a}.r{color:#b4232c}
pre{font:12px/1.35 ui-monospace,Consolas,monospace;background:#f7f7f5;padding:10px;border-radius:8px;overflow:auto;white-space:pre}
</style></head><body><main>${cards}</main></body></html>`;
}

// tokens.css를 HTML 안에 합친다 (outputs로 옮겨도 깨지지 않게)
function inlineTokens(html, tokens) {
  const style = `<style id="tokens">\n${tokens}\n</style>`;
  const re = /<link[^>]+href\s*=\s*["'](\.\/)?tokens\.css["'][^>]*>/i;
  if (re.test(html)) return html.replace(re, style);
  return html.includes('</head>') ? html.replace('</head>', `${style}\n</head>`) : `${style}\n${html}`;
}

function postRoundNote(roomId, threadId, text, jamRound) {
  const msg = db.addMessage({ roomId, authorKind: 'system', text, threadId, meta: { ...(threadId ? { internal: true } : {}), jam: true, jamRound } });
  broadcast('message', msg);
  if (threadId) broadcast('thread', db.threadSummary(roomId, threadId));
  return msg;
}

// ---------- 본체 ----------
export async function runDesignRelay(roomId, { designers, brief, chain, finalInternal = false, finalPhase = null }) {
  const room = db.getRoom(roomId);
  if (!room || !designers?.length) throw new Error('방이나 디자이너가 없습니다.');
  const prefs = getPrefs();
  const base = ensureRoomDir(room);
  const stamp = reserveJamStamp(roomId, base);
  const dir = `${WORK_DIR}/jam/${stamp}`;
  fs.mkdirSync(path.join(base, dir, 'specs'), { recursive: true });
  const F = {
    canvas: `${dir}/canvas.html`,
    tokens: `${dir}/tokens.css`,
    ledger: `${dir}/decisions.md`,
    specs: `${dir}/specs.html`,
    shot: (r) => `${dir}/round-${r}.png`,
    pc: `${dir}/final-pc.png`,
    mobile: `${dir}/final-mobile.png`,
    final: `${OUTPUTS_DIR}/최종_디자인_${stamp}.html`,
  };
  const store = path.join(base, dir, '.snap');
  const scope = [dir, OUTPUTS_DIR];
  const before = { calls: chain.calls || 0, tokens: chain.tokens || 0, five: fiveHourPercent() };
  const hasLeader = room.memberIds.includes(LEADER_ID);
  const stopped = () => chain.stopped;
  const STOP = { ok: false, text: '', files: [] };
  const common = { internal: true, noTranscript: true, fresh: true, noSession: true, chain, phase: 'jam' };
  const { slot, secsOf, ownership } = assignSlots(designers);
  const byId = new Map(designers.map((m) => [m.id, m]));

  jamThreadNote(
    roomId,
    chain.threadId,
    `디자인 함께 만들기 시작: ${designers.map((m) => `${m.name}(${slot.get(m.id).label})`).join(', ')} — 브리프 정렬 → 방향 스펙 → 하나의 시안을 라운드마다 돌아가며 고칩니다.`,
  );
  fs.writeFileSync(path.join(base, F.ledger), `# 디자인 결정 원장 (${stamp})\n\n섹션 소유: ${ownership}\n\n`, 'utf8');

  // ① 브리프 정렬 (전원, 도구 없음)
  const aligned = await Promise.all(
    designers.map((m) =>
      runTask(roomId, m.id, P.fill(P.P_ALIGN, { brief, name: m.name, perspective: m.perspective || m.role }), {
        ...common, jam: 'align', noTools: true, model: 'sonnet', effort: 'low', maxTurns: 6,
      }),
    ),
  );
  if (stopped()) return STOP;
  const positions = designers.map((m, i) => ({ m, text: aligned[i].text.trim() })).filter((x) => x.text);
  if (!positions.length) throw new Error('브리프 정렬 답이 없습니다.');
  const positionsText = positions.map((x) => `--- ${x.m.name} (${slot.get(x.m.id).label})\n${x.text}`).join('\n');

  // ①b 합의 (팀장 또는 첫 디자이너, 도구 없음). 실패하면 입장 원문을 그대로 쓴다.
  const cons = await runTask(roomId, hasLeader ? LEADER_ID : designers[0].id, P.fill(P.P_CONSENSUS, { brief, positions: positionsText, a: 'A의 입장', b: 'B의 입장' }), {
    ...common, jam: 'consensus', noTools: true, model: 'sonnet', effort: 'low', maxTurns: 6,
  });
  if (stopped()) return STOP;
  const consensus = cons.text.trim() || positionsText;
  append(base, F.ledger, `## #1 브리프 합의\n${consensus}\n\n`);

  // ② 방향 스펙 (전원, 텍스트만, 슬롯별 강제 축 + 서로 다른 무작위 시드)
  const diverged = await Promise.all(
    designers.map((m) => {
      const ax = slot.get(m.id);
      return runTask(
        roomId,
        m.id,
        P.fill(P.P_DIVERGE, { consensus, axis_label: ax.label, axis_allow: ax.allow, axis_forbid: ax.forbid, seed_note: designSeedNote('jam') }),
        { ...common, jam: 'diverge', noTools: true, model: 'sonnet', effort: 'low', maxTurns: 8 },
      );
    }),
  );
  if (stopped()) return STOP;
  const specs = designers.map((m, i) => ({ m, text: diverged[i].text.trim() })).filter((x) => x.text && !/<html|<!doctype/i.test(x.text));
  if (specs.length < Math.min(2, designers.length)) throw new Error(`방향 스펙이 ${specs.length}개뿐입니다.`);
  const options = specs.map((x, i) => ({ id: i + 1, memberId: x.m.id, member: x.m.name, axis: slot.get(x.m.id).label, ...parseSpec(x.text) }));
  specs.forEach((x, i) => fs.writeFileSync(path.join(base, dir, 'specs', `${i + 1}.md`), x.text, 'utf8'));
  fs.writeFileSync(path.join(base, F.specs), specsHtml(options), 'utf8');
  const specsBlock = specs.map((x, i) => `--- ${i + 1}. ${x.m.name} (${slot.get(x.m.id).label})\n${x.text}`).join('\n');
  postRoundNote(roomId, chain.threadId, `방향 스펙 ${options.length}개가 나왔습니다.`, { kind: 'specs', stamp, file: F.specs, options: options.map(({ wire, ...o }) => o) });

  // ②b 방향 선택: 사용자(켜져 있을 때, 5분) → 아니면 팀장이 브리프 적합으로 고른다 → 실패하면 브리프 최적화 슬롯
  let choice = null;
  if (prefs.designRelayOwnerGate) {
    const gate = db.addMessage({
      roomId,
      authorKind: 'system',
      text: '디자인 방향을 골라 주세요. 5분 안에 고르지 않으면 팀장이 고른 방향으로 진행합니다.',
      meta: { designChoose: { stamp, status: 'waiting', options: options.map(({ wire, ...o }) => o) } },
    });
    broadcast('message', gate);
    const got = await waitForChoice(stamp, roomId, options, chain);
    if (got === null || stopped()) {
      const cancelled = db.patchMessageMeta(gate.id, { designChoose: { stamp, status: 'cancelled', options: options.map(({ wire, ...o }) => o) } });
      broadcast('message-update', cancelled);
      return STOP;
    }
    if (got && !got.timeout) choice = got;
    const updated = db.patchMessageMeta(gate.id, {
      designChoose: { stamp, status: choice ? 'chosen' : 'timeout', chosen: choice?.id || null, options: options.map(({ wire, ...o }) => o) },
    });
    broadcast('message-update', updated);
  }
  if (!choice) {
    const pick = await runTask(roomId, hasLeader ? LEADER_ID : designers[0].id, P.fill(P.P_PICK, { consensus, specs: specsBlock }), {
      ...common, jam: 'pick', noTools: true, model: 'sonnet', effort: 'low', maxTurns: 4,
    });
    if (stopped()) return STOP;
    const n = Number(pick.text.match(/선택\s*[:：]\s*(\d)/)?.[1]);
    const absorb = pick.text.match(/흡수\s*[:：]([^\n]*)/)?.[1]?.trim() || '';
    const fallback = options.find((o) => slot.get(o.memberId).key === 'designer') || options[0];
    const opt = options.find((o) => o.id === n) || fallback;
    choice = { id: opt.id, note: absorb && !/^없음/.test(absorb) ? absorb : '', by: options.find((o) => o.id === n) ? 'leader' : 'rule' };
  }
  const chosen = options.find((o) => o.id === choice.id);
  db.addDesignChoice({
    stamp, room_id: roomId, chosen: `${chosen.axis}:${chosen.name}`,
    rejected: options.filter((o) => o.id !== chosen.id).map((o) => `${o.axis}:${o.name}`).join(' | '), note: `${choice.by}${choice.note ? ` — ${choice.note}` : ''}`,
  });
  append(base, F.ledger, `## 방향 선택\n- 선택: ${chosen.id}. ${chosen.name} (${chosen.axis}, ${chosen.member}) — ${choice.by === 'user' ? '사용자' : choice.by === 'leader' ? '팀장' : '기본 규칙'}\n- 흡수: ${choice.note || '없음'}\n\n`);

  // ③ 골격: 고른 방향을 쓴 디자이너가 만든다. 캔버스가 안 생기면 다음 방향으로 1회 재시도.
  const order = [chosen, ...options.filter((o) => o.id !== chosen.id)];
  let builder = null;
  for (const opt of order.slice(0, 2)) {
    const b = byId.get(opt.memberId);
    const specText = specs.find((x) => x.m.id === b.id).text;
    const others = choice.note || specs.filter((x) => x.m.id !== b.id).map((x) => `${x.m.name}: ${oneLine(parseSpec(x.text).concept, 120)}`).join(' / ');
    const g = await guardTask(base, {
      tag: 'skeleton', scope, store, allow: [`${dir}/`], log: console.log,
      run: () =>
        runTask(
          roomId,
          b.id,
          P.fill(P.P_SKELETON, { chosen: `${opt.id}. ${opt.name}\n${specText}`, from_others: others, ownership, tokens_path: F.tokens, canvas_path: F.canvas, shot_path: F.shot(0), ledger_path: F.ledger }),
          { ...common, jam: 'skeleton', effort: 'medium', maxTurns: 20, tools: ['Read', 'Write', 'Edit', 'Bash'] },
        ),
    });
    if (stopped()) return STOP;
    if (fs.existsSync(path.join(base, F.canvas))) {
      builder = b;
      break;
    }
    console.log(`RELAY 골격 실패 (${b.name}) ${g.res?.status}`);
  }
  if (!builder) throw new Error('캔버스 골격이 만들어지지 않았습니다.');
  if (!fs.existsSync(path.join(base, F.tokens))) fs.writeFileSync(path.join(base, F.tokens), ':root{}\n', 'utf8');

  // 결정적 검사 → 실패하면 골격 담당이 1회 고친다
  let fails = failedChecks(read(base, F.canvas), read(base, F.tokens));
  if (fails.length) {
    console.log(`RELAY 검사 실패 → 1회 재작업: ${fails.map((f) => f.id).join(', ')}`);
    await guardTask(base, {
      tag: 'fix', scope, store, allow: [F.canvas, F.tokens],
      run: () =>
        runTask(roomId, builder.id, P.fill(P.P_FIX_CHECKS, { canvas_path: F.canvas, tokens_path: F.tokens, failures: fails.map((f) => `- ${f.msg}`).join('\n') }), {
          ...common, jam: 'fix', model: 'sonnet', effort: 'low', maxTurns: 10, tools: ['Read', 'Edit'],
        }),
    });
    if (stopped()) return STOP;
    fails = failedChecks(read(base, F.canvas), read(base, F.tokens));
    if (fails.length) console.log(`RELAY 검사 재실패(통과 처리): ${fails.map((f) => f.id).join(', ')}`);
  }
  if (!fs.existsSync(path.join(base, F.shot(0)))) await serverShot(base, F.canvas, F.shot(0));
  let baseSnap = snapshot(base, 'base', { scope: [dir], store });
  postRoundNote(roomId, chain.threadId, `골격: ${builder.name}`, { kind: 'skeleton', stamp, round: 0, writer: builder.id, shot: F.shot(0), failed: fails.map((f) => f.id) });

  // ④ 릴레이 라운드: 작성자가 라운드마다 바뀐다. 골격 담당은 1라운드에 조언자로 빠진다.
  const rounds = designers.length < 2 ? 0 : Math.max(1, Math.min(3, prefs.designRelayRounds || 2));
  const builderIdx = designers.findIndex((m) => m.id === builder.id);
  let roundsDone = 0;
  let mustTotal = 0;
  let appliedTotal = 0;
  let lastShot = F.shot(0);
  for (let r = 0; r < rounds; r += 1) {
    const rb = { calls: chain.calls || 0, tokens: chain.tokens || 0 };
    const writer = designers[(builderIdx + 1 + r) % designers.length];
    const advisers = designers.filter((m) => m.id !== writer.id).slice(0, prefs.designRelayAdvisers || 2);
    const adviseText = (m) =>
      P.fill(P.P_ADVISE, { canvas_path: F.canvas, round_shot: lastShot, writer: writer.name, writer_secs: secsOf(writer).join(', '), my_secs: secsOf(m).join(', ') || '(없음)' });
    const comments = await Promise.all(
      advisers.map(async (m) => {
        const o = { ...common, jam: 'advise', model: 'sonnet', effort: 'low', maxTurns: 5, tools: ['Read'] };
        let res = await runTask(roomId, m.id, adviseText(m), o);
        if (!stopped() && res.ok && !adviceValid(res.text)) {
          console.log(`ADVISE retry ${stamp} r${r + 1} ${m.id}`);
          res = await runTask(roomId, m.id, P.fill(P.P_ADVISE_RETRY, { original: adviseText(m) }), o);
        }
        return { m, text: res.text || '' };
      }),
    );
    if (stopped()) return STOP;
    const valid = comments.filter((c) => c.text.trim());
    const mf = mustFixCount(valid);
    if (mf === 0) {
      db.addDesignRound({ room_id: roomId, stamp, round: r + 1, writer: writer.id, must_fix: 0, resolved: 0, calls: (chain.calls || 0) - rb.calls, tokens: (chain.tokens || 0) - rb.tokens, shot: lastShot, note: 'early-stop' });
      postRoundNote(roomId, chain.threadId, `라운드 ${r + 1}: 고칠 점(must-fix)이 없어 라운드를 일찍 끝냅니다.`, { kind: 'round', stamp, round: r + 1, writer: writer.id, mustFix: 0, applied: 0, held: 0, early: true });
      break;
    }
    mustTotal += mf;
    const commentsText = valid.map((c) => `--- ${c.m.name}\n${c.text.trim()}`).join('\n');
    let patched = null;
    let guardHit = false;
    for (let attempt = 0; attempt < 2 && !patched; attempt += 1) {
      const g = await guardTask(base, {
        tag: `r${r + 1}-${attempt}`, scope, store, allow: [F.canvas, F.tokens, F.ledger],
        run: () =>
          runTask(
            roomId,
            writer.id,
            P.fill(P.P_PATCH, { canvas_path: F.canvas, tokens_path: F.tokens, writer_secs: secsOf(writer).join(', ') || '(없음)', comments: commentsText, ledger_path: F.ledger, round: r + 1, writer: writer.name }),
            { ...common, jam: 'patch', effort: 'low', maxTurns: 12, tools: ['Read', 'Edit'] },
          ),
      });
      if (g.violations.length) guardHit = true;
      if (stopped()) return STOP;
      if (!fs.existsSync(path.join(base, F.canvas))) {
        restore(base, baseSnap, [F.canvas, F.tokens]);
        console.log(`RELAY r${r + 1} 캔버스가 사라져 이전 상태로 복구`);
        break;
      }
      if (g.res?.ok) patched = g.res;
    }
    const shot = F.shot(r + 1);
    await serverShot(base, F.canvas, shot);
    if (fs.existsSync(path.join(base, shot))) lastShot = shot;
    const { applied, held } = ledgerCounts(read(base, F.ledger), r + 1);
    appliedTotal += Math.min(applied, mf);
    roundsDone += 1;
    baseSnap = snapshot(base, `base-r${r + 1}`, { scope: [dir], store });
    db.addDesignRound({
      room_id: roomId, stamp, round: r + 1, writer: writer.id, must_fix: mf, resolved: Math.min(applied, mf),
      calls: (chain.calls || 0) - rb.calls, tokens: (chain.tokens || 0) - rb.tokens, shot, note: [patched ? '' : 'patch-failed', guardHit ? 'guard:1' : ''].filter(Boolean).join(' ') || null,
    });
    postRoundNote(
      roomId,
      chain.threadId,
      `라운드 ${r + 1}: ${writer.name} 편집 · 고칠 점 ${mf}개 · 반영 ${applied} · 보류 ${held}${patched ? '' : ' (패치 실패, 다음 단계로)'}`,
      { kind: 'round', stamp, round: r + 1, writer: writer.id, advisers: advisers.map((m) => m.id), mustFix: mf, applied, held, shot: fs.existsSync(path.join(base, shot)) ? shot : null, mustFixLines: valid.flatMap((c) => mustFixLines(c.text)).slice(0, 4) },
    );
  }

  // ⑤ 마감: 골격 담당이 미해결 고칠 점·모바일을 처리한다
  const fin = await guardTask(base, {
    tag: 'finish', scope, store, allow: [F.canvas, F.tokens, F.ledger, F.pc, F.mobile, `${WORK_DIR}/shots/`],
    run: () =>
      runTask(roomId, builder.id, P.fill(P.P_FINISH, { canvas_path: F.canvas, tokens_path: F.tokens, ledger_path: F.ledger, shot_pc: F.pc, shot_mobile: F.mobile, final_path: F.final }), {
        ...common, jam: 'finish', effort: 'high', maxTurns: 15, tools: ['Read', 'Edit', 'Bash'],
      }),
  });
  if (stopped()) return STOP;
  if (!fs.existsSync(path.join(base, F.canvas))) restore(base, baseSnap, [F.canvas, F.tokens]);
  // 서버가 토큰을 합쳐 최종 파일로 저장
  const finalHtml = inlineTokens(read(base, F.canvas), read(base, F.tokens));
  if (!finalHtml.trim()) throw new Error('최종 캔버스가 비었습니다.');
  fs.writeFileSync(path.join(base, F.final), finalHtml, 'utf8');
  db.setDesignFinal(stamp, F.final);
  const finalFails = failedChecks(read(base, F.canvas), read(base, F.tokens)).filter((c) => c.id !== 'tokens-link');
  if (finalFails.length) console.log(`RELAY 최종 검사 경고: ${finalFails.map((f) => f.id).join(', ')}`);
  if (!fs.existsSync(path.join(base, F.pc))) await serverShot(base, F.final, F.pc, 1440, 2400);
  if (!fs.existsSync(path.join(base, F.mobile))) await serverShot(base, F.final, F.mobile, 390, 2400);
  const finalInfo = fileInfo(base, F.final);
  const files = [finalInfo].filter(Boolean);

  const calls = (chain.calls || 0) - before.calls;
  const five = fiveHourPercent();
  const stats = `함께 만들기 ${designers.length}인 · ${roundsDone}라운드 · 호출 ${calls + (!finalInternal && hasLeader ? 1 : 0)}회${before.five !== null && five !== null ? ` · 5시간 ${before.five}%→${five}%` : ''} · 고칠 점 ${appliedTotal}/${mustTotal} 반영`;
  console.log(`[디자인 잼] ${stamp} ${stats}`);
  const summary = `${stats}\n${fin.res?.text || ''}`.trim();

  // ⑥ 보고: 사용자가 직접 부른 경우는 팀장이 체크리스트로 채널에 보고. 팀장이 맡긴 일·프로젝트는 팀장이 이어서 정리한다.
  let message = fin.res?.message || null;
  let text = summary;
  if (!finalInternal) {
    if (hasLeader) {
      const rev = await runTask(roomId, LEADER_ID, P.fill(P.P_LEADER_REVIEW, { final_path: F.final, ledger_path: F.ledger, shot_pc: F.pc, shot_mobile: F.mobile, stats }), {
        ...common, internal: false, phase: finalPhase || undefined, jam: 'review', model: 'sonnet', effort: 'low', maxTurns: 6, tools: ['Read'], extraFiles: files,
      });
      if (rev.ok) {
        message = rev.message;
        text = rev.text;
      }
    }
    if (!hasLeader || !message || message.threadId) {
      // 팀장이 없거나 검토가 실패하면 마감 요약을 대표 디자이너 이름으로 채널에 올린다
      message = db.addMessage({ roomId, authorKind: 'agent', authorId: builder.id, text: summary, files, meta: { jam: true, usage: { calls: (chain.calls || 0) - before.calls, tokens: (chain.tokens || 0) - before.tokens, fiveStart: before.five, fiveEnd: fiveHourPercent() } } });
      broadcast('message', message);
    }
  }
  return {
    ok: fs.existsSync(path.join(base, F.final)),
    text,
    message,
    files,
    finalHtml: F.final,
    ledger: F.ledger,
    usage: { calls: (chain.calls || 0) - before.calls, tokens: (chain.tokens || 0) - before.tokens },
  };
}

// 방에서 "중단"을 누르면 기다리던 방향 선택도 끝낸다
export function cancelDesignChoices(roomId) {
  let n = 0;
  for (const [stamp, p] of pendingChoices) {
    if (p.roomId !== roomId) continue;
    pendingChoices.delete(stamp);
    p.resolve(null);
    n += 1;
  }
  return n;
}
