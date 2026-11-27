// personas 폴더의 팀원 프로필(.md)을 읽는다.
// 파일 형식: 맨 위 --- 사이에 "키: 값" 줄, 그 아래는 팀원의 시스템 프롬프트.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './paths.mjs';

const COMMON_FILE = '_공통규칙.md';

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

export function loadCommonRules() {
  const file = path.join(PATHS.personas, COMMON_FILE);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim() : '';
}

export function loadPersonas() {
  const files = fs
    .readdirSync(PATHS.personas)
    .filter((f) => f.endsWith('.md') && f !== COMMON_FILE)
    .sort();

  const members = [];
  const seen = new Set();
  for (const file of files) {
    const text = fs.readFileSync(path.join(PATHS.personas, file), 'utf8');
    const { meta, body } = parseFrontmatter(text);
    const id = meta.id || path.basename(file, '.md');
    if (seen.has(id)) {
      console.warn(`[팀원] ${file}: id "${id}"가 중복되어 건너뜁니다.`);
      continue;
    }
    seen.add(id);
    members.push({
      id,
      file,
      name: meta.name || id,
      role: meta.role || '',
      model: meta.model || 'sonnet',
      color: meta.color || '#64748B',
      tone: meta.tone || '업무용 존댓말',
      tools: meta.tools || '',
      capabilities: (meta.capabilities || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => ['web', 'files', 'code'].includes(s)),
      prompt: body,
    });
  }
  return members;
}

// 공통 규칙 + 팀원 프롬프트 + 말투 + 현재 단계 안내를 합쳐 시스템 프롬프트를 만든다.
export function buildSystemPrompt(member, { stageNote } = {}) {
  const parts = [loadCommonRules(), member.prompt, `[말투]\n대화할 때 말투: ${member.tone}`];
  if (stageNote) parts.push(stageNote);
  return parts.filter(Boolean).join('\n\n');
}

// 화면에 보낼 때는 프롬프트 원문을 빼고 보낸다.
export function publicMember(member) {
  const { prompt, ...rest } = member;
  return rest;
}
