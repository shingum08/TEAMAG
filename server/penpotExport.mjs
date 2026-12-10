// v1.6.6 시안 HTML → Penpot 편집 가능한 레이어 (서버가 AI 없이)
// 12/10 15:38 AI 디자이너에게 Penpot 그리기를 맡겼더니 API를 더듬다 "Value not valid. Code: :name"(빈 이름)으로 멈추고
// 시간 초과로 연결이 끊겼다. 원인을 실측으로 확인: 레이어 이름이 비거나 공백뿐이면 거절, createText('')는 null,
// 없는 글꼴 이름은 :fontFamily 오류. → 서버가 브라우저로 시안을 열어 상자·글자 위치와 스타일을 그대로 뽑고,
// 미리 시험한 고정 코드로 Penpot에 그린다. 사용량 0, 몇 초~수십 초.
import { evalPage } from './visualCheck.mjs';
import { penpotUrl, penpotRpcSession } from './penpot.mjs';

// 브라우저 안에서 도는 뽑기 (문자열로 넘긴다). 첫 화면부터 maxH까지, 칠한 상자·테두리·그림 자리·글자.
export const EXTRACT = (maxH, maxItems) => `(() => {
  const W = innerWidth, MAXH = ${maxH}, MAXN = ${maxItems};
  const parse = (c) => { const m = String(c || '').match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(parseFloat); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  const sy = scrollY, items = [];
  const vis = (el, cs) => cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.02;
  const nm = (el) => (el.getAttribute('aria-label') || el.id || (el.className && typeof el.className === 'string' ? el.className.split(' ')[0] : '') || el.tagName.toLowerCase()).slice(0, 40);
  const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
  const htmlBg = parse(getComputedStyle(document.documentElement).backgroundColor);
  const bg = bodyBg && bodyBg.a > 0.02 ? bodyBg : htmlBg && htmlBg.a > 0.02 ? htmlBg : { r: 255, g: 255, b: 255, a: 1 };
  const H = Math.min(MAXH, document.documentElement.scrollHeight);
  // 상자 밖으로 넘친 부분(스크롤 목록의 아래쪽 등)은 화면에 안 보이므로 뽑지 않는다
  const inClip = (r, clip) => !clip || (r.right > clip.left && r.left < clip.right && r.bottom > clip.top && r.top < clip.bottom);
  const svgText = (el, color) => {
    try {
      const c = el.cloneNode(true);
      // CSS로 칠한 색·선은 SVG만 떼어 내면 사라진다(악보가 검게 찍히던 문제) → 계산된 값을 속성으로 박아 둔다
      const src = [el, ...el.querySelectorAll('*')], dst = [c, ...c.querySelectorAll('*')];
      src.forEach((n, i) => { const d = dst[i]; if (!d || !d.setAttribute) return; const k = getComputedStyle(n);
        for (const [prop, attr] of [['fill', 'fill'], ['stroke', 'stroke'], ['strokeWidth', 'stroke-width'], ['fillOpacity', 'fill-opacity'], ['strokeOpacity', 'stroke-opacity'], ['opacity', 'opacity'], ['fontFamily', 'font-family'], ['fontSize', 'font-size'], ['fontWeight', 'font-weight'], ['fontStyle', 'font-style'], ['textAnchor', 'text-anchor']]) {
          const v = k[prop]; if (v == null || v === '' || v.includes('url(')) continue;
          if (prop === 'fillOpacity' || prop === 'strokeOpacity') continue;
          if ((prop === 'fill' || prop === 'stroke') && v !== 'none') { const pc = parse(v);
            if (pc) { const op = pc.a * (parseFloat(k[prop + 'Opacity']) || (k[prop + 'Opacity'] === '0' ? 0 : 1));
              if (op <= 0.01) { d.setAttribute(attr, 'none'); d.removeAttribute(attr + '-opacity'); continue; }
              d.setAttribute(attr, hex(pc)); d.setAttribute(attr + '-opacity', String(Math.round(op * 1000) / 1000)); continue; } }
          if (/^(fontFamily|fontSize|fontWeight|fontStyle|textAnchor)$/.test(prop) && !/^(text|tspan)$/i.test(n.tagName)) continue;
          d.setAttribute(attr, v);
        }
        d.removeAttribute('class'); d.removeAttribute('style'); });
      for (const u of [...c.querySelectorAll('use')]) { const id = (u.getAttribute('href') || u.getAttribute('xlink:href') || '').replace(/^#/, ''); const sym = id && document.getElementById(id); if (sym) { const g = document.createElementNS('http://www.w3.org/2000/svg', 'g'); g.innerHTML = sym.innerHTML; u.replaceWith(g); if (!c.getAttribute('viewBox') && sym.getAttribute('viewBox')) c.setAttribute('viewBox', sym.getAttribute('viewBox')); } }
      const r = el.getBoundingClientRect(); c.setAttribute('width', Math.round(r.width)); c.setAttribute('height', Math.round(r.height)); c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const cs = getComputedStyle(el); if (!c.getAttribute('fill') && cs.fill && cs.fill !== 'none' && !/url/.test(cs.fill)) { const f = parse(cs.fill); if (f) c.setAttribute('fill', hex(f)); }
      const txt = new XMLSerializer().serializeToString(c).replace(/currentColor/g, color);
      return txt.length < 250000 ? txt : null;
    } catch { return null; }
  };
  const walk = (el, op, clip) => {
    if (items.length >= MAXN || el.nodeType !== 1) return;
    const cs = getComputedStyle(el);
    if (!vis(el, cs)) return;
    const o = op * parseFloat(cs.opacity || 1);
    const r = el.getBoundingClientRect();
    const x = r.left, y = r.top + sy;
    if (y > H) return;
    if (!inClip(r, clip)) return;
    const st = items.length;
    if (r.width >= 2 && r.height >= 2 && el !== document.body && el !== document.documentElement) {
      const tag = el.tagName;
      if (/^(IMG|CANVAS|VIDEO|PICTURE|IFRAME)$/.test(tag)) {
        items.push({ k: 'img', x, y, w: r.width, h: r.height, n: (el.getAttribute('alt') || el.getAttribute('aria-label') || '그림').slice(0, 40), o });
        return;
      }
      if (tag === 'svg') { // 악보·아이콘: SVG 그대로 가져온다 (실패하면 Penpot 쪽에서 자리 상자로)
        const c = parse(cs.color); const color = c ? hex(c) : '#888888';
        items.push({ k: 'svg', x, y, w: r.width, h: r.height, svg: svgText(el, color), f: color, o, n: (el.getAttribute('aria-label') || nm(el) || '그림').slice(0, 40) }); return;
      }
      const fill = parse(cs.backgroundColor);
      const bw = parseFloat(cs.borderTopWidth) || 0, bc = parse(cs.borderTopColor);
      const hasBorder = bw > 0 && cs.borderTopStyle !== 'none' && bc && bc.a > 0.05 && ['Right', 'Bottom', 'Left'].every((s) => (parseFloat(cs['border' + s + 'Width']) || 0) > 0);
      const lineB = !hasBorder && (parseFloat(cs.borderBottomWidth) || 0) > 0 && cs.borderBottomStyle !== 'none' && parse(cs.borderBottomColor)?.a > 0.05;
      const grad = cs.backgroundImage && cs.backgroundImage.includes('gradient') ? (cs.backgroundImage.match(/rgba?\\([^)]+\\)|#[0-9a-f]{3,8}/i) || [])[0] : null;
      const gc = grad ? (grad.startsWith('#') ? { hex: grad, a: 1 } : (() => { const p = parse(grad); return p ? { hex: hex(p), a: p.a } : null; })()) : null;
      if ((fill && fill.a > 0.02) || hasBorder || gc) {
        items.push({ k: 'rect', x, y, w: r.width, h: r.height, f: fill && fill.a > 0.02 ? hex(fill) : gc ? gc.hex : null, fa: fill && fill.a > 0.02 ? (cs.backdropFilter && cs.backdropFilter !== 'none' ? Math.max(fill.a, 0.94) : fill.a) : gc ? gc.a * 0.8 : 0, s: hasBorder ? hex(bc) : null, sa: hasBorder ? bc.a : 0, sw: hasBorder ? bw : 0, rad: parseFloat(cs.borderTopLeftRadius) || 0, o, n: nm(el) });
      }
      if (lineB) { const c = parse(cs.borderBottomColor); items.push({ k: 'rect', x, y: y + r.height - parseFloat(cs.borderBottomWidth), w: r.width, h: Math.max(1, parseFloat(cs.borderBottomWidth)), f: hex(c), fa: c.a, o, n: '구분선' }); }
    }
    const clipHere = /(hidden|auto|scroll|clip)/.test(cs.overflowX + ' ' + cs.overflowY) && el !== document.body && el !== document.documentElement
      ? (() => { const c2 = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; return clip ? { left: Math.max(c2.left, clip.left), top: Math.max(c2.top, clip.top), right: Math.min(c2.right, clip.right), bottom: Math.min(c2.bottom, clip.bottom) } : c2; })()
      : clip;
    for (const ch of el.childNodes) {
      if (items.length >= MAXN) break;
      if (ch.nodeType === 3) {
        const t = ch.nodeValue.replace(/\\s+/g, ' ').trim();
        if (!t) continue;
        const rg = document.createRange(); rg.selectNodeContents(ch);
        const rr = rg.getBoundingClientRect();
        if (rr.width < 1 || rr.height < 1 || rr.top + sy > H || !inClip(rr, clipHere)) continue;
        const c = parse(cs.color) || { r: 0, g: 0, b: 0, a: 1 };
        const fam = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim();
        const lines = rg.getClientRects().length;
        const lh = parseFloat(cs.lineHeight); const fs = parseFloat(cs.fontSize);
        items.push({ k: 'text', x: rr.left, y: rr.top + sy, w: rr.width, h: rr.height, t: cs.textTransform === 'uppercase' ? t.toUpperCase() : t, fam, fs, fw: cs.fontWeight, it: cs.fontStyle === 'italic', c: hex(c), ca: c.a, ls: parseFloat(cs.letterSpacing) || 0, lh: lh && fs ? +(lh / fs).toFixed(2) : 1.2, al: /center|right|justify/.test(cs.textAlign) ? cs.textAlign.replace('start', 'left').replace('end', 'right') : 'left', ml: lines > 1, o });
      } else walk(ch, o, clipHere);
    }
    // 화면에 붙어 있는 막대(고정·스티키)는 다른 것 위에 그려지므로 맨 위 층으로
    if (/fixed|sticky/.test(cs.position)) for (let i = st; i < items.length; i++) items[i].z = 1;
  };
  walk(document.body, 1, null);
  const ordered = items.filter((i) => !i.z).concat(items.filter((i) => i.z));
  return { w: W, h: Math.ceil(H), bg: hex(bg), items: ordered, title: document.title };
})()`;

// Penpot 안에서 도는 고정 코드 (12/10 학교 PC Penpot에서 시험한 API만 쓴다)
const BUILD_HEAD = `
const SPEC = __SPEC__;
const safe = (s, d) => { let v = String(s == null ? '' : s).replace(/[\\u0000-\\u001f\\u200b-\\u200f\\ufeff]/g, '').replace(/\\//g, '∕').replace(/\\s+/g, ' ').trim().slice(0, 60); if (!/[\\p{L}\\p{N}]/u.test(v)) v = (d + ' ' + v).trim(); return v || d; }; // 빈 이름·'/'만인 이름은 :name 오류 (12/10 실측)
const fontOf = (fam) => penpot.fonts.findByName(fam) || penpot.fonts.findByName('Noto Sans KR') || penpot.fonts.all[0];
const variantOf = (font, w, it) => { const vs = font.variants || []; const want = String(Math.round((parseInt(w, 10) || 400) / 100) * 100); return vs.find((v) => String(v.fontWeight) === want && (it ? v.fontStyle === 'italic' : v.fontStyle !== 'italic')) || vs.find((v) => String(v.fontWeight) === want) || vs.find((v) => String(v.fontWeight) === '400' && v.fontStyle !== 'italic') || vs[0]; };
`;
export const BUILD_START = `${BUILD_HEAD}
const page = penpot.createPage(); page.name = safe(SPEC.page, 'Team AG');
await penpot.openPage(page);
const board = penpot.createBoard(); board.name = safe(SPEC.board, 'PC 첫 화면');
board.resize(SPEC.w, SPEC.h); board.x = 0; board.y = 0; board.fills = [{ fillColor: SPEC.bg, fillOpacity: 1 }];
penpot.currentPage.root.appendChild(board);
storage.teamagExport = { page: page.id, board: board.id };
return { page: page.id, board: board.id };
`;
export const BUILD_ITEMS = `${BUILD_HEAD}
const ids = storage.teamagExport || {};
if (!penpot.currentPage || penpot.currentPage.id !== ids.page) { const pg = penpot.currentFile.pages.find((p) => p.id === ids.page); if (pg) await penpot.openPage(pg); }
const board = penpot.currentPage.root.children.find((c) => c.id === ids.board);
if (!board) throw new Error('보드를 찾지 못함');
let made = 0, skipped = 0; const errs = [];
for (const it of SPEC.items) {
  try {
    if (it.k === 'text') {
      if (!String(it.t || '').trim()) { skipped++; continue; }
      const t = penpot.createText(it.t); if (!t) { skipped++; continue; }
      board.appendChild(t); t.name = safe(it.t, '글자');
      const f = fontOf(it.fam); const v = variantOf(f, it.fw, it.it); f.applyToText(t, v);
      t.fontSize = String(Math.max(1, Math.round(it.fs)));
      t.lineHeight = String(it.lh || 1.2);
      if (it.ls) t.letterSpacing = String(Math.round(it.ls * 10) / 10);
      t.fills = [{ fillColor: it.c, fillOpacity: Math.min(1, (it.ca == null ? 1 : it.ca)) }];
      if (it.al && it.al !== 'left') t.align = it.al;
      t.x = board.x + it.x; t.y = board.y + it.y;
      if (it.ml) { t.growType = 'fixed'; t.resize(Math.max(4, Math.ceil(it.w) + 2), Math.max(4, Math.ceil(it.h))); t.growType = 'auto-height'; }
      else t.growType = 'auto-width';
      if (it.o < 0.99) t.opacity = it.o;
    } else if (it.k === 'svg' && it.svg) {
      let g = null;
      try { g = penpot.createShapeFromSvg(it.svg); } catch (e) { g = null; }
      if (g) { board.appendChild(g); g.name = safe(it.n, '그림'); g.x = board.x + it.x; g.y = board.y + it.y; if (Math.abs(g.width - it.w) > 1 || Math.abs(g.height - it.h) > 1) { try { g.resize(Math.max(1, it.w), Math.max(1, it.h)); } catch (e) { /* 크기 그대로 */ } } if (it.o < 0.99) g.opacity = it.o; }
      else { const r = penpot.createRectangle(); board.appendChild(r); r.name = safe(it.n, '그림'); r.x = board.x + it.x; r.y = board.y + it.y; r.resize(Math.max(1, it.w), Math.max(1, it.h)); r.fills = [{ fillColor: it.f || '#8A8A8A', fillOpacity: 0.25 }]; }
    } else {
      const r = penpot.createRectangle(); board.appendChild(r);
      r.name = safe(it.n, it.k === 'img' ? '그림' : '상자');
      r.x = board.x + it.x; r.y = board.y + it.y; r.resize(Math.max(1, it.w), Math.max(1, it.h));
      if (it.k === 'img') { r.fills = [{ fillColor: '#8A8A8A', fillOpacity: 0.25 }]; r.strokes = [{ strokeColor: '#8A8A8A', strokeWidth: 1, strokeAlignment: 'inner', strokeOpacity: 0.6, strokeStyle: 'dashed' }]; }
      else if (it.k === 'icon') { r.fills = [{ fillColor: it.f, fillOpacity: 0.85 }]; r.borderRadius = Math.min(it.w, it.h) / 4; }
      else {
        r.fills = it.f ? [{ fillColor: it.f, fillOpacity: Math.min(1, it.fa || 1) }] : [];
        if (it.s) r.strokes = [{ strokeColor: it.s, strokeWidth: it.sw || 1, strokeAlignment: 'inner', strokeOpacity: Math.min(1, it.sa || 1), strokeStyle: 'solid' }];
        if (it.rad) r.borderRadius = Math.min(it.rad, Math.min(it.w, it.h) / 2);
      }
      if (it.o < 0.99) r.opacity = it.o;
    }
    made++;
  } catch (e) { skipped++; if (errs.length < 5) errs.push(String(e && e.message || e).slice(0, 120)); }
}
return { made, skipped, errs };
`;

// 한 번에 보낼 묶음: 개수와 글 크기(SVG 악보는 크다) 둘 다 넘지 않게
export function chunkItems(items, n = 120, maxChars = 160_000) {
  const out = []; let cur = [], size = 0;
  for (const it0 of items) {
    const it = { ...it0, x: Math.round(it0.x * 10) / 10, y: Math.round(it0.y * 10) / 10, w: Math.round(it0.w * 10) / 10, h: Math.round(it0.h * 10) / 10 };
    const len = JSON.stringify(it).length;
    if (cur.length && (cur.length >= n || size + len > maxChars)) { out.push(cur); cur = []; size = 0; }
    cur.push(it); size += len;
  }
  if (cur.length) out.push(cur);
  return out;
}

// 시안을 Penpot의 새 페이지로. 돌려주는 값: { ok, page, made, skipped, errs, items }
export async function exportToPenpot(base, rel, { pageName, boardName = 'PC 첫 화면 1440', maxH = 2400, maxItems = 700, chunk = 120 } = {}) {
  if (!penpotUrl()) return { ok: false, reason: 'Penpot 키 없음' };
  const spec = await evalPage(base, rel, EXTRACT(maxH, maxItems), { width: 1440, height: 900 });
  if (!spec?.items?.length) return { ok: false, reason: '시안에서 레이어를 뽑지 못함' };
  const s = await penpotRpcSession();
  const call = async (code) => {
    const r = await s.tool('execute_code', { code }, 170_000);
    const txt = (r?.content || []).map((c) => c.text || '').join('\n');
    if (r?.isError || /Tool execution failed|No Penpot sessions/i.test(txt)) throw new Error(txt.slice(0, 300) || 'Penpot 오류');
    try { return JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] || '{}').result || {}; } catch { return {}; }
  };
  const head = { page: pageName, board: boardName, w: spec.w, h: spec.h, bg: spec.bg };
  const start = await call(BUILD_START.replace('__SPEC__', () => JSON.stringify(head)));
  let made = 0, skipped = 0; const errs = [];
  for (const part of chunkItems(spec.items, chunk)) {
    const r = await call(BUILD_ITEMS.replace('__SPEC__', () => JSON.stringify({ items: part })));
    made += r.made || 0; skipped += r.skipped || 0; errs.push(...(r.errs || []));
  }
  return { ok: made > 0, page: pageName, pageId: start.page, made, skipped, errs: errs.slice(0, 5), items: spec.items.length, size: `${spec.w}×${spec.h}` };
}
