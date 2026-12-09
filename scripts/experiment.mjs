// 연동 효과 비교 실험 (발표용). 켜져 있는 Team AG에 같은 요청을 스위치만 바꿔 보내고 결과를 표로 남긴다.
//   node scripts/experiment.mjs --zip <jazz zip 경로> [--only review,doc,free]
// 실험
//   R0/R1  zip 분야별 검토 — 코드 지도 끔 / 켬                 (품질: jazz 정답지 채점)
//   D0/D1  설명서 PDF 질문 10개 — 문서 변환(MarkItDown) 끔 / 켬  (품질: 정답 10개 중 맞힌 수)
//   F0/F1  무료 체험판(Gemini)으로 D와 같은 질문 — 문서 변환 끔 / 켬 (Gemini 키가 있을 때만)
// 측정: 토큰(종류별), 추정·실제 사용량(Pro 기준과 지금 플랜 기준), 걸린 시간, 품질 점수
// 결과: data/실험결과.md, data/experiments.jsonl
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from '../server/paths.mjs';
import { ppOfUsage } from '../server/usageMeter.mjs';
import { planAt, PLANS } from '../server/plan.mjs';
import { scoreReview, scoreQA } from './eval.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const ZIP = opt('--zip');
const ONLY = (opt('--only') || 'review,doc,free').split(',');
const settings = (() => { try { return JSON.parse(fs.readFileSync(path.join(PATHS.root, 'config', 'settings.json'), 'utf8')); } catch { return {}; } })();
const BASE = `http://localhost:${process.env.TEAM_AG_PORT || settings.port || 3939}`;
const H = { 'x-teamag': '1' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REVIEW_TEXT = '상용서비스를 준비중인 재즈 솔로 및 워킹베이스 생성프로그램입니다. 각 분야별 개선사항을 찾아서 피드백 부탁드립니다.';
const QA = JSON.parse(fs.readFileSync(path.join(PATHS.root, 'eval', 'guide_qa_key.json'), 'utf8'));
const DOC = path.join(PATHS.root, 'eval', 'TEAMAG_설명서.pdf');

async function api(p, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(BASE + p, { method, headers: { ...H, ...(body && !(body instanceof Buffer) ? { 'content-type': 'application/json' } : {}), ...headers }, body: body instanceof Buffer ? body : body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${t.slice(0, 200)}`);
  try { return JSON.parse(t); } catch { return t; }
}
const log = (...a) => console.log(new Date().toLocaleTimeString('ko-KR'), ...a);

function usageBetween(fromIso, toIso) {
  const rows = fs.readFileSync(PATHS.usageLog, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((r) => r && r.ts >= fromIso && r.ts <= toIso);
  const tok = { in: 0, out: 0, cr: 0, cc: 0 };
  let pp = 0, calls = 0, gemini = 0, errors = 0;
  const utils = [];
  for (const r of rows) {
    if (!r.ok) { errors += 1; continue; }
    calls += 1;
    tok.in += r.inputTokens || 0; tok.out += r.outputTokens || 0; tok.cr += r.cacheReadTokens || 0; tok.cc += r.cacheCreationTokens || 0;
    if (r.provider === 'gemini') gemini += 1; else pp += ppOfUsage(r.model, r);
    const w = r.rateLimit?.unifiedWindows?.five_hour;
    if (typeof w?.utilization === 'number') utils.push({ u: w.utilization, resetsAt: w.resetsAt });
  }
  const mult = PLANS[planAt(fromIso)].mult;
  const a = utils[0], b = utils[utils.length - 1];
  const du = a && b && a.resetsAt === b.resetsAt && b.u >= a.u ? (b.u - a.u) * 100 : null;
  return { tok, total: tok.in + tok.out + tok.cr + tok.cc, ppPro: pp, calls, gemini, errors, duPlan: du, duPro: du == null ? null : du * mult, mult };
}

async function waitDone(roomId, sinceId, { kind, maxMin }) {
  const t0 = Date.now();
  let idle = 0;
  while (Date.now() - t0 < maxMin * 60000) {
    await sleep(10000);
    const boot = await api('/api/bootstrap');
    const busy = (boot.jobs || []).some((j) => j.roomId === roomId);
    const { messages = [] } = await api(`/api/rooms/${roomId}/messages?limit=300`);
    const after = messages.filter((m) => m.id > sinceId && m.authorKind === 'agent');
    const done = kind === 'review'
      ? after.some((m) => (m.files || []).some((f) => /분야별_검토/.test(f.path)))
      : after.some((m) => /A\s*10\s*[:：]/.test(m.text || ''));
    idle = busy ? 0 : idle + 1;
    if ((done && !busy) || (after.length && idle >= 6)) return { messages: after, timedOut: false };
    if (!after.length && idle >= 30) return { messages: after, timedOut: true }; // 5분 동안 아무 반응 없음
  }
  const { messages = [] } = await api(`/api/rooms/${roomId}/messages?limit=300`);
  return { messages: messages.filter((m) => m.id > sinceId && m.authorKind === 'agent'), timedOut: true };
}

async function runOne({ id, label, prefs, file, text, kind }) {
  log(`▶ ${id} ${label}`);
  await api('/api/prefs', { method: 'POST', body: prefs });
  const room = (await api('/api/rooms', { method: 'POST', body: { name: `실험 ${id} ${label}`.slice(0, 40), memberIds: ['leader'] } })).room;
  const buf = fs.readFileSync(file);
  const up = await api(`/api/rooms/${room.id}/upload`, { method: 'POST', body: buf, headers: { 'x-filename': encodeURIComponent(path.basename(file)) } });
  const start = new Date().toISOString();
  const t0 = Date.now();
  const sent = await api(`/api/rooms/${room.id}/messages`, { method: 'POST', body: { text, attachments: [{ path: up.path, name: up.name, size: up.size }] } });
  // 5시간 사용량 확인 질문이 오면 진행
  await sleep(4000);
  const first = await api(`/api/rooms/${room.id}/messages?limit=20`);
  if ((first.messages || []).some((m) => m.meta?.budgetAsk)) await api(`/api/rooms/${room.id}/messages`, { method: 'POST', body: { text: '진행' } });
  const { messages, timedOut } = await waitDone(room.id, sent.message?.id || 0, { kind, maxMin: kind === 'review' ? 30 : 12 });
  const end = new Date().toISOString();
  await sleep(3000);
  const u = usageBetween(start, new Date().toISOString());
  let quality = null, detail = null;
  if (kind === 'review') {
    const f = messages.flatMap((m) => m.files || []).find((x) => /분야별_검토/.test(x.path));
    if (f) {
      const doc = await (await fetch(`${BASE}/files/${encodeURIComponent(room.id)}/${f.path.split('/').map(encodeURIComponent).join('/')}`)).text();
      const s = scoreReview(doc);
      quality = s.score;
      detail = `찾은 문제 ${s.hitRate}, 틀린 단정 ${s.wrongAsserted}건, 보너스(헤더 판정 ${s.bonus[0].ok ? 'O' : 'X'}, 음악 품질 ${s.bonus[1].ok ? 'O' : 'X'}), 구조 ${s.parts.structure}/10`;
    }
  } else {
    const s = scoreQA(messages.map((m) => m.text || '').join('\n'));
    quality = s.score;
    detail = `정답 ${s.correct}${s.items.filter((i) => !i.ok).length ? ` (틀림: Q${s.items.filter((i) => !i.ok).map((i) => i.q).join(', Q')})` : ''}`;
  }
  const r = { id, label, kind, prefs, room: room.id, start, end, sec: Math.round((Date.now() - t0) / 1000), timedOut, quality, detail, ...u };
  fs.appendFileSync(path.join(PATHS.data, 'experiments.jsonl'), JSON.stringify(r) + '\n');
  log(`  ✔ ${id}: 품질 ${quality ?? '—'} · 토큰 ${(u.total / 1e6).toFixed(2)}M · 추정 ${u.ppPro.toFixed(1)}%p(Pro) · 실제 ${u.duPro == null ? '—' : `${u.duPro.toFixed(0)}%p(Pro)`} · ${r.sec}초${timedOut ? ' · 시간 초과' : ''}`);
  return r;
}

const M = (n) => `${(n / 1e6).toFixed(2)}M`;
function table(results) {
  const now = planAt();
  const mult = PLANS[now].mult;
  const L = ['# TEAMAG 연동 효과 비교 실험', '', `실행: ${new Date().toLocaleString('ko-KR')} · 지금 플랜 ${PLANS[now].label} (Pro 기준 %p ÷ ${mult} = ${PLANS[now].label} 기준 %)`, ''];
  L.push(`| 실험 | 조건 | 품질 | 품질 내용 | 토큰 | 새 입력·캐시 쓰기 | 출력 | 다시 읽기 | 호출 | 추정 Pro %p | 실제 Pro %p | 실제 ${PLANS[now].label} % | 시간 |`);
  L.push('|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of results) L.push(`| ${r.id} | ${r.label} | ${r.quality ?? '—'} | ${r.detail || '—'}${r.timedOut ? ' (시간 초과)' : ''} | ${M(r.total)} | ${M(r.tok.in + r.tok.cc)} | ${M(r.tok.out)} | ${M(r.tok.cr)} | ${r.calls}${r.gemini ? ` (Gemini ${r.gemini})` : ''} | ${r.ppPro.toFixed(1)} | ${r.duPro == null ? '—' : r.duPro.toFixed(0)} | ${r.duPro == null ? '—' : (r.duPro / mult).toFixed(1)} | ${Math.floor(r.sec / 60)}분 ${r.sec % 60}초 |`);
  const pair = (a, b, name) => {
    const x = results.find((r) => r.id === a), y = results.find((r) => r.id === b);
    if (!x || !y) return;
    const pct = (p, q) => (p ? `${(((q - p) / p) * 100).toFixed(0)}%` : '—');
    L.push(`- **${name}**: 품질 ${x.quality ?? '—'} → ${y.quality ?? '—'}, 토큰 ${M(x.total)} → ${M(y.total)} (${pct(x.total, y.total)}), 추정 사용량 ${x.ppPro.toFixed(1)} → ${y.ppPro.toFixed(1)}%p (${pct(x.ppPro, y.ppPro)}), 시간 ${x.sec}초 → ${y.sec}초 (${pct(x.sec, y.sec)})`);
  };
  L.push('', '## 켬/끔 비교');
  pair('R0', 'R1', '코드 지도 (zip 검토)');
  pair('D0', 'D1', '문서 변환 MarkItDown (Claude)');
  pair('F0', 'F1', '문서 변환 MarkItDown (무료 체험판 Gemini)');
  L.push('', '참고: 같은 질문 기준 지난 기록 — 12-07 구조 개편 전 48~52%p(Pro, 처리 5.95~13.58M), 12-09 오전 구조 개편 후 14~19%p(Pro, 0.67M)·품질 62점(같은 채점기).');
  L.push('주의: 실험 중 다른 Claude 사용이 있으면 실제 사용량에 섞입니다. 품질 점수는 자동 채점(정답지 대조)이며 사람 평가를 대신하지 않습니다.');
  return L.join('\n') + '\n';
}

async function main() {
  try { await api('/api/status'); } catch { console.log('Team AG가 켜져 있지 않습니다. 바탕화면 Team AG 아이콘으로 먼저 켜 주세요.'); process.exit(1); }
  const st = await api('/api/status');
  const orig = { codeMap: st.prefs?.codeMap !== false, markitdown: st.prefs?.markitdown !== false, aiProvider: st.prefs?.aiProvider || 'claude', testMode: Boolean(st.prefs?.testMode) };
  const results = [];
  const q = QA.question;
  try {
    await api('/api/prefs', { method: 'POST', body: { testMode: false, aiProvider: 'claude' } });
    if (ONLY.includes('review')) {
      if (!ZIP || !fs.existsSync(ZIP)) console.log('zip 경로가 없어 검토 실험(R0·R1)은 건너뜁니다.');
      else {
        results.push(await runOne({ id: 'R0', label: '코드 지도 끔', prefs: { codeMap: false }, file: ZIP, text: REVIEW_TEXT, kind: 'review' }));
        results.push(await runOne({ id: 'R1', label: '코드 지도 켬', prefs: { codeMap: true }, file: ZIP, text: REVIEW_TEXT, kind: 'review' }));
      }
    }
    if (ONLY.includes('doc')) {
      results.push(await runOne({ id: 'D0', label: '문서 변환 끔 (PDF 직접)', prefs: { markitdown: false }, file: DOC, text: q, kind: 'qa' }));
      results.push(await runOne({ id: 'D1', label: '문서 변환 켬 (MarkItDown)', prefs: { markitdown: true }, file: DOC, text: q, kind: 'qa' }));
    }
    if (ONLY.includes('free')) {
      if (!st.ai?.gemini?.connected) console.log('Gemini 키가 없어 무료 체험판 실험(F0·F1)은 건너뜁니다.');
      else {
        results.push(await runOne({ id: 'F0', label: '무료판·문서 변환 끔', prefs: { aiProvider: 'gemini', markitdown: false }, file: DOC, text: q, kind: 'qa' }));
        results.push(await runOne({ id: 'F1', label: '무료판·문서 변환 켬', prefs: { aiProvider: 'gemini', markitdown: true }, file: DOC, text: q, kind: 'qa' }));
      }
    }
  } finally {
    await api('/api/prefs', { method: 'POST', body: orig }).catch(() => {});
  }
  const out = path.join(PATHS.data, '실험결과.md');
  fs.writeFileSync(out, table(results), 'utf8');
  log(`결과를 저장했습니다: ${out}`);
}
main().catch((e) => { console.error('실험 중 오류:', e.message); process.exit(1); });
