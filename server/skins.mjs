// v1.6 스킨 입히기 — 서버가 AI 없이 하는 부분
// ① 원본 페이지에서 색·글꼴 변수(:root / html 블록)와 이미 있는 스킨 이름을 뽑는다
// ② 디자이너가 낸 스킨 CSS를 검사한다 (모든 규칙이 html[data-theme="이 스킨"]으로 시작해야 한다 — 원본을 건드리지 않게)
// ③ 원본 페이지 옆에 스킨을 입힌 복사본을 만든다 (상대 경로의 그림·스크립트가 그대로 열리도록 같은 폴더에)
import fs from 'node:fs';
import path from 'node:path';

const COLORISH = /^(#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|color-mix\(|var\(--)|^\d{1,3}\s+\d{1,3}\s+\d{1,3}$/i;
const FONTISH = /(font|serif|sans|mono)/i;

// 원본 HTML 글에서 변수 표를 뽑는다 (아주 큰 한 줄 파일도 정규식으로 처리)
export function extractTokens(html) {
  const t = String(html || '');
  const vars = new Map();
  for (const m of t.matchAll(/(?:^|[}\s;>])(?::root|html)\s*\{([^{}]*)\}/g)) {
    for (const v of m[1].matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) if (!vars.has(v[1])) vars.set(v[1], v[2].trim());
  }
  const themes = new Map(); // 이름 → 그 스킨이 바꾸는 변수 수
  const themed = new Set();
  for (const m of t.matchAll(/html\[data-theme=["']?([\w-]+)["']?\]\s*\{([^{}]*)\}/g)) {
    const names = [...m[2].matchAll(/(--[\w-]+)\s*:/g)].map((x) => x[1]);
    themes.set(m[1], (themes.get(m[1]) || 0) + names.length);
    for (const n of names) themed.add(n);
  }
  const fonts = [...new Set([...t.matchAll(/fonts\.googleapis\.com\/css2?\?([^"'\s>]+)/g)].flatMap((m) => [...m[1].matchAll(/family=([^&:]+)/g)].map((f) => decodeURIComponent(f[1].replace(/\+/g, ' ')))))];
  // 스킨이 바꿀 만한 변수: 색·글꼴 (간격·크기 같은 것은 뺀다). 기존 스킨들이 바꾸는 변수는 꼭 넣는다.
  const keep = [...vars.entries()].filter(([k, v]) => themed.has(k) || COLORISH.test(v) || FONTISH.test(k)).slice(0, 70);
  return { vars: keep, all: vars.size, themes: [...themes.keys()], themedVars: [...themed], fonts, hasDataTheme: themes.size > 0 || /data-theme/.test(t) };
}

export function tokenTable(pages) {
  return pages.map((p) => [
    `### ${p.label} (${p.rel}) — 변수 ${p.tok.vars.length}개${p.tok.all > p.tok.vars.length ? ` (전체 ${p.tok.all}개 중 색·글꼴만)` : ''}`,
    p.tok.themes.length ? `이미 있는 스킨: ${p.tok.themes.join(', ')} (같은 이름·같은 색 계열을 피한다)` : '이미 있는 스킨: 없음',
    p.tok.fonts.length ? `지금 불러오는 글꼴: ${p.tok.fonts.join(', ')}` : '',
    ...p.tok.vars.map(([k, v]) => `${k}: ${v.length > 60 ? `${v.slice(0, 60)}…` : v}`),
  ].filter(Boolean).join('\n')).join('\n\n');
}

// 답 글에서 css 코드 블록을 꺼낸다
export function cssFromReply(text) {
  const blocks = [...String(text || '').matchAll(/```(?:css)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  return blocks.sort((a, b) => b.length - a.length)[0] || '';
}

// 최상위 규칙으로 나눈다 (괄호 깊이를 센다)
function splitTop(css) {
  const out = [];
  let i = 0, start = 0, depth = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); i = e < 0 ? css.length : e + 2; continue; }
    if (c === '"' || c === "'") { const e = css.indexOf(c, i + 1); i = e < 0 ? css.length : e + 1; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { out.push(css.slice(start, i + 1).trim()); start = i + 1; } }
    else if (c === ';' && depth === 0) { out.push(css.slice(start, i + 1).trim()); start = i + 1; }
    i++;
  }
  return out.filter(Boolean);
}

// 스킨 CSS 검사·정리: 이 스킨 범위 밖 규칙, 외부 주소(글꼴 제외), 스크립트성 값은 뺀다
export function sanitizeSkinCss(css, id) {
  const pre = /^html\[data-theme=["']?[\w-]+["']?\]/; // 이름이 달라도 이 스킨 이름으로 바꿔 준다(fixSel)
  const dropped = [];
  const okSel = (sel) => sel.split(',').every((s) => pre.test(s.trim()));
  const fixSel = (sel) => sel.split(',').map((s) => s.trim().replace(/^html\[data-theme=["']?[\w-]+["']?\]/, `html[data-theme="${id}"]`)).join(', ');
  const cleanBody = (b) => b.replace(/url\(\s*["']?(?!data:|https:\/\/fonts\.(?:googleapis|gstatic)\.com)[^)]*\)/gi, 'none').replace(/expression\s*\(|javascript:|@import/gi, '');
  const walk = (stmts) => stmts.map((s) => {
    if (/^@import\s+url\(\s*["']?https:\/\/fonts\.googleapis\.com\//i.test(s) || /^@import\s+["']https:\/\/fonts\.googleapis\.com\//i.test(s)) return s.endsWith(';') ? s : `${s};`;
    if (/^@(media|supports)\b/i.test(s)) {
      const open = s.indexOf('{');
      const inner = walk(splitTop(s.slice(open + 1, s.lastIndexOf('}'))));
      return inner.length ? `${s.slice(0, open).trim()} {\n${inner.join('\n')}\n}` : '';
    }
    if (/^@keyframes\s+[\w-]+/i.test(s)) return s.replace(/^@keyframes\s+([\w-]+)/i, (m, n) => (n.startsWith(`${id}-`) ? m : `@keyframes ${id}-${n}`));
    const open = s.indexOf('{');
    if (open < 0) { dropped.push(s.slice(0, 60)); return ''; }
    let sel = s.slice(0, open).trim();
    const body = s.slice(open + 1, s.lastIndexOf('}'));
    if (!okSel(sel)) {
      // :root{…} 이나 html{…}로 쓴 변수 묶음은 이 스킨 범위로 옮겨 준다
      if (/^(:root|html)$/.test(sel)) sel = `html[data-theme="${id}"]`;
      else { dropped.push(sel.slice(0, 60)); return ''; }
    }
    return `${fixSel(sel)} {${cleanBody(body)}}`;
  }).filter(Boolean);
  // 주석을 먼저 지운다 (규칙 앞의 설명 주석이 선택자에 붙어 변수 묶음·서명 디테일이 통째로 빠지던 문제 — 12/10 14:02 스킨 4벌 중 2벌)
  const bare = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  let stmts = walk(splitTop(bare));
  // 이 스킨 이름 없이 쓴 keyframes 이름 참조를 맞춘다
  const kf = [...bare.matchAll(/@keyframes\s+([\w-]+)/gi)].map((m) => m[1]).filter((n) => !n.startsWith(`${id}-`));
  if (kf.length) stmts = stmts.map((s) => (s.startsWith('@keyframes') ? s : kf.reduce((acc, n) => acc.replace(new RegExp(`(animation(?:-name)?\\s*:[^;{}]*)\\b${n}\\b`, 'g'), `$1${id}-${n}`), s)));
  const imports = stmts.filter((s) => s.startsWith('@import'));
  const rest = stmts.filter((s) => !s.startsWith('@import'));
  const out = [...imports, ...rest].join('\n');
  return { css: out.length > 16000 ? out.slice(0, 16000) : out, dropped, rules: rest.length, vars: (out.match(/--[\w-]+\s*:/g) || []).length };
}

// 원본 페이지 옆에 스킨을 입힌 복사본 (같은 폴더라 상대 경로 그림·스크립트가 열린다). 돌려주는 값: 방 폴더 기준 경로
export function injectSkin(base, pageRel, id, css) {
  const src = path.join(base, pageRel);
  const html = fs.readFileSync(src, 'utf8');
  const keep = `<script>(function(){var d=document.documentElement,id=${JSON.stringify(id)};d.setAttribute('data-theme',id);new MutationObserver(function(){if(d.getAttribute('data-theme')!==id)d.setAttribute('data-theme',id)}).observe(d,{attributes:true,attributeFilter:['data-theme']});})();</script>`;
  const style = `<style id="teamag-skin">\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>`;
  let out = html;
  out = /<head[^>]*>/i.test(out) ? out.replace(/<head[^>]*>/i, (m) => `${m}${keep}`) : `${keep}${out}`;
  out = /<\/head>/i.test(out) ? out.replace(/<\/head>/i, `${style}</head>`) : out.replace(/<body[^>]*>/i, (m) => `${style}${m}`);
  out = out.replace(/<html([^>]*)>/i, (m, a) => `<html${a.replace(/\sdata-theme=["'][^"']*["']/i, '')} data-theme="${id}">`);
  const rel = path.posix.join(path.posix.dirname(pageRel), `__스킨_${id}_${path.posix.basename(pageRel)}`);
  fs.writeFileSync(path.join(base, rel), out, 'utf8');
  return rel;
}

// 스킨을 만들 방향 — 요청마다 무작위로 섞어 서로 다른 표현 언어를 맡긴다 (밝은 것·어두운 것·색면이 섞이게)
export const SKIN_DIRECTIONS = [
  { key: 'dark-warm', text: '어두운 바탕 + 따뜻한 조명색(호박·황동·구리) 한 가지. 고급 라운지처럼 깊고 조용하게. 질감은 아주 은은하게.' },
  { key: 'light-ink', text: '밝은 바탕(종이·상아·회백) + 잉크 한 색. 인쇄물처럼 또렷하게. 그림자 대신 선과 여백.' },
  { key: 'bold-block', text: '채도 높은 원색 색면을 화면 전체에 크게(레코드 재킷·포스터). 글자는 크고 굵게. 색은 2~3가지만.' },
  { key: 'neon', text: '거의 검정 + 형광 한 색이 빛나는 간판처럼(빛 번짐은 한두 곳만). 나머지는 무채색.' },
  { key: 'mid-tone', text: '중간 밝기의 색 하나로 바탕 전체를 칠한 컬러 톤(올리브·버건디·딥틸 등). 글자색과 포인트는 그 색의 짝으로.' },
  { key: 'vintage', text: '바랜 크림·적갈·올리브 같은 빈티지 인쇄 색 + 종이·노이즈 질감, 세리프 제목.' },
];
export function pickDirections(n, rnd = Math.random) {
  const pool = [...SKIN_DIRECTIONS];
  const out = [];
  // 밝은 것 하나, 어두운 것 하나는 꼭 섞는다
  const take = (k) => { const i = pool.findIndex((d) => d.key === k); if (i >= 0) out.push(pool.splice(i, 1)[0]); };
  take(rnd() < 0.5 ? 'dark-warm' : 'neon');
  take(rnd() < 0.5 ? 'light-ink' : 'vintage');
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  return out.slice(0, n);
}
