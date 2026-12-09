// 검토 근거 모으기 (AI 사용 0): 원본 발췌·설정 파일·줄 범위·반대 증거.
// TEAMAG 서버(검토 파이프라인)와 Claude Code 플러그인의 MCP 서버가 함께 쓴다. node 기본 모듈만 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_NAME, isTextFile } from './unzip.mjs';

export function insideDir(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export const SRC_TEXT = /\.(m?js|cjs|jsx|tsx?|vue|svelte|html?|css|json|md|txt|py|java|kt|swift|go|rs|rb|php|cs|sh|ya?ml|toml|xml|sql)$/i;

// 원본에서 키워드가 나오는 곳을 줄 번호와 함께 발췌한다 (근거 위치를 그대로 인용할 수 있게)
export function grepExcerpts(base, dirRel, keywords, { maxChars = 22000, perKw = 6, around = 6, skipText = '' } = {}) {
  const root = path.join(base, dirRel);
  const files = [];
  const walk = (d, depth) => {
    if (depth > 8) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (SRC_TEXT.test(e.name) || isTextAt(abs)) files.push(abs);
    }
  };
  try { walk(root, 0); } catch { return ''; }
  const kws = [...new Set(keywords.map((k) => String(k).trim()).filter((k) => k.length >= 2))].slice(0, 12);
  if (!kws.length) return '';
  const cache = new Map();
  const linesOf = (f) => {
    if (!cache.has(f)) { try { cache.set(f, fs.readFileSync(f, 'utf8').split('\n')); } catch { cache.set(f, []); } }
    return cache.get(f);
  };
  const out = [];
  let used = 0;
  const seen = new Set();
  for (const kw of kws) {
    const low = kw.toLowerCase();
    let hits = 0;
    for (const f of files) {
      if (hits >= perKw || used >= maxChars) break;
      const lines = linesOf(f);
      for (let i = 0; i < lines.length && hits < perKw && used < maxChars; i++) {
        if (!lines[i].toLowerCase().includes(low)) continue;
        if (skipText && lines[i].trim().length > 12 && lines[i].length <= 300 && skipText.includes(lines[i].trim())) continue; // 이미 준 곳은 건너뜀
        const rel = path.relative(base, f).replace(/\\/g, '/');
        const key = `${rel}:${Math.floor(i / (around * 2))}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const from = Math.max(0, i - around);
        const to = Math.min(lines.length, i + around + 1);
        const body = lines.slice(from, to).map((l, j) => {
          let t = l;
          if (t.length > 300) { const p = Math.max(0, t.toLowerCase().indexOf(low) - 120); t = `…${t.slice(p, p + 280)}…`; }
          return `${from + j + 1}| ${t}`;
        }).join('\n');
        const block = `### ${rel}:${from + 1}-${to} (찾은 말: ${kw})\n\`\`\`\n${body}\n\`\`\``;
        out.push(block);
        used += block.length;
        hits++;
        i += around;
      }
    }
  }
  return out.join('\n\n');
}

export function isTextAt(abs) {
  const rel = abs.replace(/\\/g, '/');
  if (CONFIG_NAME.test(rel)) return true;
  if (/\.[A-Za-z0-9]{1,6}$/.test(path.basename(abs))) return false;
  try { const st = fs.statSync(abs); return st.size <= 64 * 1024 && isTextFile(rel, fs.readFileSync(abs)); } catch { return false; }
}

// 배포·보안 설정 파일은 검색어와 상관없이 통째로 준다 (작아서 사용량 영향이 거의 없다)
export function configPack(base, dirRel, maxChars = 9000) {
  const root = path.join(base, dirRel);
  const found = [];
  const walk = (d, depth) => {
    if (depth > 6) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { if (!/^(node_modules|\.git|__MACOSX)$/.test(e.name)) walk(abs, depth + 1); }
      else if (CONFIG_NAME.test(abs.replace(/\\/g, '/')) && !/package\.json$/i.test(e.name)) found.push(abs);
    }
  };
  try { walk(root, 0); } catch { return ''; }
  const out = [];
  let used = 0;
  for (const abs of found.slice(0, 12)) {
    let t = '';
    try { t = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const lines = t.split('\n').slice(0, 120).map((l, i) => `${i + 1}| ${l.length > 300 ? `${l.slice(0, 300)}…` : l}`).join('\n');
    const block = `### ${path.relative(base, abs).replace(/\\/g, '/')} (설정 파일 전체)\n\`\`\`\n${lines}\n\`\`\``;
    if (used + block.length > maxChars) break;
    out.push(block);
    used += block.length;
  }
  return out.join('\n\n');
}

// 지정한 줄 범위를 그대로 꺼낸다: "파일:120-160"
export function fetchRanges(base, dirRel, specs, maxChars = 12000) {
  const out = [];
  let used = 0;
  for (const s of specs) {
    const m = String(s).match(/((?:[\w가-힣.-]+\/)*(?:_[\w.-]+|[\w가-힣.-]+\.[A-Za-z]{1,5}))\s*[:#L ]\s*(\d+)(?:\s*[-~–]\s*(\d+))?/);
    if (!m) continue;
    const want = m[1].replace(/^\.?\//, '');
    const cands = [path.join(base, want), path.join(base, dirRel, want)];
    let abs = cands.find((c) => insideDir(base, c) && fs.existsSync(c));
    if (!abs) {
      const tail = want.split('/').pop();
      const found = [];
      const walk = (d, depth) => { if (depth > 8 || found.length) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const a = path.join(d, e.name); if (e.isDirectory()) walk(a, depth + 1); else if (a.replace(/\\/g, '/').endsWith(want) || e.name === tail) found.push(a); } };
      try { walk(path.join(base, dirRel), 0); } catch {}
      abs = found[0];
    }
    if (!abs) continue;
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    const a = Math.max(1, Number(m[2]));
    const b = Math.min(lines.length, Math.max(a, Number(m[3] || a + 30), a) + 0);
    const body = lines.slice(a - 1, Math.min(b, a + 80)).map((l, j) => `${a + j}| ${l.length > 300 ? `${l.slice(0, 300)}…` : l}`).join('\n');
    const block = `### ${path.relative(base, abs).replace(/\\/g, '/')}:${a}-${Math.min(b, a + 80)}\n\`\`\`\n${body}\n\`\`\``;
    if (used + block.length > maxChars) break;
    out.push(block);
    used += block.length;
  }
  return out.join('\n\n');
}

// "확인 못 한 것" 절에 적힌 이름 중, 자료 묶음에 아직 없는 것 (서버가 원본에서 찾아 반대 증거로 준다)
export function counterNames(report) {
  const sec = String(report).split(/확인\s*못\s*한\s*것/).slice(1).join('\n').split(/\[추가 확인\]/)[0];
  const inline = [...String(report).matchAll(/^.*확인\s*못\s*함.*$/gm)].map((m) => m[0]).join('\n');
  const names = [...`${sec}\n${inline}`.matchAll(/`([A-Za-z_$][\w$.]{2,40})\(?\)?`/g)].map((m) => m[1].replace(/\.$/, ''));
  return [...new Set(names)].filter((n) => !/^(true|false|null|undefined|function|const|return)$/.test(n)).slice(0, 8);
}

// 원본에 나오는 횟수가 자료 묶음보다 많은 이름만 남긴다 (못 본 곳이 있을 때만 다시 부른다)
export function unseenNames(base, dirRel, names, pack) {
  if (!names.length) return [];
  const count = Object.fromEntries(names.map((n) => [n, 0]));
  const walk = (d, depth) => {
    if (depth > 8) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (SRC_TEXT.test(e.name) || isTextAt(abs)) {
        let t = '';
        try { t = fs.readFileSync(abs, 'utf8'); } catch { continue; }
        for (const n of names) if (t.includes(n)) count[n] += t.split(n).length - 1;
      }
    }
  };
  try { walk(path.join(base, dirRel), 0); } catch { return []; }
  return names.filter((n) => count[n] > String(pack).split(n).length - 1);
}

// 보고서에 붙은 [확인됨]/[확인 필요] 개수 (서버가 센 것)
export function statusLine(report) {
  const ok = (String(report).match(/\[확인됨\]/g) || []).length;
  const need = (String(report).match(/\[확인\s*필요\]/g) || []).length;
  return ok + need ? `항목 상태: 확인됨 ${ok} · 확인 필요 ${need}` : '';
}

// ---------- 코드 지도 (Repomix --compress·Aider 저장소 지도 방식, AI 사용 0) ----------
// 파일마다 함수·클래스 정의를 찾고, 코드 전체에서 몇 곳이 그 이름을 부르는지 세어 중요한 순서로 고른다.
// keywords를 주면 그 말과 관련된 정의를 앞에 둔다 (팀원 관점에 맞춘 지도).
// 빌드·압축된 파일(한 줄이 아주 긴 파일)도 정의 이름과 검색할 수 있는 코드 조각을 남긴다.
const DEF_RES = [
  [/(?:^|[\s;{}(,])(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]{2,})\s*\(([^)]{0,80})\)/g, 'function'],
  [/(?:^|[\s;{}(,])(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]{2,})\s*=\s*(?:async\s*)?(?:function\b[^(]*\(([^)]{0,80})\)|\(([^)]{0,80})\)\s*=>|([A-Za-z_$][\w$]*)\s*=>)/g, 'const'],
  [/(?:^|[\s;{}(,])(?:export\s+)?class\s+([A-Za-z_$][\w$]{2,})/g, 'class'],
  [/^\s*(?:async\s+)?def\s+([A-Za-z_][\w]{2,})\s*\(([^)]{0,80})\)/gm, 'def'],
];
const COMMON = /^(get|set|init|main|run|test|then|catch|render|update|handle|value|data|item|name|type|list|push|call|bind|apply|toString|default|constructor|function|return|length)$/i;
export function codeMap(base, dirRel, { keywords = [], maxDefs = 60, maxChars = 6000 } = {}) {
  const root = path.join(base, dirRel);
  const files = [];
  const walk = (d, depth) => {
    if (depth > 8) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { if (!/^(node_modules|\.git|__MACOSX|vendor|dist-cache)$/.test(e.name)) walk(abs, depth + 1); }
      else if (/\.(m?js|cjs|jsx|tsx?|html?|py|vue|svelte)$/i.test(e.name)) files.push(abs);
    }
  };
  try { walk(root, 0); } catch { return ''; }
  const texts = new Map();
  for (const f of files.slice(0, 400)) { try { const t = fs.readFileSync(f, 'utf8'); if (t.length < 3_000_000) texts.set(f, t); } catch {} }
  const defs = new Map(); // name → { file, line, sig }
  for (const [f, t] of texts) {
    const lineStarts = [0];
    for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) === 10) lineStarts.push(i + 1);
    const lineOf = (idx) => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1; } return lo + 1; };
    for (const [re, kind] of DEF_RES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(t))) {
        const name = m[1];
        if (COMMON.test(name) || defs.has(name)) continue;
        const args = (m[2] ?? m[3] ?? m[4] ?? '').replace(/\s+/g, ' ').trim();
        const sig = kind === 'class' ? `class ${name}` : `${kind === 'def' ? 'def' : 'function'} ${name}(${args.slice(0, 60)})`;
        defs.set(name, { file: path.relative(base, f).replace(/\\/g, '/'), line: lineOf(m.index + (m[0].length - m[0].trimStart().length)), sig });
        if (defs.size > 3000) break;
      }
    }
  }
  if (!defs.size) return '';
  // 참조 수: 정의 이름이 코드 전체에 나오는 횟수 - 1 (정의 자신)
  const names = [...defs.keys()];
  const refs = new Map(names.map((n) => [n, { count: 0, files: new Set() }]));
  const nameRe = new RegExp(`\\b(${names.map((n) => n.replace(/\$/g, '\\$')).join('|')})\\b`, 'g');
  for (const [f, t] of texts) {
    nameRe.lastIndex = 0;
    let m;
    const rel = path.relative(base, f).replace(/\\/g, '/');
    while ((m = nameRe.exec(t))) { const r = refs.get(m[1]); if (r) { r.count += 1; r.files.add(rel.split('/').pop()); } }
  }
  const kws = keywords.map((k) => String(k).toLowerCase()).filter((k) => k.length >= 2);
  const scored = names.map((n) => {
    const d = defs.get(n);
    const r = refs.get(n);
    const used = Math.max(0, r.count - 1);
    const hit = kws.some((k) => n.toLowerCase().includes(k) || d.file.toLowerCase().includes(k));
    return { n, d, used, files: [...r.files], score: Math.log2(2 + used) + (hit ? 6 : 0) };
  }).filter((x) => x.used > 0 || kws.some((k) => x.n.toLowerCase().includes(k))).sort((a, b) => b.score - a.score).slice(0, maxDefs);
  const out = [];
  let used = 0;
  for (const x of scored) {
    const line = `- ${x.d.file}:${x.d.line} \`${x.d.sig}\` — 참조 ${x.used}곳${x.files.length ? ` (${x.files.slice(0, 4).join(', ')}${x.files.length > 4 ? ' 외' : ''})` : ''}`;
    if (used + line.length > maxChars) break;
    out.push(line);
    used += line.length + 1;
  }
  return out.join('\n');
}
