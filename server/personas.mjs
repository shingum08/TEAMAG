// 팀원 프로필
// - 기본 팀원: personas/*.md (GitHub로 업데이트되는 파일. 직접 고치지 않는다)
// - 사용자가 만든 팀원: personas/custom/*.md
// - 기본 팀원을 화면에서 바꾼 내용: personas/custom/_기본팀원_변경.json (이름·말투·모델·관점·능력·숨김)
// 파일 형식: 맨 위 --- 사이에 "키: 값" 줄, 그 아래는 팀원의 시스템 프롬프트.
import { randomNick, randomAvatar } from './names.mjs';
import { craftNote } from './craft.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './paths.mjs';

const COMMON_FILE = '_공통규칙.md';
const CUSTOM_DIR = path.join(PATHS.personas, 'custom');
const OVERRIDES_FILE = path.join(CUSTOM_DIR, '_기본팀원_변경.json');
const CAPS = ['web', 'files', 'code', 'shot', 'video', 'canva', 'figma', 'penpot', 'law', 'dart', 'kosis'];
const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];

// 역할별 정확성 규칙을 붙일 기본 역할 (사용자가 만든 팀원은 base 로 따른다)
const FACT_ROLES = new Set(['researcher', 'market', 'strategist', 'bm', 'marketing', 'content', 'legal']);

function parseFrontmatter(text) {
  const normalized = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: normalized.trim() };
  const meta = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key) meta[key] = value;
  }
  return { meta, body: match[2].trim() };
}

const oneLine = (s, n = 300) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, n);

export function loadCommonRules() {
  const file = path.join(PATHS.personas, COMMON_FILE);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim() : '';
}

function readOverrides() {
  try {
    return JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeOverrides(obj) {
  fs.mkdirSync(CUSTOM_DIR, { recursive: true });
  fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(obj, null, 2), 'utf8');
}

function toMember(file, meta, body, { custom }) {
  return {
    id: meta.id || path.basename(file, '.md'),
    file,
    custom,
    base: meta.base || meta.id || '',
    name: meta.name || meta.id,
    role: meta.role || '',
    model: meta.model || 'sonnet',
    color: meta.color || '#64748B',
    tone: meta.tone || '업무용 존댓말',
    tools: meta.tools || '',
    perspective: meta.perspective || '',
    extra: meta.extra || '',
    nick: meta.nick || '',
    bio: meta.bio || '',
    style: meta.style || '',
    avatar: meta.avatar || '',
    hidden: meta.hidden === 'true',
    capabilities: (meta.capabilities || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => CAPS.includes(s)),
    prompt: body,
  };
}

function readDir(dir, custom) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md') && f !== COMMON_FILE && !f.startsWith('_')) // _로 시작하는 파일은 팀원이 아니다 (_회사정보.md 등)
    .sort()
    .map((f) => {
      const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(dir, f), 'utf8'));
      return toMember(custom ? `custom/${f}` : f, meta, body, { custom });
    });
}

// includeHidden: 숨긴 기본 팀원도 포함 (설정 화면용)
export function loadPersonas({ includeHidden = false } = {}) {
  const overrides = readOverrides();
  const members = [];
  const seen = new Set();
  for (const m of [...readDir(PATHS.personas, false), ...readDir(CUSTOM_DIR, true)]) {
    if (seen.has(m.id)) {
      console.warn(`[팀원] ${m.file}: id "${m.id}"가 중복되어 건너뜁니다.`);
      continue;
    }
    seen.add(m.id);
    const o = !m.custom ? overrides[m.id] : null;
    if (o) {
      for (const k of ['name', 'role', 'tone', 'model', 'color', 'perspective', 'extra', 'nick', 'bio', 'style', 'avatar']) if (o[k] !== undefined && o[k] !== '') m[k] = o[k];
      if (Array.isArray(o.capabilities)) m.capabilities = o.capabilities.filter((c) => CAPS.includes(c));
      if (o.hidden) m.hidden = true;
      m.changed = true;
    }
    if (m.hidden && !includeHidden) continue;
    members.push(m);
  }
  return members;
}

function todayLine() {
  const d = new Date();
  const ko = d.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  return `[오늘] ${ko} (한국 시간). "최신", "현재", "올해"는 이 날짜 기준이다. 학습한 지식은 오래됐을 수 있으니 현재 상황은 반드시 확인한다.`;
}

const FACT_RULES = `[사실 기반 규칙 — 이 역할은 반드시 지킨다]
- 시장 규모, 경쟁사, 가격, 수수료, 정책·법규, 플랫폼 기능, 통계처럼 바뀔 수 있는 정보는 기억으로 쓰지 않는다. 이번 작업에서 웹으로 확인한 것만 쓴다.
- 숫자와 사실마다 출처(사이트 이름, 링크, 발행·확인 날짜)를 붙인다. 1년이 넘은 자료는 "(2024년 자료)"처럼 시점을 밝히고, 더 최신 자료를 먼저 찾는다.
- 확인하지 못한 것은 "확인 필요"로 표시한다. 추정이 꼭 필요하면 "추정"이라고 쓰고 계산식과 가정을 보인다. 그럴듯한 숫자를 지어내지 않는다.
- 가장 효율적인 답: 결론 → 근거 → 바로 할 일 순서. 선택지는 3개 이내로 좁히고 하나를 추천한다. 일반론·교과서식 설명은 빼고 이 사용자의 상황에 맞춘다.
- 답 끝에 "확인한 사실 / 가정" 을 짧게 나눠 적는다.`;

// 공통 규칙 + 오늘 날짜 + 팀원 프롬프트 + 관점 + 역할 규칙 + 말투 + 현재 단계 안내
// 회사·사용자 정보: 모든 팀원이 읽는 기본 정보 (personas/custom/_회사정보.md, 화면에서 고칠 수 있다)
export const COMPANY_TEMPLATE = `# 우리 회사·사용자 정보
> 모든 팀원이 일할 때 참고합니다. 아는 것만 채우고 나머지는 비워 두세요.

- 회사·서비스 이름:
- 하는 일 (한두 줄):
- 주요 고객:
- 경쟁사:
- 브랜드 말투 (예: 친근한 존댓말):
- 브랜드 색·글꼴:
- 예산·인력 규모:
- 위험을 얼마나 감수하는지 (보수적 / 보통 / 공격적):
- 자주 하는 일:

## 메모
`;
function companyFile() {
  return path.join(CUSTOM_DIR, '_회사정보.md');
}
export function readCompany() {
  try {
    return fs.readFileSync(companyFile(), 'utf8');
  } catch {
    return COMPANY_TEMPLATE;
  }
}
export function writeCompany(text) {
  fs.mkdirSync(CUSTOM_DIR, { recursive: true });
  fs.writeFileSync(companyFile(), String(text || '').slice(0, 8000), 'utf8');
}
function companyNote() {
  const raw = readCompany();
  const filled = raw.split('\n').filter((l) => /^-\s*[^:：]+[:：]\s*\S/.test(l));
  const memo = (raw.split(/^##\s*메모\s*$/m)[1] || '').trim();
  if (!filled.length && !memo) return '';
  return `[우리 회사·사용자 정보 — 모든 결과물에 반영한다]\n${[...filled, memo].filter(Boolean).join('\n')}`;
}

// 팀원을 부르는 이름: "윤슬(디자이너)" — @멘션은 이름이나 역할 어느 쪽이든 된다
export const callName = (m) => (m.nick ? `${m.nick}(${m.name})` : m.name);

// 이 팀원이 어떤 사람인지 (이름·경력·일하는 방식). 역할 설명만으로는 '사람'이 되지 않는다.
function identityNote(member) {
  if (!member.nick && !member.bio && !member.style) return '';
  const lines = ['[나는 어떤 사람인가]'];
  if (member.nick) lines.push(`- 이름: ${member.nick}. 팀에서 맡은 역할: ${member.name}. 동료와 사용자는 "${member.nick}" 또는 "@${member.name}"으로 부른다.`);
  if (member.bio) lines.push(`- 경력과 배경: ${member.bio}`);
  if (member.style) lines.push(`- 일하는 방식: ${member.style}`);
  lines.push('- 이 설정은 네 관점과 판단 기준이다. 경력에 맞는 전문가답게 스스로 판단하고, 판단한 이유를 말한다. 다만 실제로 겪지 않은 일을 사실처럼 지어내지 않는다.');
  lines.push('- 동료를 언급할 때는 이름으로 부른다 (예: "윤슬 님 시안에서…"). 일을 부탁할 때 @멘션은 이름이나 역할 어느 쪽을 써도 된다.');
  return lines.join('\n');
}

export function buildSystemPrompt(member, { stageNote, noCraft = false } = {}) {
  const team = loadPersonas();
  const names = team.map(callName).join(', ');
  const common = loadCommonRules().replace(/\(팀원:[^)]*\)/, `(팀원: ${names})`);
  const parts = [common, todayLine(), member.prompt, identityNote(member), noCraft ? '' : craftNote(member)];
  if (member.perspective) parts.push(`[이 팀원의 관점]\n${member.perspective}\n같은 역할의 다른 팀원이 있어도 이 관점을 분명히 드러낸다. 다른 의견이 있으면 근거와 함께 말한다.`);
  if (member.extra && !member.custom) parts.push(`[사용자가 덧붙인 지시]\n${member.extra}`);
  if (FACT_ROLES.has(member.base) || FACT_ROLES.has(member.id)) parts.push(FACT_RULES);
  parts.push(companyNote());
  parts.push(`[말투]\n대화할 때 말투: ${member.tone}`);
  if (stageNote) parts.push(stageNote);
  return parts.filter(Boolean).join('\n\n');
}

// 화면에 보낼 때는 프롬프트 원문을 빼고 보낸다.
export function publicMember(member) {
  const { prompt, ...rest } = member;
  return rest;
}

// ---------- 팀원 만들기·고치기 (화면에서) ----------
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// 새 팀원을 만들 때 고를 수 있는 역할 틀 (기본 팀원 + 직접 만들기)
export function personaTemplates() {
  return readDir(PATHS.personas, false).map((m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    model: m.model,
    tone: m.tone,
    color: m.color,
    capabilities: m.capabilities,
  }));
}

function cleanInput(input, { requireName = true } = {}) {
  const out = {};
  const name = oneLine(input.name, 20);
  if (requireName && !name) throw httpError(400, '이름을 적어 주세요.');
  if (name && /[@#,:]/.test(name)) throw httpError(400, '이름에는 @ # , : 를 쓸 수 없습니다.');
  if (name) out.name = name;
  if (input.role !== undefined) out.role = oneLine(input.role, 80);
  if (input.tone !== undefined) out.tone = oneLine(input.tone, 80);
  if (input.perspective !== undefined) out.perspective = oneLine(input.perspective, 400);
  if (input.extra !== undefined) out.extra = String(input.extra || '').trim().slice(0, 3000);
  if (input.model !== undefined) out.model = MODELS.includes(input.model) ? input.model : 'sonnet';
  if (input.color !== undefined) out.color = /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : '#64748B';
  if (input.nick !== undefined) {
    const nick = oneLine(input.nick, 16);
    if (nick && /[@#,:()]/.test(nick)) throw httpError(400, '이름에는 @ # , : ( ) 를 쓸 수 없습니다.');
    out.nick = nick;
  }
  if (input.bio !== undefined) out.bio = oneLine(input.bio, 300);
  if (input.style !== undefined) out.style = oneLine(input.style, 300);
  if (input.avatar !== undefined) out.avatar = /^[a-z]+=[\w-]+(;[a-z]+=[\w-]+)*$/i.test(String(input.avatar || '')) ? String(input.avatar).slice(0, 200) : '';
  if (input.capabilities !== undefined) out.capabilities = (Array.isArray(input.capabilities) ? input.capabilities : []).filter((c) => CAPS.includes(c));
  return out;
}

function assertUniqueName(name, exceptId) {
  const taken = loadPersonas({ includeHidden: true }).some((m) => m.id !== exceptId && m.name.replace(/\s/g, '') === name.replace(/\s/g, ''));
  if (taken) throw httpError(409, `"${name}" 이름의 팀원이 이미 있습니다. 다른 이름을 지어 주세요.`);
}

function assertUniqueNick(nick, exceptId) {
  const key = (x) => String(x || '').replace(/\s/g, '').toLowerCase();
  const taken = loadPersonas({ includeHidden: true }).some((m) => m.id !== exceptId && (key(m.nick) === key(nick) || key(m.name) === key(nick)));
  if (taken) throw httpError(409, `"${nick}" 이름은 다른 팀원이 쓰고 있습니다.`);
}

function writeCustomFile(m) {
  fs.mkdirSync(CUSTOM_DIR, { recursive: true });
  const head = [
    '---',
    `id: ${m.id}`,
    `name: ${m.name}`,
    `base: ${m.base || 'custom'}`,
    `role: ${m.role || ''}`,
    `model: ${m.model || 'sonnet'}`,
    `color: ${m.color || '#64748B'}`,
    `tone: ${m.tone || '업무용 존댓말'}`,
    `perspective: ${oneLine(m.perspective, 400)}`,
    `nick: ${oneLine(m.nick, 16)}`,
    `bio: ${oneLine(m.bio, 300)}`,
    `style: ${oneLine(m.style, 300)}`,
    `avatar: ${m.avatar || ''}`,
    `capabilities: ${(m.capabilities || []).join(', ')}`,
    '---',
  ].join('\n');
  fs.writeFileSync(path.join(CUSTOM_DIR, `${m.id}.md`), `${head}\n${m.prompt.trim()}\n`, 'utf8');
}

function customPrompt({ name, role, base, extra }) {
  const tpl = base && base !== 'custom' ? readDir(PATHS.personas, false).find((t) => t.id === base) : null;
  if (tpl) {
    // 기본 역할의 일하는 방식을 물려받고, 이름만 바꾼다
    const body = tpl.prompt.replace(/^너는 Team AG의 [^.\n]+다\./, `너는 Team AG의 ${name}다. (역할: ${role || tpl.role})`);
    return extra ? `${body}\n\n[사용자가 정한 일하는 방식]\n${extra}` : body;
  }
  return `너는 Team AG의 ${name}다. ${role ? `역할: ${role}.` : ''}\n\n[하는 일]\n${extra || role || '사용자가 맡기는 일을 처리한다.'}\n\n[일하는 방식]\n- 맡은 분야의 전문가처럼 판단하고, 근거를 들어 설명한다.\n- 모르는 것은 확인하거나 확인 필요로 표시한다.`;
}

export function createPersona(input = {}) {
  const v = cleanInput(input);
  assertUniqueName(v.name);
  if (v.nick) assertUniqueNick(v.nick);
  const base = oneLine(input.base, 40) || 'custom';
  const tpl = readDir(PATHS.personas, false).find((t) => t.id === base);
  const id = `u-${Date.now().toString(36)}`;
  const m = {
    id,
    base,
    name: v.name,
    role: v.role || tpl?.role || '',
    model: v.model || tpl?.model || 'sonnet',
    color: v.color || '#64748B',
    tone: v.tone || tpl?.tone || '업무용 존댓말',
    perspective: v.perspective || '',
    nick: v.nick || randomNick(loadPersonas({ includeHidden: true }).map((x) => x.nick)),
    bio: v.bio || '',
    style: v.style || '',
    avatar: v.avatar || randomAvatar(),
    capabilities: v.capabilities || tpl?.capabilities || ['web', 'files'],
  };
  m.prompt = customPrompt({ name: m.name, role: m.role, base, extra: v.extra || '' });
  writeCustomFile(m);
  return loadPersonas().find((x) => x.id === id);
}

export function updatePersona(id, input = {}) {
  const all = loadPersonas({ includeHidden: true });
  const cur = all.find((m) => m.id === id);
  if (!cur) throw httpError(404, '팀원을 찾을 수 없습니다.');
  const v = cleanInput(input, { requireName: false });
  if (v.name) assertUniqueName(v.name, id);
  if (v.nick) assertUniqueNick(v.nick, id);
  if (cur.custom) {
    const next = { ...cur, ...v };
    if (v.name || v.role !== undefined || v.extra !== undefined) {
      next.prompt = customPrompt({ name: next.name, role: next.role, base: cur.base, extra: v.extra ?? '' });
    }
    writeCustomFile(next);
  } else {
    const o = readOverrides();
    o[id] = { ...(o[id] || {}), ...v };
    if (input.hidden !== undefined) o[id].hidden = Boolean(input.hidden);
    writeOverrides(o);
  }
  return loadPersonas({ includeHidden: true }).find((m) => m.id === id);
}

// 사용자가 만든 팀원은 지우고, 기본 팀원은 숨긴다. (팀장은 숨길 수 없다)
export function removePersona(id) {
  const cur = loadPersonas({ includeHidden: true }).find((m) => m.id === id);
  if (!cur) throw httpError(404, '팀원을 찾을 수 없습니다.');
  if (id === 'leader') throw httpError(400, '팀장은 숨기거나 지울 수 없습니다.');
  if (cur.custom) fs.rmSync(path.join(CUSTOM_DIR, `${id}.md`), { force: true });
  else updatePersona(id, { hidden: true });
  return { removed: cur.custom, hidden: !cur.custom };
}

export function resetPersona(id) {
  const o = readOverrides();
  delete o[id];
  writeOverrides(o);
}
