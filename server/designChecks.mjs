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

export function checkCanvas(html) {
  const s = String(html || '');
  const sections = s.split(/<section/i).slice(1);
  return [
    { id: 'token-only', ok: !/#[0-9a-fA-F]{3,8}\b/.test(stripForHex(s)), msg: 'HTML에 하드코딩 HEX 색이 남아 있음 (tokens.css의 var()로 바꿀 것)' },
    { id: 'tokens-link', ok: /<link[^>]+href\s*=\s*["'](\.\/)?tokens\.css["']/i.test(s), msg: '<link rel="stylesheet" href="tokens.css"> 가 없음' },
    { id: 'anchor-core', ok: ['hero', 'cta'].every((x) => s.includes(`data-sec="${x}"`)), msg: '필수 앵커 data-sec="hero" 또는 data-sec="cta" 누락' },
    { id: 'section-size', ok: Math.max(0, ...sections.map((x) => x.split(/<\/section>/i)[0].split('\n').length)) <= 80, msg: '섹션 하나가 80줄을 넘음 (다른 사람이 이어 고치기 어려움)' },
    { id: 'font-link', ok: /<link[^>]+(fonts\.googleapis|fonts\.gstatic|jsdelivr|cdn)/i.test(s), msg: '웹폰트 <link> 없음 → 시스템 글꼴로 퇴보' },
    { id: 'viewport', ok: /<meta[^>]+viewport/i.test(s), msg: 'viewport 메타 태그 없음 (모바일 깨짐)' },
  ];
}
export const failedChecks = (html) => checkCanvas(html).filter((c) => !c.ok);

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
