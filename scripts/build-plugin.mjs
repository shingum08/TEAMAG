// TEAMAG → Claude Code 플러그인 만들기
// 실행: node scripts/build-plugin.mjs  → plugin/ 폴더와 .claude-plugin/marketplace.json 을 새로 만든다.
// 팀원(personas/*.md)·팀(_팀.json)·안내 문서(library)·근거 도구(server/*.mjs)는 TEAMAG 앱과 같은 원본을 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'plugin');
const SRC = path.join(ROOT, 'plugin-src');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version || '0.0.0';

const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
const mk = (p) => fs.mkdirSync(p, { recursive: true });
const write = (rel, text) => { const f = path.join(OUT, rel); mk(path.dirname(f)); fs.writeFileSync(f, text, 'utf8'); };
function copyDir(from, to, skip = () => false) {
  mk(to);
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip(e.name)) continue;
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b, skip); else fs.copyFileSync(a, b);
  }
}
function parse(text) {
  const t = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = t.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return { meta, body: (m ? m[2] : t).trim() };
}

rm(OUT);
mk(OUT);

// 1) 플러그인 정보 + MCP 서버
write('.claude-plugin/plugin.json', JSON.stringify({
  name: 'teamag',
  version: VERSION,
  description: '분야별 AI 전문가 팀 (기획·디자인·데이터·법률·마케팅·언어팀, 음악 전문가). 팀장 모드, 사용량을 아끼는 분야별 검토, 취향 기록.',
  author: { name: 'shingum08' },
  homepage: 'https://shingum08.github.io/TEAMAG/',
  repository: 'https://github.com/shingum08/TEAMAG',
}, null, 2) + '\n');
write('.mcp.json', JSON.stringify({ mcpServers: { teamag: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/mcp/server.mjs'] } } }, null, 2) + '\n');
mk(path.join(OUT, 'mcp', 'lib'));
fs.copyFileSync(path.join(SRC, 'mcp-server.mjs'), path.join(OUT, 'mcp', 'server.mjs'));
for (const f of ['unzip.mjs', 'refs.mjs', 'evidence.mjs']) fs.copyFileSync(path.join(ROOT, 'server', f), path.join(OUT, 'mcp', 'lib', f));
write('mcp/package.json', JSON.stringify({ type: 'module', private: true }, null, 2) + '\n');

// 2) 안내 문서 (제작자 개인 파일·TEAMAG 앱 전용 문서는 뺀다)
copyDir(path.join(ROOT, 'library'), path.join(OUT, 'library'), (n) => n === '사용자_취향.md' || n === 'product');
fs.copyFileSync(path.join(ROOT, 'personas', '_팀.json'), path.join(OUT, 'library', '팀.json'));

// 3) 팀원 → 서브에이전트
const teams = JSON.parse(fs.readFileSync(path.join(ROOT, 'personas', '_팀.json'), 'utf8')).teams;
const people = fs.readdirSync(path.join(ROOT, 'personas')).filter((f) => f.endsWith('.md') && !f.startsWith('_'))
  .map((f) => ({ file: f, ...parse(fs.readFileSync(path.join(ROOT, 'personas', f), 'utf8')) }))
  .map((p) => ({ ...p, id: p.meta.id, base: p.meta.base || p.meta.id }))
  // 영상 편집자는 TEAMAG 앱의 영상 도구(tools/video.mjs)가 있어야 일할 수 있어 플러그인에서는 뺀다
  .filter((p) => p.id && !['leader', 'operator', 'video_editor', 'solo'].includes(p.id));
const agentName = (id) => id.replace(/_/g, '-');
const teamOf = (p) => teams.find((t) => t.members.includes(p.id));
const CRAFT = { researcher: ['craft/리서치_원칙.md'], market: ['craft/리서치_원칙.md'], strategist: ['craft/기획_원칙.md'], bm: ['craft/BM_원칙.md'], marketing: ['craft/마케팅_원칙.md'], content: ['craft/콘텐츠_원칙.md'], developer: ['craft/개발_원칙.md'], designer: ['design/제품UI_원칙.md', 'design/AI티_피하기.md'] };
const TASTE = { design: '디자인', marketing: '마케팅', plan: '기획', data: '개발', legal: '법률', language: '언어' };
const COMMON = [
  '[TEAMAG 팀원 공통 규칙]',
  '- 너는 TEAMAG 팀의 전문가다. 팀장(메인 대화)이 맡긴 일만 하고, 결과를 팀장에게 돌려준다. 사용자와는 한국어로 쓴다.',
  '- 결론부터 쓴다. 모르는 것은 모른다고 쓰고, 숫자·사실·인용·조문을 지어내지 않는다. 조사한 사실에는 출처를, 추정에는 "추정"을 붙인다.',
  '- 현재 상황(가격·정책·서비스 기능·법령)은 웹으로 확인할 수 있으면 확인하고, 못 하면 "확인 필요"로 쓴다.',
  '- 큰 파일은 통째로 읽지 않는다. Grep으로 찾고 Read에 offset·limit을 붙여 필요한 곳만 본다. 팀장이 자료 묶음을 줬으면 그것으로 판단한다.',
  '- 서로 상관없는 검색·읽기는 한 번에 여러 개를 부른다. 단계 수가 곧 사용량이다.',
  '- 결과물은 outputs/ 에 알기 쉬운 한국어 이름으로, 중간 작업물은 work/ 에 저장한다. 답에는 요약(10줄 이내)과 파일 경로를 쓴다.',
  '- 파일 삭제, 메시지 발송, 외부 게시, 결제, 프로그램 설치처럼 되돌리기 어려운 일은 하지 말고 팀장에게 필요하다고 보고한다.',
  '- TEAMAG 안내 문서와 취향 기록은 teamag MCP 도구 guide로 읽는다 (topic 없이 부르면 목록).',
].join('\n');
mk(path.join(OUT, 'agents'));
for (const p of people) {
  const m = p.meta;
  const team = teamOf(p);
  const taste = p.id === 'musician' ? '음악' : TASTE[team?.id] || '';
  const craft = CRAFT[p.id] || CRAFT[p.base] || [];
  const body = p.body.replace(/library\/(?:[\w가-힣]+\/)?([\w가-힣.·-]+\.md)/g, 'teamag guide의 "$1"');
  const desc = `${m.name}${m.nick ? ` (${m.nick})` : ''}${team ? ` · ${team.name}` : ''} — ${m.role}. ${m.perspective ? m.perspective.split(/(?<=[.다])\s/)[0] : ''} TEAMAG 팀장이 이 분야 일을 맡기거나 검토시킬 때 쓴다.`.replace(/\s+/g, ' ').replace(/"/g, "'").slice(0, 600);
  const parts = [
    `---\nname: ${agentName(p.id)}\ndescription: "${desc}"\nmodel: sonnet\n---`,
    body,
    ['[나에 대해]', m.bio && `- 경력: ${m.bio}`, m.style && `- 일하는 방식: ${m.style}`, m.perspective && `- 관점: ${m.perspective} 같은 분야의 다른 팀원이 있어도 이 관점을 분명히 드러낸다.`, m.tone && `- 말투: ${m.tone} (보고서·문서 파일은 표준 업무 문체)`].filter(Boolean).join('\n'),
    craft.length ? `[내 분야의 기준]\n- 결과물을 만들기 전에 teamag guide로 ${craft.map((c) => `"${c}"`).join(', ')}를 읽고 그 기준과 골격을 따른다. 같은 대화에서 이미 읽었으면 다시 읽지 않는다.\n- 검토를 맡았으면 "craft/검토_원칙.md"를 따른다.` : '[내 분야의 기준]\n- 검토를 맡았으면 teamag guide의 "craft/검토_원칙.md"를 따른다.',
    taste ? `[취향]\n- 결과물을 만들기 전에 teamag guide로 "취향:${taste}"를 본다. 여러 레퍼런스 중 이 일에 맞는 것을 고르고, 사용자가 직접 고른 기록이 있으면 그것을 우선한다. 하나를 그대로 베끼지 않는다.` : '',
    COMMON,
  ].filter(Boolean);
  write(`agents/${agentName(p.id)}.md`, `${parts.join('\n\n')}\n`);
}

// 4) 스킬 (팀 목록을 채워 넣는다)
const roster = [
  ...teams.map((t) => {
    const ms = t.members.map((id) => people.find((p) => p.id === id)).filter(Boolean);
    return `- **${t.name}** — ${t.when}\n${ms.map((p) => `  - \`${agentName(p.id)}\` ${p.meta.name}${p.meta.nick ? `(${p.meta.nick})` : ''}: ${p.meta.role}${(t.core || []).includes(p.id) ? ' · 기본 담당' : ''}`).join('\n')}`;
  }),
  `- **개별 전문가**\n${people.filter((p) => !teamOf(p)).map((p) => `  - \`${agentName(p.id)}\` ${p.meta.name}${p.meta.nick ? `(${p.meta.nick})` : ''}: ${p.meta.role}`).join('\n')}`,
].join('\n');
for (const s of fs.readdirSync(path.join(SRC, 'skills'))) {
  const text = fs.readFileSync(path.join(SRC, 'skills', s, 'SKILL.md'), 'utf8').replace('{{ROSTER}}', roster);
  write(`skills/${s}/SKILL.md`, text);
}
write('README.md', `# TEAMAG 플러그인 (v${VERSION})\n\nClaude Code에서 분야별 AI 전문가 팀을 쓰는 플러그인입니다. 설치·사용법은 https://shingum08.github.io/TEAMAG/ 를 보세요.\n\n설치 (Claude Code에서 한 줄):\n\n    /plugin install teamag --marketplace shingum08/TEAMAG\n\n- \`/teamag:team 요청\` 팀장 모드\n- \`/teamag:review zip이나 폴더\` 분야별 검토\n- \`/teamag:taste\` 취향 기록·보기\n\n이 폴더는 \`node scripts/build-plugin.mjs\`로 만들어집니다. 직접 고치지 말고 personas/·library/·plugin-src/를 고친 뒤 다시 만드세요.\n`);

// 5) 마켓플레이스 (저장소 맨 위)
fs.mkdirSync(path.join(ROOT, '.claude-plugin'), { recursive: true });
fs.writeFileSync(path.join(ROOT, '.claude-plugin', 'marketplace.json'), JSON.stringify({
  name: 'teamag',
  owner: { name: 'shingum08' },
  metadata: { description: 'TEAMAG — 분야별 AI 전문가 팀', version: VERSION },
  plugins: [{ name: 'teamag', source: './plugin', description: '분야별 AI 전문가 팀: 팀장 모드, 분야별 검토, 취향 기록', version: VERSION }],
}, null, 2) + '\n', 'utf8');

console.log(`플러그인 v${VERSION}: 팀원 ${people.length}명, 스킬 ${fs.readdirSync(path.join(SRC, 'skills')).length}개 → plugin/`);
