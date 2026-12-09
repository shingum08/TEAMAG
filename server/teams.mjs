// 팀 단위 호출: 팀장은 일의 단계에 맞춰 "@데이터팀(보안, QA)"처럼 팀을 부르고, 서버가 팀원에게 나눠 준다.
// - 팀 정의: personas/_팀.json (GitHub로 업데이트됨)
// - 직접 만든 팀원은 base(바탕 역할)가 팀에 있으면 그 팀에 들어간다.
// - 팀 이름만 부르면 core(기본 담당)가 맡고, 괄호에 이름·역할을 적으면 그 사람만 맡는다.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './paths.mjs';
import { callName } from './personas.mjs';

const FILE = path.join(PATHS.personas, '_팀.json');
let cache = null;
let cacheAt = 0;

export function loadTeams() {
  try {
    const st = fs.statSync(FILE);
    if (!cache || st.mtimeMs !== cacheAt) {
      cache = (JSON.parse(fs.readFileSync(FILE, 'utf8').replace(/^﻿/, '')).teams || []).filter((t) => t.id && t.name && Array.isArray(t.members));
      cacheAt = st.mtimeMs;
    }
  } catch {
    cache = [];
  }
  return cache;
}

const usable = (m) => m && !m.hidden;
export function teamMembers(team, allMembers) {
  return allMembers.filter((m) => usable(m) && (team.members.includes(m.id) || (m.custom && team.members.includes(m.base))));
}
export function teamsOf(member) {
  return loadTeams().filter((t) => t.members.includes(member.id) || (member.custom && t.members.includes(member.base)));
}

// 팀장에게 보여 줄 팀 목록 (팀에 없는 사람은 '개별 전문가')
export function teamRoster(allMembers, { exclude = [] } = {}) {
  const lines = [];
  const inTeam = new Set();
  for (const t of loadTeams()) {
    const ms = teamMembers(t, allMembers).filter((m) => !exclude.includes(m.id));
    if (!ms.length) continue;
    ms.forEach((m) => inTeam.add(m.id));
    lines.push(`- @${t.name} — ${t.when}: ${ms.map((m) => `${callName(m)}`).join(', ')}`);
  }
  const solo = allMembers.filter((m) => usable(m) && !inTeam.has(m.id) && !exclude.includes(m.id));
  if (solo.length) lines.push(`- 개별 전문가: ${solo.map((m) => `${callName(m)} — ${m.role}`).join(' / ')}`);
  return lines;
}

const norm = (s) => String(s || '').replace(/[\s·・()（）]/g, '').toLowerCase();

// 글에서 "@팀이름" 또는 "@팀이름(이름, 역할)"을 찾아 맡을 팀원을 돌려준다
export function findTeamCalls(text, allMembers) {
  const body = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const calls = [];
  for (const t of loadTeams()) {
    const names = [t.name, t.name.replace(/팀$/, ' 팀'), t.id === 'data' ? '개발팀' : ''].filter(Boolean);
    for (const n of names) {
      const re = new RegExp(`@${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s*[(（]([^)）]{0,120})[)）])?`, 'g');
      let m;
      while ((m = re.exec(body))) {
        const pool = teamMembers(t, allMembers);
        let pick = [];
        if (m[1]) {
          const wants = m[1].split(/[,，、/]|\s+및\s+|\s+와\s+|\s+과\s+/).map(norm).filter((w) => w.length >= 2);
          pick = pool.filter((p) => wants.some((w) => [p.name, p.nick, p.id, p.role].some((x) => { const v = norm(x); return v && (v.includes(w) || w.includes(v)); })));
        }
        if (!pick.length) pick = pool.filter((p) => (t.core || []).includes(p.id) || (p.custom && (t.core || []).includes(p.base)));
        if (!pick.length) pick = pool.slice(0, 2);
        calls.push({ team: t, members: pick, all: pool });
      }
    }
  }
  return calls;
}
