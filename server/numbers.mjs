// 숫자 검증: 보고서에 쓴 숫자가 그 작업 중 실제로 조회한 자료(웹·KOSIS·DART 등)에 있는지 대조한다.
// - 확인: 숫자가 조회한 자료 원문에 있다
// - 계산/추정: 같은 줄에 "추정·계산·가정·예상·목표·시나리오"가 있다 (원칙 문서의 표기 규칙)
// - 미확인: 둘 다 아니다 → 출처를 다시 확인하거나 추정으로 표시해야 한다

// 단위가 붙은 숫자만 본다 (연도·날짜·목차 번호를 걸러내기 위해)
const UNIT = '(?:%p|%|퍼센트|배|명|만\\s?명|천\\s?명|개사|개국|개|곳|건|가구|세대|원|만\\s?원|억\\s?원|조\\s?원|억|조|만|천|달러|USD|KRW|bp)';
const NUM_RE = new RegExp(`(?<![\\w.])(\\$\\s?)?(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d+)?\\s?(${UNIT})(?![A-Za-z])`, 'g');
const DERIVED_RE = /(추정|계산|가정|예상|전망|목표|시나리오|가중|합산|환산|약\s*\d[^\n]*?\(\s*계산|보수|낙관|기본\s*안)/;
const SKIP_LINE_RE = /^(\s*(출처|참고|source)\s*[:：]|\s*https?:\/\/)/i;

const digits = (s) => String(s).replace(/,/g, '');

// 본문에서 숫자를 뽑는다: [{ raw, value, line, derived }]
export function extractNumbers(text) {
  const out = [];
  const seen = new Set();
  // 문맥 표시: 굵은 소제목·제목·표 바로 위 설명줄에 "추정·가정"이 있으면 그 아래 항목과 표는 추정으로 본다
  let ctx = false;
  let tableCtx = false;
  let prev = '';
  for (const raw of String(text || '').split(/\n/)) {
    // 링크 주소는 숫자로 읽지 않는다 (%ED%8E%AB 같은 인코딩이 86%처럼 보인다). 링크 글자는 남긴다.
    const line = raw.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, ' ');
    const t = line.trim();
    if (/^#{1,6}\s/.test(t)) ctx = DERIVED_RE.test(t);
    else if (/^\*\*[^*]+\*\*\s*[:：]?\s*$/.test(t)) ctx = DERIVED_RE.test(t);
    if (t.startsWith('|')) {
      if (!prev.startsWith('|')) tableCtx = ctx || DERIVED_RE.test(t) || DERIVED_RE.test(prev);
    } else tableCtx = false;
    if (t) prev = t;
    if (!t || SKIP_LINE_RE.test(line)) continue;
    const derived = DERIVED_RE.test(line) || ctx || tableCtx;
    // "32만 143명" 같은 만 단위 복합 숫자는 하나로 본다
    let rest0 = line;
    for (const c of line.matchAll(/(?<![\d.,])(\d{1,4})\s?만\s?(\d{1,3},\d{3}|\d{1,4})\s?(명|원|가구|건|개|마리|대)/g)) {
      const value = String(Number(c[1]) * 1e4 + Number(digits(c[2])));
      const key = `${value}${c[3]}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ raw: c[0].trim(), value, unit: c[3], line: t.slice(0, 160), derived, compound: 'man' });
      }
      rest0 = rest0.replace(c[0], ' ');
    }
    // "3조 2,000억 원" 같은 복합 금액은 하나로 본다
    let rest = rest0;
    for (const c of rest0.matchAll(/(\d+(?:\.\d+)?)\s?조\s?(\d{1,3}(?:,\d{3})*|\d+)\s?억\s?(원)?/g)) {
      const value = String(Number(c[1]) * 1e12 + Number(digits(c[2])) * 1e8);
      const key = `${value}원`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ raw: c[0].trim(), value, unit: '', line: t.slice(0, 160), derived, compound: true });
      }
      rest = rest.replace(c[0], ' ');
    }
    NUM_RE.lastIndex = 0;
    let m;
    while ((m = NUM_RE.exec(rest))) {
      const intPart = digits(m[2]);
      const value = intPart + (m[3] || '');
      const unit = m[4].replace(/\s/g, '');
      // 1~9 같은 작은 정수(예: 3개, 5명)는 판단에 큰 의미가 없어 뺀다. 소수·퍼센트는 남긴다.
      if (!m[3] && Number(intPart) < 10 && !/%|배/.test(unit)) continue;
      const key = `${value}${unit}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ raw: m[0].trim(), value, unit, line: t.slice(0, 160), derived });
    }
  }
  return out;
}

// 출처 원문에서 숫자를 찾을 수 있는가 (쉼표 유무, 끝자리 0, 만·억·조 단위 환산을 너그럽게 본다)
const SCALE = { 천: 1e3, 만: 1e4, 억: 1e8, 조: 1e12 };
function variantsOf(n) {
  const out = new Set();
  const v = n.value.includes('.') ? n.value.replace(/0+$/, '').replace(/\.$/, '') : n.value;
  out.add(v);
  if (n.compound === 'man') {
    const tight = n.raw.replace(/\s/g, '').replace(/(명|원|가구|건|개|마리|대)$/, '');
    out.add(tight);
    out.add(Number(n.value).toLocaleString('en-US'));
    return [...out];
  }
  if (n.compound) {
    out.add(n.raw.replace(/\s/g, '').replace(/원$/, ''));
    const eok = Number(n.value) / 1e8;
    out.add(String(eok));
    out.add(String(Number(n.value) / 1e12));
    const jo = Math.floor(Number(n.value) / 1e12);
    const rest = Math.round((Number(n.value) - jo * 1e12) / 1e8);
    if (jo && rest && rest % 1000 === 0) out.add(`${jo}조${rest / 1000}천억`);
  }
  const scale = Object.entries(SCALE).find(([k]) => n.unit && n.unit.startsWith(k));
  if (scale && !n.compound) {
    const full = Number(v) * scale[1];
    if (Number.isFinite(full) && Math.abs(full - Math.round(full)) < 1e-6) out.add(String(Math.round(full)));
  }
  return [...out];
}
function hasNumber(srcDigits, x) {
  const re = new RegExp(`(?<![\\d.])${x.replace(/\./g, '\\.')}${x.includes('.') ? '0*' : ''}(?![\\d])`);
  return re.test(srcDigits);
}

// text: 보고서(답변 + 결과 파일), sources: 조회한 자료 원문 배열
export function verifyNumbers(text, sources = []) {
  const nums = extractNumbers(text);
  const src = digits(sources.join('\n').replace(/(\d)\s+(?=[조억만천])/g, '$1'));
  const srcTight = src.replace(/\s/g, '');
  const verified = [];
  const derived = [];
  const unverified = [];
  for (const n of nums) {
    // 두 자리 이하 숫자(예: 2배, 15%)는 너무 흔해서 단위까지 같이 있어야 확인으로 본다
    const short = n.value.replace(/\D/g, '').length <= 2 && !n.compound;
    const ok = short
      ? new RegExp(`(?<![\\d.])${n.value.replace(/\./g, '\\.')}\\s?${n.unit.replace(/[%$]/g, (c) => `\\${c}`).slice(0, 2)}`).test(src)
      : variantsOf(n).some((x) => hasNumber(src, digits(x)) || (/[조억만]/.test(x) && srcTight.includes(digits(x))));
    if (ok) verified.push(n);
    else if (n.derived) derived.push(n);
    else unverified.push(n);
  }
  return { total: nums.length, verified, derived, unverified };
}

export function numberLine(r) {
  if (!r || !r.total) return '';
  const head = `숫자 검증: 확인 ${r.verified.length} · 계산/추정 ${r.derived.length} · 미확인 ${r.unverified.length}`;
  const miss = r.unverified.slice(0, 4).map((n) => n.raw).join(', ');
  return r.unverified.length ? `${head} (확인 필요: ${miss}${r.unverified.length > 4 ? ' 외' : ''})` : head;
}

// 되돌려 고치게 할 만큼 미확인이 많은가
export function needsNumberFix(r) {
  if (!r || !r.total) return false;
  const base = r.verified.length + r.unverified.length;
  return r.unverified.length >= 3 && r.unverified.length / Math.max(1, base) > 0.3;
}
