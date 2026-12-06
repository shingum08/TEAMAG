// 디자인 결정적 검사: 모델에게 묻지 않고 코드로 판정한다.
// 실패하면 그 단계만 1회 다시 시키고, 그래도 실패하면 통과시키고 기록만 남긴다.

// 하드코딩 HEX 검사 전에 지울 것: 주석, 인라인 SVG(악보·차트 같은 도메인 개체), var(...), 링크·스크립트, href="#..." 앵커
function stripForHex(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<link[^>]*>/gi, ' ')
    .replace(/var\([^)]*\)/g, ' ')
    .replace(/href\s*=\s*"#[^"]*"/gi, ' ')
    .replace(/&#x?[0-9a-f]+;/gi, ' ');
}

// AI가 만든 티가 나는 기본값 신호 (library/design/AI티_피하기.md 1장). 하나는 의도일 수 있어 2개 이상일 때만 실패로 본다.
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const near = (colors, target, tol) => [...colors].some((c) => hexRgb(c).every((v, i) => Math.abs(v - hexRgb(target)[i]) <= tol));
export function aiTells(html, tokens = '') {
  const s = String(html || '');
  const all = `${s}\n${tokens || ''}`;
  const colors = new Set((all.match(/#[0-9a-fA-F]{6}\b/g) || []).map((c) => c.toLowerCase()));
  const css = (all.match(/<style[\s\S]*?<\/style>/gi) || []).join('\n') + '\n' + (tokens || '');
  const body = s.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ');
  const tells = [];
  if (near(colors, '#f4f1ea', 12) && near(colors, '#d97757', 28)) tells.push('크림 바탕 + 테라코타 강조색 (가장 흔한 AI 조합)');
  if (/text-transform\s*:\s*uppercase[^}]*letter-spacing|letter-spacing[^}]*text-transform\s*:\s*uppercase/i.test(css)) tells.push('자간 넓힌 대문자 라벨 (제목 위 EYEBROW)');
  if ((body.match(/→\s*<\/(a|button)>/gi) || []).length >= 2) tells.push('버튼·링크 끝마다 "→"');
  if ((css.match(/box-shadow\s*:[^;}]*rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0?\.(0[5-9]|1[0-2]?)\s*\)/gi) || []).length >= 3) tells.push('모든 카드에 같은 옅은 회색 그림자');
  if ((s.match(/class\s*=\s*"[^"]*\b(fade-?up|reveal|fade-in-up)\b/gi) || []).length >= 4) tells.push('섹션마다 아래에서 올라오며 나타나기');
  if ((body.match(/[^<>]{0,20}\s·\s[^<>]{1,20}\s·\s/g) || []).length >= 2) tells.push('"A · B · C" 가운뎃점 메타 줄');
  return tells;
}

export function checkCanvas(html, tokens = '') {
  const s = String(html || '');
  const all = `${s}\n${tokens || ''}`;
  const colors = new Set((all.match(/#[0-9a-fA-F]{6}\b/g) || []).map((c) => c.toLowerCase()));
  const layered = (all.match(/text-shadow\s*:[^;}]*/gi) || []).some((t) => t.split(',').length >= 3);
  const sections = s.split(/<section/i).slice(1);
  const tells = aiTells(s, tokens);
  return [
    // 경고만: 금속·홀로그램 그라디언트 색 단계는 HEX를 써도 된다 (이걸로 다시 시키지 않는다)
    { id: 'token-only', warn: true, ok: !/#[0-9a-fA-F]{3,8}\b/.test(stripForHex(s.replace(/(linear|radial|conic)-gradient\([^;]*\)/g, ' ').replace(/text-shadow\s*:[^;}]*/g, ' '))), msg: 'HTML에 하드코딩 HEX 색이 남아 있음' },
    // 사용자가 원하는 다채로움: 표현 글자 효과 + 5색 이상
    { id: 'expressive-type', ok: /background-clip\s*:\s*text/i.test(all) || layered, msg: '제목·숫자에 표현 글자 효과가 없음 (library/design/표현_레시피.md 1장의 크롬·금박·홀로그램·네온·3D 두께 중 하나를 제목에 적용할 것)' },
    { id: 'palette', ok: colors.size >= 5, msg: `색이 ${colors.size}가지뿐임 (스펙의 팔레트 5~7색을 --c1~--c7 토큰으로 넣고 실제로 쓸 것)` },
    { id: 'tokens-link', ok: /<link[^>]+href\s*=\s*["'](\.\/)?tokens\.css["']/i.test(s), msg: '<link rel="stylesheet" href="tokens.css"> 가 없음' },
    { id: 'anchor-core', ok: ['hero', 'cta'].every((x) => s.includes(`data-sec="${x}"`)), msg: '필수 앵커 data-sec="hero" 또는 data-sec="cta" 누락' },
    { id: 'section-size', ok: Math.max(0, ...sections.map((x) => x.split(/<\/section>/i)[0].split('\n').length)) <= 80, msg: '섹션 하나가 80줄을 넘음 (다른 사람이 이어 고치기 어려움)' },
    { id: 'font-link', ok: /<link[^>]+(fonts\.googleapis|fonts\.gstatic|jsdelivr|cdn)/i.test(s), msg: '웹폰트 <link> 없음 → 시스템 글꼴로 퇴보' },
    { id: 'ai-defaults', ok: tells.length < 2, msg: `AI 기본값 신호 ${tells.length}개: ${tells.join(', ')} (library/design/AI티_피하기.md 1장대로 이 브리프에 맞는 선택으로 바꿀 것. 브리프가 직접 요구한 것은 그대로 둔다)` },
    { id: 'viewport', ok: /<meta[^>]+viewport/i.test(s), msg: 'viewport 메타 태그 없음 (모바일 깨짐)' },
  ];
}
export const failedChecks = (html, tokens = '') => checkCanvas(html, tokens).filter((c) => !c.ok && !c.warn);
export const warnedChecks = (html, tokens = '') => checkCanvas(html, tokens).filter((c) => !c.ok && c.warn);

// must-fix 줄 수 ("- must-fix: 없음"은 세지 않는다)
const MUST_FIX_LINE = /^\s*[-*]\s*\**must-fix\**[^\n]*/gim;
const isNone = (line) => /must-fix\**\s*(\(1개\))?\s*[:：]?\s*(없음|none|n\/a)\b/i.test(line) || /must-fix[^\n]*[:：]\s*없음\s*$/i.test(line);
export function mustFixLines(text) {
  return (String(text || '').match(MUST_FIX_LINE) || []).filter((l) => !isNone(l));
}
export const mustFixCount = (comments) => comments.reduce((n, c) => n + mustFixLines(c.text).length, 0);

// 조언이 유효한지: must-fix가 "없음"이거나, 앵커(data-sec)와 숫자가 함께 있어야 한다.
export function adviceValid(text) {
  const t = String(text || '');
  const lines = t.match(MUST_FIX_LINE) || [];
  if (!lines.length) return false;
  return lines.every((l) => isNone(l) || (/data-sec\s*=\s*"?[a-z0-9_-]+/i.test(l) && /\d/.test(l.replace(/must-fix\s*\(1개\)/i, ''))));
}

// 결정 원장에서 라운드 표의 반영/보류 개수
export function ledgerCounts(ledger, round) {
  const text = String(ledger || '');
  const start = text.search(new RegExp(`##\\s*#4-${round}\\b`));
  if (start < 0) return { applied: 0, held: 0 };
  const rest = text.slice(start + 3);
  const end = rest.search(/\n##\s/);
  const block = end < 0 ? rest : rest.slice(0, end);
  let applied = 0;
  let held = 0;
  for (const line of block.split('\n')) {
    if (!line.trim().startsWith('|') || /반영\/보류|^\s*\|\s*-/.test(line)) continue;
    const cells = line.split('|').map((c) => c.trim());
    const status = cells[2] || '';
    if (/보류/.test(status)) held += 1;
    else if (/반영|채택/.test(status)) applied += 1;
  }
  return { applied, held };
}
