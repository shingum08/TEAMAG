// 근거 위치 자동 대조 (AI 사용량 0)
// 검토 보고서에 적힌 `파일:줄`, `파일`, `함수()` 가 실제 소스에 있는지 확인한다.
// 없는 위치를 지어낸 근거는 검토 보고서에서 가장 치명적인 오류라, 숫자 검증처럼 프로그램으로 잡는다.
import fs from 'node:fs';
import path from 'node:path';

const TEXT = /\.(m?js|cjs|jsx|tsx?|vue|html?|css|json|md|txt|py|java|kt|swift|go|rs|rb|php|cs|sh|ya?ml|toml|xml|sql)$/i;
const SKIP = /(^|[\\/])(node_modules|\.git|outputs|uploads|shots)([\\/]|$)/;
const MAX_FILES = 3000;
const MAX_BYTES = 40 * 1024 * 1024;

// 방 폴더에서 원본 파일들을 모은다 (work/src_* 와 방 안의 코드·문서, 단 산출물·첨부·작업 노트는 뺀다)
function sourceFiles(base) {
  const out = [];
  let bytes = 0;
  const walk = (dir, depth) => {
    if (depth > 8 || out.length >= MAX_FILES) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(base, abs).replace(/\\/g, '/');
      if (SKIP.test(rel)) continue;
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (TEXT.test(e.name) && !/^work\/(노트|근거|검토|평가|목차)_/.test(rel)) {
        let size = 0;
        try { size = fs.statSync(abs).size; } catch { continue; }
        if (bytes + size > MAX_BYTES) continue;
        bytes += size;
        out.push({ rel, abs, size });
      }
    }
  };
  walk(base, 0);
  return out;
}

// 보고서에서 근거 위치를 뽑는다
export function extractRefs(text) {
  const t = String(text || '');
  const refs = new Map();
  const add = (key, ref) => { if (!refs.has(key) && refs.size < 80) refs.set(key, ref); };
  // 파일:줄 또는 파일:줄-줄 (경로 포함 가능)
  // 파일:줄 / 파일 L줄 / 파일 123줄·123행 / 파일 123~130줄 (백틱 허용)
  const EXT = '(?:m?js|cjs|jsx|tsx?|vue|html?|css|json|py|md|txt|ya?ml|toml|xml|sql|go|rs|java|kt|php|rb|cs|sh)';
  const lineRe = new RegExp(`([\\w가-힣./-]+\\.${EXT})\`?(?:\\s*(?::|#L|L)\\s*(\\d{1,6})(?:\\s*[-~–]\\s*(\\d{1,6}))?|\\s+(\\d{1,6})(?:\\s*[-~–·,]\\s*(\\d{1,6}))?\\s*(?:줄|행|번째 줄))`, 'g');
  for (const m of t.matchAll(lineRe)) {
    const line = Number(m[2] || m[4]);
    const end = Number(m[3] || m[5]) || line;
    add(`${m[1]}:${line}`, { kind: 'line', file: m[1], line: Math.max(line, end), raw: m[0] });
  }
  // 함수(줄): takeQuota(3764) — 이름이 있는지만 본다
  for (const m of t.matchAll(/`?([A-Za-z_$][\w$]{2,60})\((\d{2,6})\)/g)) add(`fn:${m[1]}`, { kind: 'fn', name: m[1], raw: m[0], strong: true });
  // 백틱 안의 함수 호출 이름: `generateSolo()` `pitchCands(`
  for (const m of t.matchAll(/`([A-Za-z_$][\w$]{2,60})\s*\(\)?`/g)) add(`fn:${m[1]}`, { kind: 'fn', name: m[1], raw: m[0] });
  // 백틱 안의 파일 경로: `_worker.js` `app/index.html`
  for (const m of t.matchAll(/`([\w가-힣./-]+\.(?:m?js|jsx|tsx?|html?|css|json|py|md|txt))`/g)) if (!refs.has(`${m[1]}:`)) add(`file:${m[1]}`, { kind: 'file', file: m[1], raw: m[0] });
  return [...refs.values()];
}

export function verifyRefs(base, text) {
  const refs = extractRefs(text);
  if (!refs.length) return { total: 0, ok: [], missing: [] };
  const files = sourceFiles(base);
  if (!files.length) return { total: 0, ok: [], missing: [] };
  const byTail = (f) => {
    const want = f.replace(/^\.?\//, '').toLowerCase();
    return files.filter((x) => x.rel.toLowerCase() === want || x.rel.toLowerCase().endsWith(`/${want}`));
  };
  const lineCount = new Map();
  const lines = (f) => {
    if (!lineCount.has(f.abs)) {
      try { lineCount.set(f.abs, fs.readFileSync(f.abs, 'utf8').split('\n').length); } catch { lineCount.set(f.abs, 0); }
    }
    return lineCount.get(f.abs);
  };
  let corpus = null;
  const hasName = (name) => {
    if (corpus == null) {
      corpus = files.map((f) => { try { return fs.readFileSync(f.abs, 'utf8'); } catch { return ''; } });
    }
    const re = new RegExp(`(^|[^\\w$])${name.replace(/[$]/g, '\\$')}([^\\w$]|$)`);
    return corpus.some((c) => re.test(c));
  };
  const ok = [];
  const missing = [];
  for (const r of refs) {
    if (r.kind === 'fn') {
      (hasName(r.name) ? ok : missing).push({ ...r, why: '소스에서 이 이름을 찾을 수 없음' });
      continue;
    }
    const cands = byTail(r.file);
    if (!cands.length) {
      missing.push({ ...r, why: '이 파일이 소스에 없음' });
      continue;
    }
    if (r.kind === 'line' && !cands.some((f) => r.line <= lines(f))) {
      missing.push({ ...r, why: `줄 번호가 파일 길이(${lines(cands[0])}줄)를 넘음` });
      continue;
    }
    ok.push(r);
  }
  return { total: refs.length, ok, missing };
}

// 줄 번호를 단 근거와 '함수(줄)'만 보완 사유로 센다. 줄 없는 파일 이름·함수 이름은 새로 만들자는 제안일 수 있어 참고로만 둔다.
const strongMissing = (v) => (v?.missing || []).filter((r) => r.kind === 'line' || r.strong);
export const needsRefFix = (v) => strongMissing(v).length > 0;
export const refLine = (v) => (v && v.total ? `근거 위치 ${v.total}개 중 ${v.ok.length}개 확인${v.missing.length ? `, ${v.missing.length}개는 소스에서 못 찾음` : ''}` : '');
export function refFeedback(v) {
  if (!needsRefFix(v)) return [];
  return [
    '',
    '소스에서 찾을 수 없는 근거 위치 (지어낸 근거는 치명적이다):',
    ...strongMissing(v).slice(0, 10).map((r) => `- ${r.raw} — ${r.why}`),
    'Grep으로 실제 위치를 찾아 고치거나, 찾을 수 없으면 그 근거를 빼고 "확인 못 함"으로 표시한다.',
  ];
}
