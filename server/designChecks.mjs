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

export function checkCanvas(html, tokens = '') {
  const s = String(html || '');
  const all = `${s}\n${tokens || ''}`;
  const colors = new Set((all.match(/#[0-9a-fA-F]{6}\b/g) || []).map((c) => c.toLowerCase()));
  const layered = (all.match(/text-shadow\s*:[^;}]*/gi) || []).some((t) => t.split(',').length >= 3);
  const sections = s.split(/<section/i).slice(1);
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
