// 분야별 비교 테스트: 같은 과제를 (A) 이전 방식 / (B) 지금 방식으로 맡기고, 블라인드 심사 + 자동 지표로 비교한다.
//   A: 페르소나만 (원칙 문서·검사 없음)
//   B: 페르소나 + 분야 원칙 문서 + 품질 검사(Haiku) + 숫자 검증 + 가상 고객 패널 + 필요하면 1회 보완
// 결과: workspace/_비교테스트/분야별_비교_<시각>.html
// 사용: node scripts/craft-bench.mjs          (리서치·기획·마케팅)
//       node scripts/craft-bench.mjs --all    (다섯 분야 전부)
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureFolders } from '../server/paths.mjs';
import { ask, dataMcp, getDataKeys } from '../server/claude.mjs';
import { loadPersonas, buildSystemPrompt } from '../server/personas.mjs';
import { fieldOf, axesOf, checklistOf, qualityCheck, customerPanel, panelLine, panelFeedback, stripSystemLines, needsRevision, tidyRevision } from '../server/craft.mjs';
import { verifyNumbers, numberLine, needsNumberFix } from '../server/numbers.mjs';

ensureFolders();
const ALL = process.argv.includes('--all');
const TASKS = [
  { member: 'market', task: '국내 반려동물 헬스케어 앱 시장에 지금 진입할 만한지 조사해 주세요. 시장 규모와 성장성, 주요 경쟁 서비스, 진입 시 기회와 위험을 포함해 주세요.' },
  { member: 'strategist', task: '1인이 운영하는 온라인 영어회화 코칭 서비스의 3개월 성장 기획안을 만들어 주세요. 현재 월 회원 40명, 월 매출 약 600만 원입니다.' },
  { member: 'marketing', task: '30대 직장인을 위한 "하루 10분 홈트레이닝" 앱 출시 캠페인을 기획해 주세요. 첫 달 광고 예산은 300만 원입니다.' },
  { member: 'content', task: '"하루 10분 홈트레이닝" 앱을 알리는 인스타그램 카드뉴스(6장 안팎) 원고를 써 주세요. 타깃은 운동할 시간이 없는 30대 직장인입니다.', all: true },
  { member: 'bm', task: '월 구독형 반찬 정기배송 서비스의 가격과 수익모델을 설계해 주세요. 원가는 1회 배송(반찬 4종) 기준 약 9,000원입니다.', all: true },
].filter((t) => ALL || !t.all);

const people = loadPersonas();
const MODEL = 'sonnet';
const keys = getDataKeys();
const libDir = path.join(PATHS.root, 'library');
const usage = { A: { in: 0, out: 0, calls: 0 }, B: { in: 0, out: 0, calls: 0 }, judge: { in: 0, out: 0, calls: 0 } };
const addUse = (k, r) => {
  if (!r?.usage) return;
  usage[k].in += r.usage.inputTokens || 0;
  usage[k].out += r.usage.outputTokens || 0;
  usage[k].calls += 1;
};

function toolsFor(member) {
  const caps = member.capabilities || [];
  const data = ['kosis', 'dart'].filter((c) => caps.includes(c) && keys[c]);
  return { tools: ['WebSearch', 'WebFetch', 'Read'], mcpServers: data.length ? dataMcp(data) : undefined };
}
const canUseTool = async (name, input) => {
  if (name === 'WebSearch' || name === 'WebFetch' || /^mcp__(kosis|dart)__/.test(name)) return { behavior: 'allow', updatedInput: input };
  if (name === 'Read' && input?.file_path && path.resolve(input.file_path).startsWith(libDir)) return { behavior: 'allow', updatedInput: input };
  return { behavior: 'deny', message: '이번 테스트에서는 쓰지 않는 도구입니다.' };
};
const SOURCE_TOOLS = /^(WebSearch|WebFetch|mcp__(kosis|dart)__)/;
const NOTE = '[이번 작업] 결과물은 파일로 만들지 말고 답변 본문에 완성된 형태로 쓴다.';

async function runOnce(mode, member, task) {
  const sources = [];
  const { tools, mcpServers } = toolsFor(member);
  const base = {
    model: MODEL, effort: 'medium', tools, maxTurns: 25, canUseTool, mcpServers,
    onToolResult: (t, name) => { if (SOURCE_TOOLS.test(name || '')) sources.push(String(t)); },
    memberId: `bench-${member.id}`, memberName: `비교 ${mode} ${member.name}`, timeoutMs: 12 * 60 * 1000,
  };
  const systemPrompt = buildSystemPrompt(member, { stageNote: NOTE, noCraft: mode === 'A' });
  const t0 = Date.now();
  let r = await ask({ ...base, systemPrompt, message: task });
  addUse(mode, r);
  let text = stripSystemLines(r.text || '');
  const field = fieldOf(member);
  let qc = null; let nums = null; let panel = null; let revised = false;
  if (mode === 'B') {
    const check = async () => {
      nums = field.numbers ? verifyNumbers(text, sources) : null;
      panel = field.panel ? await customerPanel({ member, brief: task, content: text }) : null;
      qc = await qualityCheck({ member, brief: task, content: text, numbers: [numberLine(nums), panelLine(panel)].filter(Boolean).join(' / ') });
    };
    await check();
    if (needsRevision(qc, needsNumberFix(nums))) {
      const lines = ['[품질 검사 결과 — 한 번만 보완한다]'];
      if (!qc.pass) lines.push('검토자가 지적한 빠진 점:', ...qc.issues.map((x) => `- ${x}`));
      if (needsNumberFix(nums)) lines.push('', '조회한 자료에서 찾을 수 없는 숫자:', ...nums.unverified.slice(0, 8).map((n) => `- ${n.raw} — "${n.line}"`), '출처에 적힌 그대로 고치고 출처를 붙이거나, 계산·추정이면 같은 줄에 "추정/계산"과 식을 붙이거나, 확인할 수 없으면 뺀다.');
      lines.push(...panelFeedback(panel));
      lines.push('', '고친 뒤의 최종 결과물 전체를 다시 쓴다. 보완 내역은 본문(특히 맨 앞)에 넣지 않고 제목에 "보완본·수정본"을 붙이지 않는다. 맨 끝에만 "보완한 점:" 1~3줄을 쓴다.');
      const r2 = await ask({ ...base, systemPrompt, message: lines.join('\n'), resume: r.sessionId, maxTurns: 12 });
      addUse('B', r2);
      if (String(r2.text || '').trim().length > 200) text = tidyRevision(stripSystemLines(r2.text));
      revised = true;
      await check();
    }
  } else if (field.panel) {
    panel = await customerPanel({ member, brief: task, content: text }); // 비교용 (A도 같은 패널에 보여 준다)
  }
  if (mode === 'A' && field.numbers) nums = verifyNumbers(text, sources);
  return { text, sec: Math.round((Date.now() - t0) / 1000), qc, nums, panel, revised, sources: sources.length };
}

// 자동 지표
function metrics(text, nums, panel) {
  // 첫 부분(제목 다음 8줄 안)에 결론·추천·요약이 나오는가
  const head = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 9).join('\n');
  return {
    conclusion: /(^|\n)[#>*\s-]*(\*\*)?\s*(결론|추천|요약|한\s*줄\s*(요약|결론|전략)|한\s*장\s*요약)/.test(head),
    sources: (String(text).match(/https?:\/\//g) || []).length + (String(text).match(/출처/g) || []).length,
    derived: (String(text).match(/추정|계산/g) || []).length,
    numbers: nums ? { verified: nums.verified.length, derived: nums.derived.length, unverified: nums.unverified.length } : null,
    panelAvg: panel?.avg ?? null,
    panelOverall: panel?.overall ?? null,
    panelMsgs: panel?.perMsg?.length ?? 0,
    chars: String(text).length,
  };
}

async function judge(member, task, a, b) {
  const field = fieldOf(member);
  const axes = axesOf(field).map((x) => (x.match(/\[([^\]]+)\]/) || [])[1] || x.split(' ')[0]);
  const checklist = checklistOf(field);
  const flip = Math.random() < 0.5; // 순서를 섞어 어느 쪽이 새 방식인지 모르게 한다
  const [one, two] = flip ? [b, a] : [a, b];
  const prompt = [
    `[${field.label} 결과물 블라인드 심사]`,
    '같은 과제에 대한 결과물 두 개다. 어느 쪽이 어떤 방식으로 만들어졌는지 모른다고 생각하고, 내용만으로 엄격하게 채점한다. 길이가 길다고 점수를 주지 않는다.',
    '', `[과제] ${task}`, '',
    '[채점 관점]', ...axes.map((x) => `- ${x} (0~10)`),
    '[점검표]', ...checklist.map((c, i) => `${i + 1}. ${c}`), '',
    '[결과물 1]', String(one).slice(0, 16000), '',
    '[결과물 2]', String(two).slice(0, 16000), '',
    '답 형식 (다른 말 없이):',
    ...[1, 2].flatMap((k) => [...axes.map((x) => `결과물${k} ${x}: n`), `결과물${k} 점검표: n/${checklist.length}`]),
    '더 나은 결과물: 1 | 2', '이유: 한 줄',
  ].join('\n');
  const r = await ask({ systemPrompt: '너는 업계 15년 차 심사위원이다. 숫자만 정확히 답한다.', message: prompt, model: 'sonnet', effort: 'low', tools: [], maxTurns: 1, memberId: 'bench-judge', memberName: '블라인드 심사' });
  addUse('judge', r);
  const t = String(r.text || '');
  const score = (k) => {
    const ax = axes.map((x) => Number((t.match(new RegExp(`결과물\\s*${k}[^\\n]{0,6}?${x.replace(/[[\]]/g, '').replace(/\s+/g, '\\s*')}[\\]*\\s]*[:：]\\s*(\\d+(?:\\.\\d)?)`)) || [])[1] || NaN));
    const ck = (t.match(new RegExp(`결과물\\s*${k}[^\\n]{0,6}?점검표[\\]*\\s]*[:：]\\s*(\\d+)\\s*/\\s*(\\d+)`)) || []);
    return { axes: ax, check: ck[1] ? `${ck[1]}/${ck[2]}` : '', checkRatio: ck[1] ? Number(ck[1]) / Number(ck[2]) : NaN };
  };
  const s1 = score(1); const s2 = score(2);
  const win = Number((t.match(/더\s*나은\s*결과물\s*[:：]\s*(\d)/) || [])[1] || 0);
  const reason = ((t.match(/이유\s*[:：]\s*(.+)/) || [])[1] || '').trim();
  const [sa, sb] = flip ? [s2, s1] : [s1, s2];
  const winner = win === 0 ? '?' : (win === 1) !== flip ? 'A' : 'B';
  return { axes, A: sa, B: sb, winner, reason };
}

// ---------- 실행 ----------
const results = [];
for (const t of TASKS) {
  const member = people.find((m) => m.id === t.member);
  if (!member) { console.log(`[건너뜀] ${t.member} 팀원이 없습니다.`); continue; }
  const field = fieldOf(member);
  console.log(`\n■ ${field.label} — ${member.nick || member.name}`);
  try {
    process.stdout.write('  A (이전 방식) ... ');
    const a = await runOnce('A', member, t.task);
    console.log(`${a.sec}초`);
    process.stdout.write('  B (지금 방식) ... ');
    const b = await runOnce('B', member, t.task);
    console.log(`${b.sec}초${b.revised ? ' · 검사 후 1회 보완' : ''}`);
    process.stdout.write('  블라인드 심사 ... ');
    const j = await judge(member, t.task, a.text, b.text);
    console.log(`우세: ${j.winner}`);
    results.push({ field, member, task: t.task, a, b, j, ma: metrics(a.text, a.nums, a.panel), mb: metrics(b.text, b.nums, b.panel) });
  } catch (err) {
    console.log(`실패: ${err.message}`);
    results.push({ field, member, task: t.task, error: err.message });
  }
}

// ---------- 보고서 ----------
const ok = results.filter((r) => !r.error);
const avg = (xs) => { const v = xs.filter(Number.isFinite); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : 0; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function bars(rows, max) {
  const W = 760, L = 230, bw = W - L - 70, rowH = 56;
  const g = rows.map((r, i) => {
    const y = 16 + i * rowH; const wa = Math.round((r.a / max) * bw); const wb = Math.round((r.b / max) * bw);
    return `<text x="${L - 12}" y="${y + 22}" text-anchor="end" class="lb">${esc(r.label)}</text>
<rect x="${L}" y="${y + 4}" width="${Math.max(2, wa)}" height="18" rx="3" class="a"/><text x="${L + wa + 6}" y="${y + 18}" class="v">${r.a}</text>
<rect x="${L}" y="${y + 26}" width="${Math.max(2, wb)}" height="18" rx="3" class="b"/><text x="${L + wb + 6}" y="${y + 40}" class="v vb">${r.b}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${24 + rows.length * rowH}">${g}</svg>`;
}
const scoreRows = ok.map((r) => ({ label: `${r.field.label} (평균 점수/10)`, a: avg(r.j.A.axes), b: avg(r.j.B.axes) }));
const axisRows = ok.flatMap((r) => r.j.axes.map((ax, i) => ({ label: `${r.field.label} · ${ax}`, a: r.j.A.axes[i] || 0, b: r.j.B.axes[i] || 0 })));
const checkRows = ok.map((r) => ({ label: `${r.field.label} 점검표 충족(%)`, a: Math.round((r.j.A.checkRatio || 0) * 100), b: Math.round((r.j.B.checkRatio || 0) * 100) }));
const winsB = ok.filter((r) => r.j.winner === 'B').length;
const tok = (k) => Math.round((usage[k].in + usage[k].out) / 1000);
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const outDir = path.join(PATHS.workspace, '_비교테스트');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `분야별_비교_${stamp}.html`);
const metricRow = (r) => {
  const n = (x) => (x ? `확인 ${x.verified} · 추정 ${x.derived} · 미확인 ${x.unverified}` : '—');
  const pn = (m) => (m.panelAvg == null ? '—' : `${m.panelAvg}${m.panelMsgs > 1 ? ` / ${m.panelOverall} (안 ${m.panelMsgs}개)` : ' (안 1개)'}`);
  return `<tr><td>${esc(r.field.label)}</td><td>A</td><td>${r.ma.conclusion ? '예' : '아니오'}</td><td>${r.ma.sources}</td><td>${r.ma.derived}</td><td>${n(r.ma.numbers)}</td><td>${pn(r.ma)}</td><td>${r.ma.chars.toLocaleString()}</td></tr>
<tr class="hb"><td></td><td>B</td><td>${r.mb.conclusion ? '예' : '아니오'}</td><td>${r.mb.sources}</td><td>${r.mb.derived}</td><td>${n(r.mb.numbers)}</td><td>${pn(r.mb)}</td><td>${r.mb.chars.toLocaleString()}</td></tr>`;
};
fs.writeFileSync(outFile, `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<title>분야별 비교 테스트</title><style>
body{font-family:"Pretendard Variable",sans-serif;max-width:900px;margin:40px auto;padding:0 20px;color:#1d1d1f}
h1{font-size:24px}h2{font-size:17px;margin-top:36px}.muted{color:#6b6b70;font-size:14px;line-height:1.6}
.legend span{display:inline-flex;align-items:center;gap:6px;margin-right:18px;font-size:14px}.legend i{width:14px;height:14px;border-radius:3px;display:inline-block}
svg{width:100%;height:auto}.lb{font-size:13px;fill:#3a3a3e}.v{font-size:12px;fill:#3a3a3e}.vb{fill:#5B3FD0;font-weight:700}.a{fill:#B8BCC6}.b{fill:#7456E8}
.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:18px 0}.kpi{background:#15172B;color:#fff;border-radius:12px;padding:14px 16px}.kpi b{display:block;font-size:26px;color:#E8A317}.kpi span{font-size:13px;color:#C9CBDA}
table{border-collapse:collapse;width:100%;font-size:13.5px}td,th{border-bottom:1px solid #e6e6ea;padding:7px;text-align:left}tr.hb td{background:#F5F2FF}
details{border:1px solid #e6e6ea;border-radius:10px;padding:10px 14px;margin:8px 0}pre{white-space:pre-wrap;font:13px/1.65 inherit;font-family:inherit}
.why{font-size:13px;color:#4a4d5e;margin:4px 0 0}
</style></head><body>
<h1>분야별 비교 테스트 — 이전 방식 vs 지금 방식</h1>
<p class="muted">같은 과제를 같은 팀원·같은 모델(Sonnet)로 두 번 맡겼습니다. <b>A</b>는 페르소나만, <b>B</b>는 분야 원칙 문서 + 품질 검사 + 숫자 검증 + 가상 고객 패널 + 필요하면 1회 보완입니다. 점수는 심사위원(Sonnet)이 두 결과물의 순서를 섞어 <b>어느 쪽이 새 방식인지 모르는 상태</b>로 분야별 두 관점(각 10점)과 점검표로 매겼습니다. 과제가 적어 경향을 보는 용도입니다.</p>
<div class="kpis"><div class="kpi"><b>${winsB} / ${ok.length}</b><span>심사위원이 B를 더 낫다고 고른 과제</span></div>
<div class="kpi"><b>${avg(ok.map((r) => avg(r.j.A.axes)))} → ${avg(ok.map((r) => avg(r.j.B.axes)))}</b><span>평균 점수 (10점 만점)</span></div>
<div class="kpi"><b>${tok('A')}k → ${tok('B')}k</b><span>사용 토큰 (A 전체 → B 전체, 심사 ${tok('judge')}k 별도)</span></div></div>
<div class="legend"><span><i style="background:#B8BCC6"></i>A. 이전 방식</span><span><i style="background:#7456E8"></i>B. 지금 방식</span></div>
<h2>분야별 평균 점수</h2>${bars(scoreRows, 10)}
<h2>관점별 점수</h2>${bars(axisRows, 10)}
<h2>점검표 충족률</h2>${bars(checkRows, 100)}
<h2>자동 지표</h2><table><tr><th>분야</th><th>방식</th><th>첫 줄 결론</th><th>출처 표기</th><th>추정·계산 표시</th><th>숫자 검증</th><th>가상 고객: 최고 안 / 안 평균 (5점)</th><th>글자 수</th></tr>
${ok.map(metricRow).join('')}</table>
<h2>심사 의견</h2>${ok.map((r) => `<p class="why"><b>${esc(r.field.label)}</b> — 우세 ${r.j.winner}: ${esc(r.j.reason)}</p>`).join('')}
<h2>과제와 결과물 원문</h2>
${results.map((r) => r.error ? `<details><summary>${esc(r.field.label)} (실패)</summary><pre>${esc(r.error)}</pre></details>` : `<details><summary>${esc(r.field.label)} — 과제</summary><pre>${esc(r.task)}</pre></details>
<details><summary>${esc(r.field.label)} — A (이전 방식)</summary><pre>${esc(r.a.text)}</pre></details>
<details><summary>${esc(r.field.label)} — B (지금 방식)${r.b.revised ? ' · 검사 후 1회 보완' : ''}</summary><pre>${esc(r.b.text)}</pre></details>`).join('')}
</body></html>`, 'utf8');
console.log(`\n결과: ${outFile}`);
console.log(`심사위원이 B를 고른 과제: ${winsB}/${ok.length}`);
