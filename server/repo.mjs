// GitHub 원본 저장소로 일하기 (v1.1) — 메시지에 GitHub 주소가 있으면 서버가 받아(git clone, 얕게) zip처럼 목차·공용 자료를 만든다.
// 배포용 압축본 대신 원본(작업 규칙 문서·실제 파일)을 근거로 쓰고, 팀원이 고친 내용은 patch 파일로 돌려준다.
// 지금은 공개 저장소만(로그인 없이 받음). 비공개는 나중에 이 PC의 Git 로그인으로 넓힌다.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { outlineFromFiles, SKIP_DIR } from './unzip.mjs';

const URL_RE = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/tree\/([A-Za-z0-9_./-]+?))?\/?(?=$|[\s)>\]"'`,])/g;
const MAX_FILES = 4000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const RULE_FILES = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md', 'CONTRIBUTING.md', 'README.md'];

export function findRepoUrls(text) {
  const out = [];
  for (const m of String(text || '').matchAll(URL_RE)) {
    let [, owner, name, branch] = m;
    if (['orgs', 'settings', 'features', 'topics', 'marketplace'].includes(owner)) continue;
    name = name.replace(/\.+$/, '');
    if (!name) continue;
    if (!out.some((r) => r.owner === owner && r.name === name)) out.push({ owner, name, branch: branch || '', url: `https://github.com/${owner}/${name}` });
  }
  return out.slice(0, 2);
}

const git = (args, opts = {}) => spawnSync('git', args, { encoding: 'utf8', timeout: opts.timeout || 120000, cwd: opts.cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' } });

function walk(dirAbs, rel = '', out = []) {
  for (const e of fs.readdirSync(path.join(dirAbs, rel), { withFileTypes: true })) {
    if (out.length >= MAX_FILES) break;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP_DIR.test(`${r}/`)) walk(dirAbs, r, out); continue; }
    if (!e.isFile()) continue;
    const st = fs.statSync(path.join(dirAbs, r));
    if (st.size > MAX_FILE_BYTES) { out.push({ rel: r, size: st.size, data: Buffer.alloc(0) }); continue; }
    out.push({ rel: r, size: st.size, data: fs.readFileSync(path.join(dirAbs, r)) });
  }
  return out;
}

// 받기 → { dir, outline, digests, repo } (이미 받았으면 그대로 다시 씀 — 팀원이 고친 내용을 지우지 않는다)
export function ensureRepo(base, r) {
  const tag = `${r.owner}_${r.name}`.replace(/[^\w.-]+/g, '_').slice(0, 60);
  const dirRel = `work/repo_${tag}`;
  const dirAbs = path.join(base, dirRel);
  const outlineRel = `work/목차_${tag}.md`;
  const digestsOf = () => fs.readdirSync(path.join(base, 'work')).filter((n) => n.startsWith('자료_') && n.endsWith(`_${tag}.md`)).map((n) => `work/${n}`);
  if (fs.existsSync(path.join(dirAbs, '.git')) && fs.existsSync(path.join(base, outlineRel))) return { dir: dirRel, outline: outlineRel, digests: digestsOf(), repo: { ...r, reused: true } };
  fs.mkdirSync(path.join(base, 'work'), { recursive: true });
  if (fs.existsSync(dirAbs)) fs.rmSync(dirAbs, { recursive: true, force: true });
  const args = ['clone', '--depth', '1', ...(r.branch ? ['--branch', r.branch] : []), `${r.url}.git`, dirAbs];
  const res = git(args);
  if (res.status !== 0) {
    const err = String(res.stderr || res.error?.message || '');
    const why = /not found|Authentication|could not read Username|terminal prompts disabled|403/i.test(err) ? '공개 저장소가 아니거나 주소가 틀렸습니다 (지금은 공개 저장소만 받을 수 있습니다)' : /not recognized|ENOENT/.test(err) ? '이 PC에 Git이 없습니다 (winget install --id Git.Git -e)' : err.trim().split('\n').pop()?.slice(0, 200) || '받지 못함';
    throw new Error(`${r.owner}/${r.name}: ${why}`);
  }
  const commit = String(git(['rev-parse', '--short', 'HEAD'], { cwd: dirAbs }).stdout || '').trim();
  const files = walk(dirAbs);
  const z = outlineFromFiles(base, dirRel, files, { title: `${r.owner}/${r.name}${r.branch ? ` (${r.branch})` : ''} @ ${commit}`, tag, outlineRel, how: `서버가 GitHub 원본을 받아(git clone) — 고칠 때는 이 안의 실제 파일을 Edit로 고친다 —` });
  // 작업 규칙 문서(AGENTS.md 등)는 모든 팀원이 먼저 본다: 자료_작업규칙_*.md
  const rules = [];
  for (const name of RULE_FILES) {
    const f = path.join(dirAbs, name);
    if (!fs.existsSync(f)) continue;
    const t = fs.readFileSync(f, 'utf8');
    rules.push(`## ${name}\n${t.length > 14000 ? `${t.slice(0, 14000)}\n…(이후 생략 — 원본 ${dirRel}/${name})` : t}`);
    if (name === 'README.md' && rules.length > 1) break;
  }
  if (rules.length) {
    const rel = `work/자료_작업규칙_${tag}.md`;
    fs.writeFileSync(path.join(base, rel), `# 작업 규칙: ${r.owner}/${r.name}\n\n이 저장소의 규칙이다. 결과물·수정은 이 규칙을 따른다.\n\n${rules.join('\n\n')}\n`, 'utf8');
    z.digests = [rel, ...z.digests.filter((d) => d !== rel)];
  }
  return { ...z, repo: { ...r, commit } };
}

// 팀원이 원본을 고쳤으면 patch 파일로 만든다 → [{ rel, files }]
export function repoPatches(base, stamp) {
  const work = path.join(base, 'work');
  if (!fs.existsSync(work)) return [];
  const out = [];
  for (const d of fs.readdirSync(work)) {
    if (!d.startsWith('repo_') || !fs.existsSync(path.join(work, d, '.git'))) continue;
    const cwd = path.join(work, d);
    git(['add', '-N', '.'], { cwd, timeout: 30000 }); // 새 파일도 diff에 나오게
    const names = String(git(['diff', '--name-only'], { cwd, timeout: 30000 }).stdout || '').trim().split('\n').filter(Boolean);
    if (!names.length) continue;
    const diff = String(git(['diff', '--no-color'], { cwd, timeout: 60000 }).stdout || '');
    const sig = `${names.length}:${diff.length}`;
    const mark = path.join(work, `.patch_${d}`);
    if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === sig) continue; // 지난번과 같으면 다시 안 만듦
    fs.writeFileSync(mark, sig, 'utf8');
    const rel = `outputs/변경_${d.replace(/^repo_/, '')}_${stamp}.patch`;
    fs.mkdirSync(path.join(base, 'outputs'), { recursive: true });
    fs.writeFileSync(path.join(base, rel), diff, 'utf8');
    out.push({ rel, files: names });
  }
  return out;
}
