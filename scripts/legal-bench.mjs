// 법률 비교 테스트: 같은 질문을 (A) 웹 검색만 / (B) 웹 + 법제처 법령·판례 데이터 로 법률 검토자에게 묻고 자동 채점한다.
// 결과: workspace/_비교테스트/법률_비교_<시각>.html (그래프 + 표 + 답변 원문)
// 사용량: 질문 3개 × 2방식 = Sonnet 호출 6번 (도구 사용 포함)
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureFolders } from '../server/paths.mjs';
import { ask, dataMcp, getDataKeys, getMcpStatus } from '../server/claude.mjs';
import { loadPersonas, buildSystemPrompt } from '../server/personas.mjs';

ensureFolders();
const QUESTIONS = [
  '온라인 쇼핑몰 상세페이지에 "업계 최저가", "7일 무료 체험 후 자동결제" 문구를 쓰려고 합니다. 법적 위험과 근거 조문을 검토해 주세요.',
  '회원가입 화면에서 마케팅 정보 수신 동의를 필수 항목으로 받아도 되나요? 근거 조문과 관련 판례나 해석례를 함께 알려주세요.',
  '프리랜서와 업무위탁 계약을 맺을 때 근로자로 인정될 위험과 법원의 판단 기준을 판례 중심으로 설명해 주세요.',
];

if (!getDataKeys().law) {
  console.log('[중단] 법제처 키가 없습니다. 11_데이터_연결.bat에서 먼저 넣어 주세요.');
  process.exit(1);
}
const legal = loadPersonas().find((m) => m.id === 'legal') || loadPersonas().find((m) => m.base === 'legal');
if (!legal) {
  console.log('[중단] 법률 검토자 팀원을 찾지 못했습니다.');
  process.exit(1);
}

const NOTE_A = '[이번 조건] 웹 검색과 웹 페이지 읽기만 쓸 수 있다. 조문·판례는 가능한 한 원문을 확인해 인용한다.';
const NOTE_B =
  '[이번 조건] 법령·판례 도구(mcp__law__)를 쓸 수 있다. 법령·판례·해석례는 반드시 이 도구로 원문을 찾아 인용한다: 법령명 제○조(시행일), 판례는 법원·선고일·사건번호. 인용 검증 도구가 있으면 최종 답 전에 검증한다. 찾지 못한 것은 "확인 필요"로 표시한다.';

// ---- 인용 추출과 검증 ----
const norm = (s) => String(s || '').replace(/[\s「」『』"'·ㆍ]/g, '');
function extract(text) {
  const t = String(text || '');
  const laws = [];
  const reLaw = /([가-힣][가-힣A-Za-z0-9·ㆍ\s]{1,30}?(?:법|법률|시행령|시행규칙|규정))\s*제\s*(\d+)\s*조(?:\s*의\s*(\d+))?/g;
  let m;
  while ((m = reLaw.exec(t))) {
    const name = m[1].replace(/^(및|또는|그리고|이|그|위|같은|동)\s+/, '').trim();
    const key = `${norm(name)}#${m[2]}${m[3] ? `-${m[3]}` : ''}`;
    if (!laws.some((x) => x.key === key)) laws.push({ key, name, art: `제${m[2]}조${m[3] ? `의${m[3]}` : ''}` });
  }
  const cases = [...new Set((t.match(/\b(?:19|20)?\d{2}[가-힣]{1,3}\d{2,7}\b/g) || []).filter((c) => /[다두도누므마바헌허구카]/.test(c)))];
  const effective = (t.match(/시행\s*\d{4}|\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?\s*시행/g) || []).length;
  return { laws, cases, effective };
}
function verify(found, sources) {
  const src = norm(sources.join('\n'));
  const lawOk = found.laws.filter((l) => src.includes(norm(l.name)) && src.includes(norm(l.art)));
  const caseOk = found.cases.filter((c) => src.includes(c));
  return { lawOk, caseOk };
}

async function run(q, mode) {
  const sources = [];
  const toolCount = { law: 0, web: 0 };
  const started = Date.now();
  const system = buildSystemPrompt(legal, { stageNote: mode === 'B' ? NOTE_B : NOTE_A });
  const reply = await ask({
    systemPrompt: system,
    message: q,
    model: 'sonnet',
    effort: 'medium',
    tools: ['WebSearch', 'WebFetch'],
    maxTurns: 25,
    mcpServers: mode === 'B' ? dataMcp(['law']) : undefined,
    canUseTool: async (name, input) =>
      name.startsWith('mcp__law__') || name === 'WebSearch' || name === 'WebFetch'
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: '이번 테스트에서는 쓰지 않는 도구입니다.' },
    onActivity: (_label, info) => {
      const name = info?.name || '';
      if (name.startsWith('mcp__law__')) toolCount.law += 1;
      else if (name === 'WebSearch' || name === 'WebFetch') toolCount.web += 1;
    },
    onToolResult: (t) => sources.push(t),
    memberId: 'legal-bench',
    memberName: `법률 비교 ${mode}`,
    timeoutMs: 10 * 60 * 1000,
  });
  const found = extract(reply.text);
  const ok = verify(found, sources);
  const total = found.laws.length + found.cases.length;
  const verified = ok.lawOk.length + ok.caseOk.length;
  return {
    mode,
    text: reply.text,
    laws: found.laws.length,
    cases: found.cases.length,
    effective: found.effective,
    verified,
    unverified: total - verified,
    ratio: total ? Math.round((verified / total) * 100) : 0,
    toolLaw: toolCount.law,
    toolWeb: toolCount.web,
    sec: Math.round((Date.now() - started) / 1000),
    tokens: (reply.usage.inputTokens || 0) + (reply.usage.outputTokens || 0) + (reply.usage.cacheCreationTokens || 0),
    incomplete: reply.incomplete,
  };
}

const results = [];
for (const [i, q] of QUESTIONS.entries()) {
  for (const mode of ['A', 'B']) {
    process.stdout.write(`질문 ${i + 1}/${QUESTIONS.length} · ${mode === 'A' ? '웹만' : '웹+법령 데이터'} ... `);
    try {
      const r = await run(q, mode);
      results.push({ q: i, ...r });
      console.log(`인용 ${r.laws + r.cases}개 (원문 확인 ${r.verified}), ${r.sec}초`);
    } catch (err) {
      results.push({ q: i, mode, error: err.message });
      console.log(`실패: ${err.message}`);
    }
  }
}

// ---- 집계와 그래프 ----
const sum = (mode, k) => results.filter((r) => r.mode === mode && !r.error).reduce((a, r) => a + (r[k] || 0), 0);
const avg = (mode, k) => {
  const xs = results.filter((r) => r.mode === mode && !r.error);
  return xs.length ? Math.round(xs.reduce((a, r) => a + (r[k] || 0), 0) / xs.length) : 0;
};
const M = [
  ['조문 인용', 'laws', 'sum'],
  ['판례 사건번호', 'cases', 'sum'],
  ['원문으로 확인된 인용', 'verified', 'sum'],
  ['원문 확인 안 된 인용', 'unverified', 'sum'],
  ['시행일 표기', 'effective', 'sum'],
  ['원문 확인 비율(%)', 'ratio', 'avg'],
];
const rows = M.map(([label, k, f]) => ({ label, a: f === 'sum' ? sum('A', k) : avg('A', k), b: f === 'sum' ? sum('B', k) : avg('B', k) }));
const cost = [
  ['평균 걸린 시간(초)', avg('A', 'sec'), avg('B', 'sec')],
  ['평균 토큰(천)', Math.round(avg('A', 'tokens') / 1000), Math.round(avg('B', 'tokens') / 1000)],
  ['법령 도구 호출', sum('A', 'toolLaw'), sum('B', 'toolLaw')],
  ['웹 검색·읽기', sum('A', 'toolWeb'), sum('B', 'toolWeb')],
];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function bars(list) {
  const max = Math.max(1, ...list.flatMap((r) => [r.a, r.b]));
  const rowH = 54;
  const W = 760;
  const L = 190;
  const bw = W - L - 60;
  const g = list
    .map((r, i) => {
      const y = 20 + i * rowH;
      const wa = Math.round((r.a / max) * bw);
      const wb = Math.round((r.b / max) * bw);
      return `<text x="${L - 12}" y="${y + 20}" text-anchor="end" class="lb">${esc(r.label)}</text>
<rect x="${L}" y="${y + 4}" width="${Math.max(2, wa)}" height="16" rx="3" class="a"/><text x="${L + wa + 6}" y="${y + 17}" class="v">${r.a}</text>
<rect x="${L}" y="${y + 24}" width="${Math.max(2, wb)}" height="16" rx="3" class="b"/><text x="${L + wb + 6}" y="${y + 37}" class="v">${r.b}</text>`;
    })
    .join('');
  return `<svg viewBox="0 0 ${W} ${20 + list.length * rowH}" role="img">${g}</svg>`;
}
const warn = !sum('B', 'toolLaw') ? '<p style="background:#FFF4E5;padding:10px 14px;border-radius:8px">B 방식에서 법령 도구가 한 번도 호출되지 않았습니다. 법제처 키 인증 상태를 먼저 확인하세요. 이 결과는 비교로서 의미가 약합니다.</p>' : '';
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const outDir = path.join(PATHS.workspace, '_비교테스트');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `법률_비교_${stamp}.html`);
const answers = results
  .map(
    (r) => `<details><summary>질문 ${r.q + 1} · ${r.mode === 'A' ? '웹만' : '웹+법령 데이터'} ${r.error ? '(실패)' : `— 인용 ${r.laws + r.cases}개, 원문 확인 ${r.verified}개`}</summary>
<pre>${esc(r.error || r.text)}</pre></details>`,
  )
  .join('');
fs.writeFileSync(
  outFile,
  `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<title>법률 검토자 비교 테스트</title><style>
body{font-family:"Pretendard Variable",sans-serif;max-width:860px;margin:40px auto;padding:0 20px;color:#1d1d1f}
h1{font-size:24px}h2{font-size:17px;margin-top:36px}.muted{color:#6b6b70;font-size:14px}
.legend span{display:inline-flex;align-items:center;gap:6px;margin-right:18px;font-size:14px}.legend i{width:14px;height:14px;border-radius:3px;display:inline-block}
svg{width:100%;height:auto}.lb{font-size:13px;fill:#3a3a3e}.v{font-size:12px;fill:#3a3a3e}.a{fill:#B8BCC6}.b{fill:#2F6BFF}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid #e6e6ea;padding:8px;text-align:left}
details{border:1px solid #e6e6ea;border-radius:10px;padding:10px 14px;margin:8px 0}pre{white-space:pre-wrap;font:13px/1.6 inherit;font-family:inherit}
</style></head><body>
<h1>법률 검토자 비교 테스트</h1>
<p class="muted">같은 질문 ${QUESTIONS.length}개를 두 방식으로 물었습니다. 모델 Sonnet·노력 보통으로 같음. "원문으로 확인된 인용"은 답에 쓴 조문(법령명+조번호)이나 판례 사건번호가 그 답을 만드는 동안 실제로 조회한 원문(법령 도구 결과나 웹 페이지)에 들어 있었는지로 자동 판정했습니다. 원문 확인이 안 된 인용이 반드시 틀린 것은 아니지만, 기억에 의존했을 가능성이 큽니다.</p>
<div class="legend"><span><i style="background:#B8BCC6"></i>A. 웹 검색만 (이전 방식)</span><span><i style="background:#2F6BFF"></i>B. 웹 + 법제처 법령·판례 데이터</span></div>
${warn}<h2>근거의 질</h2>${bars(rows)}
<h2>비용과 과정</h2>${bars(cost.map(([label, a, b]) => ({ label, a, b })))}
<h2>질문별</h2><table><tr><th>질문</th><th>방식</th><th>인용</th><th>원문 확인</th><th>판례</th><th>시행일</th><th>법령 도구</th><th>웹</th><th>초</th></tr>
${results.map((r) => `<tr><td>${r.q + 1}</td><td>${r.mode}</td><td>${r.error ? '실패' : r.laws + r.cases}</td><td>${r.verified ?? ''}</td><td>${r.cases ?? ''}</td><td>${r.effective ?? ''}</td><td>${r.toolLaw ?? ''}</td><td>${r.toolWeb ?? ''}</td><td>${r.sec ?? ''}</td></tr>`).join('')}</table>
<h2>질문</h2><ol>${QUESTIONS.map((q) => `<li>${esc(q)}</li>`).join('')}</ol>
<h2>답변 원문</h2>${answers}
</body></html>`,
  'utf8',
);
const lawStatus = getMcpStatus().law?.status;
if (lawStatus && lawStatus !== 'connected') console.log(`\n[주의] 법제처 도구 연결 상태: ${lawStatus} — B 결과가 웹만 쓴 것과 비슷하면 이 때문입니다. 11_데이터_연결.bat 의 테스트를 먼저 확인하세요.`);
if (!sum('B', 'toolLaw')) console.log('[주의] B 방식에서 법령 도구가 한 번도 호출되지 않았습니다. 키 인증(IP 등록 등)을 확인하세요.');
console.log(`\n결과: ${outFile}`);
console.log('이 파일을 브라우저로 열면 그래프와 답변 원문을 볼 수 있습니다.');
