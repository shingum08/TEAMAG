#!/usr/bin/env node
// TEAMAG 플러그인 MCP 서버 (Claude Code가 실행). 외부 패키지 없이 node 기본 모듈만 쓴다.
// AI를 부르지 않는다: zip 풀기·원본 발췌·설정 파일·줄 범위·반대 증거·근거 대조·팀 안내·취향 기록.
// 사용량을 아끼는 핵심: 팀원이 원본을 돌아다니며 읽는 대신, 이 도구가 필요한 곳만 모아 준다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ensureUnzipped } from './lib/unzip.mjs';
import { verifyRefs, refLine, refFeedback } from './lib/refs.mjs';
import { grepExcerpts, configPack, fetchRanges, counterNames, unseenNames, codeMap } from './lib/evidence.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.join(HERE, '..', 'library');
const TASTE_HOME = path.join(os.homedir(), '.teamag', '취향');
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(HERE, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch { return '0.0.0'; } })();

const cap = (t, n) => (String(t).length > n ? `${String(t).slice(0, n)}\n…(이후 생략)` : String(t));
const rootOf = (a) => path.resolve(a.root || process.env.CLAUDE_PROJECT_DIR || process.cwd());
const relTo = (root, p) => (path.isAbsolute(p) ? path.relative(root, p) : p).replace(/\\/g, '/');
const today = () => new Date().toISOString().slice(0, 10);

// ---------- 안내 문서 (library) ----------
function listDocs() {
  const out = [];
  const walk = (d, rel = '') => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (/\.(md|json)$/.test(e.name)) out.push(r);
    }
  };
  try { walk(LIB); } catch {}
  return out;
}
function tasteText(field) {
  const parts = [];
  const shared = path.join(LIB, '취향', field);
  if (fs.existsSync(shared)) {
    for (const f of fs.readdirSync(shared).filter((n) => n.endsWith('.md') && !n.startsWith('00_')).sort()) {
      parts.push(`## 레퍼런스: ${f.replace(/\.md$/, '')}\n${cap(fs.readFileSync(path.join(shared, f), 'utf8'), 3000)}`);
    }
  }
  const mine = path.join(TASTE_HOME, `${field}.md`);
  if (fs.existsSync(mine)) {
    const lines = fs.readFileSync(mine, 'utf8').split('\n').filter((l) => l.startsWith('- '));
    parts.unshift(`## 이 사용자가 직접 고른 것 (최근 ${Math.min(30, lines.length)}개 — 레퍼런스보다 우선)\n${lines.slice(-30).join('\n')}`);
  }
  return parts.length
    ? `# ${field} 취향\n여러 레퍼런스 중 이 일에 맞는 것을 고르고, 사용자가 직접 고른 기록이 있으면 그것을 우선한다. 하나를 그대로 베끼지 않는다.\n\n${parts.join('\n\n')}`
    : `# ${field} 취향\n아직 모인 취향이 없다. 결과물을 보여 준 뒤 사용자가 고르거나 좋다고 하면 taste_add로 기록한다.`;
}

const TOOLS = [
  {
    name: 'unzip',
    description: 'zip 첨부를 풀고 파일 목차(크기·줄 수·함수 위치)와 공용 자료(화면 문구·약관·요금)를 만든다. 검토는 이 목차를 보고 팀원별 관점과 키워드를 정하는 데서 시작한다.',
    inputSchema: { type: 'object', properties: { zip: { type: 'string', description: 'zip 파일 경로 (절대 경로 또는 root 기준)' }, root: { type: 'string', description: '작업 폴더 (절대 경로). 비우면 현재 프로젝트' } }, required: ['zip'] },
    run(a) {
      let root = rootOf(a);
      let rel = relTo(root, a.zip);
      if (rel.startsWith('..')) { root = path.dirname(path.resolve(a.zip)); rel = path.basename(a.zip); }
      const z = ensureUnzipped(root, rel);
      if (!z) return `zip을 찾지 못했습니다: ${a.zip}`;
      const outline = fs.readFileSync(path.join(root, z.outline), 'utf8');
      return [`root: ${root}`, `dir: ${z.dir}`, `공용 자료: ${z.digests.join(', ') || '없음'} (Read로 열 수 있다)`, '', cap(outline, 9000)].join('\n');
    },
  },
  {
    name: 'pack',
    description: '팀원 한 명에게 줄 자료 묶음: 키워드가 나오는 원본을 줄 번호와 함께 발췌한다. configs=true면 _headers·_redirects·wrangler.toml 같은 배포·보안 설정 파일을 통째로 붙인다(코드·보안·개인정보 담당). 팀원에게는 원본 대신 이 묶음을 준다.',
    inputSchema: { type: 'object', properties: { dir: { type: 'string', description: '원본 폴더 (unzip의 dir, 또는 검토할 폴더)' }, keywords: { type: 'array', items: { type: 'string' }, description: '찾을 말 4~12개 (함수·변수·화면 문구)' }, configs: { type: 'boolean' }, max_chars: { type: 'number' }, root: { type: 'string' } }, required: ['dir', 'keywords'] },
    run(a) {
      const root = rootOf(a);
      const dir = relTo(root, a.dir);
      const ex = grepExcerpts(root, dir, a.keywords || [], { maxChars: Math.min(30000, a.max_chars || 20000) });
      const cf = a.configs ? configPack(root, dir) : '';
      return [cf ? `## 배포·보안 설정 파일 (통째로)\n${cf}` : '', ex ? `## 원본 발췌 (줄 번호는 원본 그대로)\n${ex}` : '키워드로 찾은 곳이 없습니다. 다른 말로 다시 찾으세요.'].filter(Boolean).join('\n\n');
    },
  },
  {
    name: 'map',
    description: '코드 지도: 파일마다 함수·클래스 정의와 그 이름이 코드 전체에서 몇 곳에서 쓰이는지를 중요한 순서로 보여 준다 (Repomix --compress·Aider 저장소 지도 방식). keywords를 주면 관련 정의를 앞에 둔다. 검토 계획을 세우거나 팀원 키워드를 고를 때 쓴다.',
    inputSchema: { type: 'object', properties: { dir: { type: 'string' }, keywords: { type: 'array', items: { type: 'string' } }, root: { type: 'string' } }, required: ['dir'] },
    run(a) { const root = rootOf(a); return codeMap(root, relTo(root, a.dir), { keywords: a.keywords || [], maxDefs: 50, maxChars: 5000 }) || '정의를 찾지 못했습니다.'; },
  },
  {
    name: 'fetch',
    description: '"파일:시작줄-끝줄" 범위의 원본을 그대로 꺼낸다 (최대 80줄씩). 자료 묶음에 없던 곳을 확인할 때.',
    inputSchema: { type: 'object', properties: { dir: { type: 'string' }, ranges: { type: 'array', items: { type: 'string' }, description: '예: app/_worker.js:120-160' }, root: { type: 'string' } }, required: ['dir', 'ranges'] },
    run(a) { const root = rootOf(a); return fetchRanges(root, relTo(root, a.dir), a.ranges || []) || '해당 범위를 찾지 못했습니다.'; },
  },
  {
    name: 'counter',
    description: '보고서의 "확인 못 한 것"에 백틱으로 적힌 이름을 원본에서 찾아, 이미 처리하는 코드가 있는지 반대 증거를 준다. 보고서를 내기 전에 한 번 부른다. 오답(이미 있는데 없다고 쓰는 것)을 줄인다.',
    inputSchema: { type: 'object', properties: { dir: { type: 'string' }, report: { type: 'string' }, pack: { type: 'string', description: '이미 받은 자료 묶음 (중복 제외용, 선택)' }, root: { type: 'string' } }, required: ['dir', 'report'] },
    run(a) {
      const root = rootOf(a);
      const dir = relTo(root, a.dir);
      const names = unseenNames(root, dir, counterNames(a.report), a.pack || '');
      if (!names.length) return '더 찾아볼 이름이 없습니다.';
      const ex = grepExcerpts(root, dir, names, { maxChars: 8000, perKw: 2, around: 4, skipText: a.pack || '' });
      return ex ? `찾은 이름: ${names.join(', ')}\n이미 처리하는 코드가 있으면 그 항목을 고치거나 뺀다.\n\n${ex}` : `원본에서 새로 찾은 곳이 없습니다 (${names.join(', ')}).`;
    },
  },
  {
    name: 'verify',
    description: '보고서에 적은 근거 위치(파일:줄, 함수 이름)가 원본에 실제로 있는지 대조한다. 못 찾은 근거는 고치거나 "확인 못 함"으로 바꾼다.',
    inputSchema: { type: 'object', properties: { report: { type: 'string' }, root: { type: 'string' } }, required: ['report'] },
    run(a) { const v = verifyRefs(rootOf(a), a.report); return [refLine(v) || '확인할 근거 위치가 없습니다.', ...refFeedback(v)].join('\n'); },
  },
  {
    name: 'guide',
    description: 'TEAMAG 안내 문서를 읽는다. topic 없이 부르면 목록. 예: "craft/검토_원칙.md", "design/제품UI_원칙.md", "팀.json", "취향:디자인"(공용 레퍼런스 + 이 사용자가 고른 기록).',
    inputSchema: { type: 'object', properties: { topic: { type: 'string' } } },
    run(a) {
      const t = String(a.topic || '').trim();
      if (!t) return `# TEAMAG 안내 문서 (v${VERSION})\n${listDocs().map((d) => `- ${d}`).join('\n')}\n- 취향:<분야> (디자인·마케팅·기획·개발·법률·언어·음악)`;
      if (/^취향\s*[:：]/.test(t)) return tasteText(t.replace(/^취향\s*[:：]\s*/, '').trim() || '디자인');
      const want = t.replace(/^library\//, '').replace(/\\/g, '/');
      const hit = listDocs().find((d) => d === want || d.endsWith(`/${want}`) || d.replace(/\.md$/, '').endsWith(want));
      return hit ? cap(fs.readFileSync(path.join(LIB, hit), 'utf8'), 14000) : `문서를 찾지 못했습니다: ${t}. topic 없이 부르면 목록이 나옵니다.`;
    },
  },
  {
    name: 'taste_add',
    description: '사용자가 고르거나 좋다고 한 결과물의 특징을 취향 기록에 한 줄 쌓는다 (이 PC의 ~/.teamag/취향). 덮어쓰지 않고 계속 모은다. 무엇이 좋았는지 구체적으로 (색·글꼴·구성·말투 등).',
    inputSchema: { type: 'object', properties: { field: { type: 'string', description: '디자인·마케팅·기획·개발·법률·언어·음악 중 하나' }, text: { type: 'string', description: '좋았던 점 한두 문장' }, source: { type: 'string', description: '결과물 파일 이름 등 (선택)' } }, required: ['field', 'text'] },
    run(a) {
      fs.mkdirSync(TASTE_HOME, { recursive: true });
      const file = path.join(TASTE_HOME, `${String(a.field).replace(/[\\/:*?"<>|]/g, '')}.md`);
      if (!fs.existsSync(file)) fs.writeFileSync(file, `# ${a.field} 취향 기록 (이 PC의 사용자가 고른 것)\n\n`, 'utf8');
      fs.appendFileSync(file, `- ${today()} ${String(a.text).replace(/\s+/g, ' ').trim()}${a.source ? ` (${a.source})` : ''}\n`, 'utf8');
      return `기록했습니다: ${file}`;
    },
  },
];

// ---------- MCP (JSON-RPC over stdio, 줄 단위) ----------
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;
  if (id === undefined || id === null) return; // 알림
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  try {
    if (method === 'initialize') return reply({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'teamag', version: VERSION } });
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: TOOLS.map(({ run, ...t }) => t) });
    if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return reply({ content: [{ type: 'text', text: `없는 도구: ${params?.name}` }], isError: true });
      try { return reply({ content: [{ type: 'text', text: String(tool.run(params.arguments || {})) }] }); }
      catch (err) { return reply({ content: [{ type: 'text', text: `오류: ${err.message}` }], isError: true }); }
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `지원하지 않는 요청: ${method}` } });
  } catch (err) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: err.message } });
  }
});
