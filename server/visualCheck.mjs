// 서버 화면 점검 (v1.1) — 디자이너가 만든 HTML을 서버가 직접 열어 PC·모바일로 캡처하고, 숫자로 잰다.
// 디자이너가 명령(Bash)으로 캡처하던 방식은 팀원 예산이 바닥나면 막혔고, 명령을 이어 붙이면 거절됐다.
// 여기서는 AI를 쓰지 않는다: PC의 Edge·Chrome을 화면 없이 띄워 DevTools 연결(CDP)로 찍고 재기만 한다.
//
// 재는 것: 글자 대비(WCAG — 본문 4.5:1, 큰 글자 3:1), 가로 넘침, 잘린 글자, 누르기 작은 단추(모바일 40px 미만),
//          깨진 그림, 너무 작은 글자(12px 미만), 쓰인 글꼴 종류 수.
// 브라우저나 WebSocket이 없으면 캡처만(예전 스크립트) 하고 수치는 비운다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const VIEWPORTS = [
  { key: 'PC', width: 1440, height: 900 },
  { key: '모바일', width: 390, height: 844, mobile: true },
];
const SHOT_MAX_H = 3600; // 캡처 한 장의 세로 한도
const MAX_SLICES = { PC: 3, 모바일: 2 }; // v1.4.1 긴 페이지는 여러 장으로 나눠 찍는다 (예전엔 위쪽 3600px만 찍혀 아래 섹션을 아무도 못 봤다)

export function findBrowser() {
  const env = process.env.TEAMAG_BROWSER;
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  return [
    env,
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean).find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 페이지 안에서 도는 측정 코드 (문자열로 넘긴다)
const MEASURE = (devW) => `(() => {
  const W = ${devW}, mobile = W < 600;
  const parse = (c) => { const m = String(c).match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(parseFloat); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const ratio = (a, b) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const bgOf = (el) => {
    const stack = [];
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') { if (!stack.some((c) => c.a >= 1)) return null; break; }
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
    return base;
  };
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.05; };
  const label = (el) => (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : ''));
  const seen = new Set(), low = [], unknown = [], tiny = [], fonts = new Map();
  const tw = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let n, checked = 0;
  while ((n = tw.nextNode()) && checked < 600) {
    const t = n.nodeValue.replace(/\\s+/g, ' ').trim(); const el = n.parentElement;
    if (!t || !el || seen.has(el) || /^(SCRIPT|STYLE|NOSCRIPT|TITLE)$/.test(el.tagName) || el.closest('svg') || !visible(el)) continue;
    seen.add(el); checked++;
    const cs = getComputedStyle(el), size = parseFloat(cs.fontSize), weight = parseInt(cs.fontWeight, 10) || 400;
    const fam = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(); fonts.set(fam, (fonts.get(fam) || 0) + 1);
    if (size < 12) tiny.push({ text: t.slice(0, 24), size });
    const fg0 = parse(cs.color); if (!fg0) continue;
    const bg = bgOf(el); if (!bg) { unknown.push(t.slice(0, 24)); continue; }
    const fg = fg0.a < 1 ? over(fg0, bg) : fg0;
    const big = size >= 24 || (size >= 18.66 && weight >= 700), need = big ? 3 : 4.5, r = ratio(fg, bg);
    if (r < need) low.push({ text: t.slice(0, 30), ratio: Math.round(r * 100) / 100, need, fg: hex(fg), bg: hex(bg), size: Math.round(size), where: label(el) });
  }
  low.sort((a, b) => a.ratio / a.need - b.ratio / b.need);
  const doc = document.documentElement, hscroll = doc.scrollWidth > W + 1;
  const outside = [];
  if (hscroll) for (const el of document.querySelectorAll('body *')) { if (outside.length >= 6) break; if (!visible(el)) continue; const r = el.getBoundingClientRect(); if (r.right > W + 2 && r.width < doc.scrollWidth) { const p = el.parentElement && el.parentElement.getBoundingClientRect(); if (!p || p.right <= W + 2) outside.push({ where: label(el), right: Math.round(r.right) }); } }
  const cut = [];
  for (const el of document.querySelectorAll('body *')) { if (cut.length >= 6) break; const cs = getComputedStyle(el); if (!/(hidden|clip)/.test(cs.overflowX + cs.overflow) || cs.textOverflow === 'ellipsis') continue; if (el.scrollWidth > el.clientWidth + 2 && el.textContent.trim() && visible(el) && el.children.length < 4) cut.push({ where: label(el), text: el.textContent.trim().slice(0, 24) }); }
  const smallTap = [];
  if (mobile) for (const el of document.querySelectorAll('a,button,input,select,textarea,[role=button],[onclick]')) { if (!visible(el)) continue; const r = el.getBoundingClientRect(); if ((r.height < 40 || r.width < 40) && !(el.tagName === 'A' && el.closest('p,li'))) smallTap.push({ where: label(el), w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 16) }); }
  const broken = [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && visible(i)).map((i) => (i.getAttribute('src') || '').slice(0, 60));
  // v1.5.1 화면의 색 구성: 바탕색을 면적으로 센다 (스킨끼리·지금 화면과 얼마나 다른지 서버가 잰다)
  const area = new Map(), VH = Math.max(innerHeight, 1);
  const addC = (c, a) => { if (!c || c.a < 0.9 || a <= 0) return; const k = hex(c); area.set(k, (area.get(k) || 0) + a); };
  addC(parse(getComputedStyle(doc).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 }, W * VH * 0.5);
  if (document.body) addC(parse(getComputedStyle(document.body).backgroundColor), W * VH * 0.5);
  let nEl = 0;
  for (const el of document.querySelectorAll('body *')) { if (++nEl > 1500) break; const r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4 || r.top > VH * 2) continue; const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue; const w = Math.min(r.width, W), h = Math.min(r.height, VH); addC(parse(cs.backgroundColor), w * h); if (/^(BUTTON|A)$/.test(el.tagName) || el.getAttribute('role') === 'button') addC(parse(cs.backgroundColor), w * h * 3); }
  const totalA = [...area.values()].reduce((x, y) => x + y, 0) || 1;
  const colors = [...area.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([h, a]) => ({ hex: h, share: Math.round((a / totalA) * 1000) / 10 }));
  return { width: W, theme: doc.getAttribute('data-theme') || '', colors, height: doc.scrollHeight, checked, low: low.slice(0, 12), lowCount: low.length, unknownBg: unknown.length, hscroll, scrollWidth: doc.scrollWidth, outside, cut, smallTap: smallTap.slice(0, 10), smallTapCount: smallTap.length, broken, tiny: tiny.length, fonts: [...fonts.entries()].sort((a, b) => b[1] - a[1]).map((f) => f[0]) };
})()`;

// 아주 작은 CDP 클라이언트 (Node 22+ 의 WebSocket)
function cdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const waits = new Map(), events = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (m.id && waits.has(m.id)) { const w = waits.get(m.id); waits.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); }
      else if (m.method) for (const e of [...events]) if (e.method === m.method) { events.splice(events.indexOf(e), 1); e.resolve(m.params); }
    };
    ws.onerror = () => reject(new Error('DevTools 연결 실패'));
    ws.onopen = () => resolve({
      send: (method, params = {}) => new Promise((res, rej) => { const i = ++id; waits.set(i, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id: i, method, params })); }),
      once: (method, ms = 15000) => new Promise((res) => { const e = { method, resolve: res }; events.push(e); setTimeout(() => { const k = events.indexOf(e); if (k >= 0) { events.splice(k, 1); res(null); } }, ms); }),
      close: () => { try { ws.close(); } catch { /* 이미 닫힘 */ } },
    });
  });
}

async function launch(browser) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'teamag-look-'));
  const args = ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'];
  if (process.platform === 'linux') args.unshift('--no-sandbox');
  const proc = spawn(browser, args, { stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  const cleanup = () => { try { proc.kill(); } catch { /* 끝남 */ } setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 나중에 */ } }, 1500); };
  if (!fs.existsSync(portFile)) { cleanup(); throw new Error('브라우저가 DevTools 포트를 열지 않았습니다'); }
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
  return { port, cleanup };
}

async function shootOne(port, url, vp, outPng) {
  let tab;
  for (const method of ['PUT', 'GET']) { try { const r = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method }); if (r.ok) { tab = await r.json(); break; } } catch { /* 다음 방식 */ } }
  if (!tab?.webSocketDebuggerUrl) throw new Error('새 탭을 열지 못했습니다');
  const c = await cdp(tab.webSocketDebuggerUrl);
  try {
    await c.send('Page.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: Boolean(vp.mobile) });
    const loaded = c.once('Page.loadEventFired', 15000);
    await c.send('Page.navigate', { url });
    await loaded;
    await c.send('Runtime.evaluate', { expression: 'document.fonts && document.fonts.ready.then(()=>1)', awaitPromise: true, timeout: 5000 }).catch(() => null);
    await sleep(700); // 시작 움직임이 끝날 시간
    const ev = await c.send('Runtime.evaluate', { expression: MEASURE(vp.width), returnByValue: true });
    const metrics = ev?.result?.value || null;
    const full = Math.max(vp.height, metrics?.height || vp.height);
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    const slices = [];
    const n = Math.min(MAX_SLICES[vp.key] || 1, Math.ceil(full / SHOT_MAX_H));
    for (let i = 0; i < n; i++) {
      const y = i * SHOT_MAX_H;
      const h = Math.min(SHOT_MAX_H, full - y);
      if (h < 200 && i > 0) break;
      const shot = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y, width: vp.width, height: h, scale: 1 } });
      const file = i === 0 ? outPng : outPng.replace(/\.png$/i, `_${i + 1}.png`);
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      if (i > 0) slices.push(file);
    }
    return { metrics, slices, cut: full > n * SHOT_MAX_H };
  } finally {
    c.close();
    fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`).catch(() => {});
  }
}

// HTML 파일(방 폴더 기준 경로) 하나를 PC·모바일로 찍고 잰다.
// 돌려주는 값: { ok, shots: [{key, rel, metrics}], error }
export async function inspectHtml(base, rel, { outDir = 'work/shots', tag = '', query = '', mobile = true } = {}) {
  const file = path.join(base, rel);
  if (!fs.existsSync(file)) return { ok: false, shots: [], error: '파일이 없습니다' };
  const browser = findBrowser();
  if (!browser) return { ok: false, shots: [], error: 'Edge·Chrome을 찾지 못했습니다 (TEAMAG_BROWSER로 지정 가능)' };
  const stem = `${path.basename(rel).replace(/\.html?$/i, '')}${tag ? `_${tag}` : ''}`;
  const url = pathToFileURL(file).href + (query ? (query.startsWith('?') ? query : `?${query}`) : ''); // v1.5.1 ?skin=… 으로 스킨마다 찍는다
  const views = VIEWPORTS.filter((vp) => mobile || !vp.mobile);
  const shots = [];
  if (typeof WebSocket === 'function') {
    let b;
    try {
      b = await launch(browser);
      for (const vp of views) {
        const out = `${outDir}/${stem}_${vp.key}.png`;
        const r = await shootOne(b.port, url, vp, path.join(base, out));
        shots.push({ key: vp.key, width: vp.width, rel: out, metrics: r.metrics, slices: r.slices.map((f) => path.relative(base, f).split(path.sep).join('/')), cut: r.cut });
      }
      return { ok: true, shots };
    } catch (err) {
      console.warn('[화면 점검] DevTools 방식 실패 → 캡처만:', err.message);
    } finally {
      b?.cleanup();
    }
  }
  // 예비: 예전 캡처 스크립트(수치 없음)
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'screenshot.mjs');
  for (const vp of views) {
    const out = `${outDir}/${stem}_${vp.key}.png`;
    const r = spawnSync(process.execPath, [script, file, path.join(base, out), String(vp.width), String(vp.mobile ? 2400 : 2400)], { timeout: 90000, encoding: 'utf8' });
    if (fs.existsSync(path.join(base, out))) shots.push({ key: vp.key, width: vp.width, rel: out, metrics: null });
    else console.warn('[화면 점검] 캡처 실패:', (r.stderr || '').slice(0, 200));
  }
  return { ok: shots.length > 0, shots, error: shots.length ? '' : '캡처 실패' };
}

// ── v1.5.1 색 차이 (OKLab 거리 ×100 — 대략 2 이하는 거의 같아 보이고, 15 이상이면 분명히 다른 색) ──
const toLin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
export function oklab(hexStr) {
  const m = String(hexStr || '').trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => toLin(parseInt(h.slice(i, i + 2), 16)));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return { L: 0.2104542553 * l + 0.793617785 * mm - 0.0040720468 * s, a: 1.9779984951 * l - 2.428592205 * mm + 0.4505937099 * s, b: 0.0259040371 * l + 0.7827717662 * mm - 0.808675766 * s };
}
export function colorDist(x, y) {
  const p = oklab(x), q = oklab(y);
  if (!p || !q) return null;
  return Math.round(Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b) * 1000) / 10;
}
// 캡처 결과(PC)에서 바탕색(면적 1등)과 포인트색(면적 1% 이상 중 가장 채도 높은 색)을 뽑는다
export function paletteOf(res) {
  const m = (res?.shots || []).find((s) => s.metrics?.colors?.length)?.metrics;
  if (!m) return null;
  const cs = m.colors;
  const chroma = (h) => { const o = oklab(h); return o ? Math.hypot(o.a, o.b) : 0; };
  const accent = cs.filter((c) => c.share >= 1 && c.hex !== cs[0].hex).sort((a, b) => chroma(b.hex) - chroma(a.hex))[0];
  return { bg: cs[0].hex, accent: accent?.hex || null, theme: m.theme || '', colors: cs };
}
// 두 팔레트가 얼마나 다른가: 바탕·포인트 거리 중 큰 쪽 (둘 중 하나라도 분명히 다르면 다른 스킨으로 본다)
export function paletteDiff(p, q) {
  if (!p || !q) return null;
  const bg = colorDist(p.bg, q.bg) ?? 0;
  const ac = p.accent && q.accent ? colorDist(p.accent, q.accent) ?? 0 : 0;
  return { bg, accent: ac, max: Math.max(bg, ac) };
}
export const SKIN_MIN_DIFF = 12; // 이보다 가까우면 '거의 같은 스킨'

// 수치 → 고칠 목록 (사람이 읽는 한국어 줄)
export function visualIssues(res) {
  const out = [];
  for (const s of res?.shots || []) {
    const m = s.metrics;
    if (!m) continue;
    const k = s.key;
    if (m.hscroll) out.push(`[${k}] 가로로 넘침: 페이지 폭 ${m.scrollWidth}px > 화면 ${m.width}px${m.outside.length ? ` — 밖으로 나간 요소: ${m.outside.map((o) => o.where).join(', ')}` : ''}`);
    for (const l of m.low.slice(0, 6)) out.push(`[${k}] 글자 대비 부족 ${l.ratio}:1 (기준 ${l.need}:1) "${l.text}" — 글자 ${l.fg} / 바탕 ${l.bg}, ${l.size}px, ${l.where}`);
    if (m.lowCount > 6) out.push(`[${k}] 대비 부족 ${m.lowCount - 6}곳 더`);
    for (const c of m.cut.slice(0, 4)) out.push(`[${k}] 글자가 잘림: ${c.where} "${c.text}"`);
    if (k === '모바일' && m.smallTapCount) out.push(`[${k}] 누르기 작은 단추 ${m.smallTapCount}개 (40px 미만): ${m.smallTap.slice(0, 4).map((t) => `${t.text || t.where} ${t.w}×${t.h}`).join(', ')}`);
    if (m.broken.length) out.push(`[${k}] 깨진 그림 ${m.broken.length}개: ${m.broken.slice(0, 3).join(', ')}`);
    if (m.tiny) out.push(`[${k}] 12px보다 작은 글자 ${m.tiny}곳`);
    if (s.cut) out.push(`[${k}] 페이지가 너무 길어 끝까지 찍지 못했습니다 (앞 ${(s.slices?.length || 0) + 1}장만)`);
  }
  const pc = res?.shots?.find((s) => s.metrics)?.metrics;
  if (pc && pc.fonts.length > 4) out.push(`글꼴이 ${pc.fonts.length}종 쓰였습니다 (${pc.fonts.slice(0, 6).join(', ')}) — 2~3종으로 줄이면 정돈되고 빨라집니다`);
  return out;
}

// 결과 꼬리말 한 줄
export function visualLine(before, after) {
  const count = (r) => {
    let low = 0, h = 0, tap = 0, cut = 0, known = false;
    for (const s of r?.shots || []) if (s.metrics) { known = true; low += s.metrics.lowCount; h += s.metrics.hscroll ? 1 : 0; tap += s.key === '모바일' ? s.metrics.smallTapCount : 0; cut += s.metrics.cut.length; }
    return known ? { low, h, tap, cut } : null;
  };
  const a = count(after), b = count(before);
  if (!after?.shots?.length) return '화면 점검: 캡처하지 못함';
  if (!a) return `화면 점검(서버): PC·모바일 캡처 ${after.shots.length}장 (수치는 재지 못함)`;
  const fmt = (x) => `대비 부족 ${x.low} · 가로 넘침 ${x.h} · 잘린 글자 ${x.cut} · 작은 단추 ${x.tap}`;
  return `화면 점검(서버): ${b && b !== a ? `${fmt(b)} → ` : ''}${fmt(a)}`;
}
