// 개발 결과물 자동 실행 검사.
// 팀원이 쓴 코드를 "실행"하지는 않는다 (사용자 승인 없이 남이 쓴 코드를 돌리지 않기 위해).
// 대신 실행 없이 확인할 수 있는 것만 본다:
//   - .js/.mjs/.cjs: node --check (문법만 검사, 실행하지 않음)
//   - .json: 형식
//   - .html: 안쪽 <script> 문법 + 같은 폴더 안 파일 링크(src/href)가 실제로 있는지
//   - .py: 문법 (ast.parse, 실행하지 않음. 파이썬이 없으면 건너뜀)
//   - 작업 기록에 테스트 실행 명령이 있었는가 (npm test, node --test, pytest 등)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CODE_RE = /\.(m?js|cjs|json|html?|py)$/i;
const TEST_CMD_RE = /\b(npm\s+(run\s+)?test|npx\s+(jest|vitest|mocha)|node\s+--test|pytest|python3?\s+-m\s+(pytest|unittest)|jest|vitest|mocha|go\s+test|cargo\s+test)\b/i;

const clip = (s, n = 240) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

function nodeCheck(file) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (r.error) return null; // 검사 자체를 못 함 → 판단하지 않음
  if (r.status === 0) return '';
  // 첫 줄(파일 경로)보다 오류 문장이 중요하다
  const lines = String(r.stderr || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const msg = lines.find((l) => /Error/.test(l)) || lines[0] || '문법 오류';
  const where = lines.find((l) => /:\d+$/.test(l)) || '';
  return clip(`${msg}${where ? ` (${path.basename(where)})` : ''}`);
}

function pyCheck(file) {
  for (const bin of ['python', 'python3', 'py']) {
    const r = spawnSync(bin, ['-c', 'import ast,sys;ast.parse(open(sys.argv[1],encoding="utf-8").read())', file], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (r.error) continue;
    if (r.status === 0) return '';
    const lines = String(r.stderr || '').trim().split('\n');
    return clip(lines.slice(-2).join(' '));
  }
  return null;
}

function htmlChecks(abs, src) {
  const problems = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teamag-chk-'));
  try {
    let i = 0;
    for (const m of src.matchAll(/<script(?![^>]*\bsrc\s*=)([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const attrs = m[1] || '';
      const type = (attrs.match(/type\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || '';
      if (type && !/^(module|text\/javascript|application\/javascript)$/i.test(type)) continue; // JSON·템플릿 등
      if (!m[2].trim()) continue;
      const f = path.join(tmp, `s${i++}.${/module/i.test(type) ? 'mjs' : 'cjs'}`);
      fs.writeFileSync(f, m[2]);
      const err = nodeCheck(f);
      if (err) problems.push(`스크립트 ${i}번째: ${err}`);
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  const dir = path.dirname(abs);
  const missing = [];
  for (const m of src.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#?]+)[^"']*["']/gi)) {
    const ref = m[1].trim();
    if (!ref || /^(https?:|data:|mailto:|tel:|javascript:|\/\/|#|\{|\$)/i.test(ref) || ref.startsWith('/')) continue;
    let p;
    try { p = path.resolve(dir, decodeURIComponent(ref)); } catch { continue; }
    if (!fs.existsSync(p)) missing.push(ref);
  }
  if (missing.length) problems.push(`없는 파일을 가리키는 링크: ${[...new Set(missing)].slice(0, 4).join(', ')}`);
  return problems.join(' / ');
}

/**
 * @param {string} base 작업 폴더
 * @param {{path:string}[]} files 이번 작업이 만들거나 바꾼 파일
 * @param {{text:string}[]} activity 작업 기록 (도구 사용 한 줄씩)
 */
export function codeChecks(base, files, activity = []) {
  const results = [];
  for (const f of files) {
    if (!CODE_RE.test(f.path) || results.length >= 30) continue;
    const abs = path.join(base, f.path);
    let src;
    try {
      if (fs.statSync(abs).size > 2_000_000) continue;
      src = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    let err = null;
    if (/\.json$/i.test(f.path)) {
      try { JSON.parse(src); err = ''; } catch (e) { err = clip(e.message); }
    } else if (/\.(m?js|cjs)$/i.test(f.path)) err = nodeCheck(abs);
    else if (/\.html?$/i.test(f.path)) err = htmlChecks(abs, src);
    else if (/\.py$/i.test(f.path)) err = pyCheck(abs);
    if (err === null) continue;
    results.push({ path: f.path, ok: !err, msg: err });
  }
  const tests = [...new Set(activity.map((a) => String(a?.text || '')).filter((t) => /^명령 실행:/.test(t) && TEST_CMD_RE.test(t)).map((t) => clip(t.replace(/^명령 실행:\s*/, ''), 60)))];
  return { results, failed: results.filter((r) => !r.ok), tests };
}

export const needsCodeFix = (c) => Boolean(c?.failed?.length);

export function codeLine(c) {
  if (!c) return '';
  const parts = [];
  if (c.results.length) parts.push(c.failed.length ? `코드 파일 ${c.results.length}개 중 ${c.failed.length}개 문제 (${c.failed.map((f) => `${path.basename(f.path)}: ${f.msg}`).join(' / ')})` : `코드 파일 ${c.results.length}개 문법·링크 이상 없음`);
  parts.push(c.tests.length ? `테스트 실행 기록 있음 (${c.tests.slice(0, 2).join(', ')})` : '테스트 실행 기록 없음');
  return `실행 검사: ${parts.join(' · ')}`;
}

export function codeFeedback(c) {
  const out = [];
  if (c?.failed?.length) {
    out.push('', '자동 실행 검사에서 문제가 나온 파일:', ...c.failed.map((f) => `- ${f.path}: ${f.msg}`), '원인을 고친 뒤 직접 다시 실행해 확인한다.');
  }
  if (c && !c.tests.length) out.push('', '작업 기록에 테스트를 실행한 흔적이 없다. 테스트가 있으면 직접 실행하고, 없으면 최소한의 테스트나 실행 예시를 만들어 돌린 뒤 명령과 결과를 보고한다.');
  return out;
}
