// 분야별 품질 기준: 원칙 문서(library/craft) 연결, 두 관점 비평, 결과물 품질 검사.
// 디자인이 좋아진 방식(원칙 문서 → 스스로 점검 → 두 관점 비평 → 고치기)을 다른 분야에도 적용한다.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './paths.mjs';
import { ask } from './claude.mjs';

const LIB = path.join(PATHS.root || path.resolve(PATHS.personas, '..'), 'library', 'craft');

// 역할(id 또는 base) → 분야
const ROLE_FIELD = { researcher: 'research', market: 'research', strategist: 'plan', marketing: 'marketing', content: 'content', bm: 'bm' };
export const FIELDS = {
  research: { label: '리서치·시장조사', doc: '리서치_원칙.md', numbers: true },
  plan: { label: '기획·전략', doc: '기획_원칙.md', numbers: false },
  marketing: { label: '마케팅', doc: '마케팅_원칙.md', numbers: false, panel: true },
  content: { label: '콘텐츠', doc: '콘텐츠_원칙.md', numbers: false, panel: true },
  bm: { label: '상품·BM', doc: 'BM_원칙.md', numbers: true },
};

export function fieldOf(member) {
  if (!member) return null;
  const key = ROLE_FIELD[member.id] || ROLE_FIELD[member.base];
  return key ? { key, ...FIELDS[key], path: path.join(LIB, FIELDS[key].doc) } : null;
}

const cache = new Map();
function docText(field) {
  try {
    const st = fs.statSync(field.path);
    const hit = cache.get(field.path);
    if (hit && hit.mtime === st.mtimeMs) return hit.text;
    const text = fs.readFileSync(field.path, 'utf8');
    cache.set(field.path, { mtime: st.mtimeMs, text });
    return text;
  } catch {
    return '';
  }
}
function section(text, title) {
  const i = text.indexOf(title);
  if (i < 0) return '';
  const rest = text.slice(i + title.length);
  const end = rest.search(/\n## /);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}
export function checklistOf(field) {
  const sec = section(docText(field), '제출 전 점검표');
  return sec.split('\n').map((l) => l.replace(/^\s*-\s*\[\s*\]\s*/, '').trim()).filter((l) => l && !l.startsWith('#'));
}
export function fatalOf(field) {
  const sec = section(docText(field), '치명적 실수');
  return sec.split('\n').filter((l) => /^\s*-\s+/.test(l)).map((l) => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean);
}
export function axesOf(field) {
  const sec = section(docText(field), '비평할 때 두 관점');
  return sec.split('\n').map((l) => l.replace(/^\s*-\s*/, '').replace(/\*\*/g, '').trim()).filter(Boolean);
}

// 시스템 프롬프트에 붙는 안내: 시작 전에 원칙 문서를 읽고, 제출 전에 점검한다
export function craftNote(member) {
  const f = fieldOf(member);
  if (!f) return '';
  const axes = axesOf(f).map((a) => a.split(' ')[0]).join(' · ');
  return [
    `[내 분야의 기준 — ${f.label}]`,
    `- 결과물(보고서·기획서·카피·모델 등)을 만들기 전에 ${f.path} 를 Read로 읽고 그 기준과 골격을 따른다. 같은 대화에서 이미 읽었으면 다시 읽지 않는다.`,
    '- 제출 전에 문서 끝의 "제출 전 점검표"로 스스로 확인하고, 답변 끝에 "자체 점검: 통과 n/n — 부족한 점 1줄"을 붙인다.',
    `- 다른 팀원의 결과를 평가할 때는 두 관점으로 본다: ${axes}.`,
    ...(f.numbers ? ['- 숫자는 원칙 문서의 "숫자 표기 규칙"대로 쓴다. 결과는 자동 숫자 검증을 거친다 (조회한 자료에 없는 숫자는 "미확인"으로 표시되고, 많으면 되돌아온다).'] : []),
    '- 원칙 문서의 "치명적 실수"는 하나라도 있으면 되돌아온다. 제출 전에 특히 확인한다.',
    '- "숫자 검증", "품질 점검", "가상 고객 패널" 줄은 시스템이 붙인다. 직접 쓰지 않는다.',
    '- 왜 그렇게 판단했는지 근거가 드러나게 쓴다. 일반론·교과서식 설명은 쓰지 않는다.',
  ].join('\n');
}

// 비평 프롬프트에 넣을 두 관점 (같은 분야 협업·상호 코멘트)
export function reviewAxesLine(member) {
  const f = fieldOf(member);
  if (!f) return '';
  const axes = axesOf(f);
  return axes.length ? `평가 관점 (${f.label}): ${axes.join(' / ')}` : '';
}

// 결과물 품질 검사 (Haiku, 도구 없이 내용만 보고). 통과하거나, 크게 빠진 것만 최대 3개.
export async function qualityCheck({ member, brief, content, numbers, signal }) {
  const f = fieldOf(member);
  if (!f) return { pass: true, issues: [] };
  const checklist = checklistOf(f);
  const prompt = [
    `[${f.label} 결과물 품질 검사 — 너는 깐깐한 선배 검토자다]`,
    '아래 결과물이 맡은 일과 점검표를 채웠는지 본다. 사소한 문체는 지적하지 않는다. 결과물의 가치를 크게 떨어뜨리는 빠짐과 오류만 본다.',
    '점검표 항목마다 결과물에서 근거를 찾아 판단하고, 근거를 찾을 수 없으면 미충족으로 센다. 그럴듯해 보인다는 이유로 통과시키지 않는다.',
    '아래 "치명적 실수"가 하나라도 있으면 판정은 반드시 "보완 필요"다. 숫자는 직접 다시 계산해 본다 (합계·곱셈·단위).',
    '',
    '[맡은 일 / 브리프]',
    String(brief || '').slice(0, 2500),
    '',
    '[점검표]',
    ...checklist.map((c, i) => `${i + 1}. ${c}`),
    '',
    '[치명적 실수]',
    ...fatalOf(f).map((c) => `- ${c}`),
    ...(numbers ? ['', `[자동 검사 결과] ${numbers}`] : []),
    '',
    '[결과물]',
    String(content || '').slice(0, 14000),
    '',
    '답 형식 (다른 말 없이):',
    '치명적: 없음 | (해당 항목과 결과물의 위치)',
    '판정: 통과 | 보완 필요',
    '충족: n/전체',
    '보완: (보완 필요일 때만, 결과물에서 무엇을 어떻게 고칠지 1줄씩 최대 3개)',
  ].join('\n');
  try {
    const r = await ask({ systemPrompt: '너는 결과물 품질 검토자다. 짧고 구체적으로 답한다.', message: prompt, model: 'haiku', tools: [], maxTurns: 1, signal, memberId: member.id, memberName: `${member.name} 품질 검사` });
    const text = String(r.text || '');
    const fatal = ((text.match(/치명적\s*[:：]\s*(.+)/) || [])[1] || '').trim();
    const hasFatal = fatal && !/^없음/.test(fatal);
    const pass = !/판정\s*[:：]\s*보완/.test(text) && !hasFatal;
    const score = (text.match(/충족\s*[:：]\s*(\d+\s*\/\s*\d+)/) || [])[1]?.replace(/\s/g, '') || '';
    const issues = (text.split(/보완\s*[:：]/)[1] || '')
      .split('\n')
      .map((l) => l.replace(/^\s*[-\d.)]+\s*/, '').trim())
      .filter((l) => l && !/^없음/.test(l))
      .slice(0, 3);
    if (hasFatal && !issues.some((x) => x.includes(fatal.slice(0, 10)))) issues.unshift(`치명적 실수: ${fatal}`);
    return { pass: pass || !issues.length, score, issues: issues.slice(0, 4), fatal: hasFatal ? fatal : '', usage: r.usage };
  } catch (err) {
    return { pass: true, issues: [], error: err.message };
  }
}

// ---------- 가상 고객 패널 (마케팅·콘텐츠) ----------
// 실제 고객이 아니라, 브리프의 타깃을 바탕으로 만든 가상 고객 3명이 결과물을 보고 반응한다 (Haiku 1회).
// 목적은 '미리 거르기': 첫 3초에 멈추는지, 무엇에 끌리고 왜 망설이는지.
export async function customerPanel({ member, brief, content, signal }) {
  const f = fieldOf(member);
  if (!f?.panel) return null;
  const prompt = [
    `[가상 고객 패널 — ${f.label} 결과물 반응 보기]`,
    '아래 브리프의 타깃에 해당하는 가상 고객 3명을 만든다. 나이·직업보다 "지금 어떤 상황이고 무엇이 고민인지"로 서로 다르게 만든다.',
    '결과물 중 **고객에게 실제로 보이는 부분만** 본다: 광고 카피, 훅, 메시지 안, 콘텐츠 본문·장면. 예산·일정·지표·실험 계획 같은 내부 계획은 고객이 보지 않으므로 무시한다.',
    '고객에게 보이는 문구가 전혀 없으면 다른 말 없이 "고객 문구 없음"이라고만 답한다.',
    '각 고객이 되어 그 문구를 피드에서 처음 본 것처럼 솔직하게 반응한다. 광고에 무관심한 보통 사람의 눈으로, 좋으면 좋다고 하고 별로면 별로라고 한다.',
    '',
    '[브리프]',
    String(brief || '').slice(0, 2000),
    '',
    '[결과물]',
    String(content || '').slice(0, 9000),
    '',
    '답 형식 (다른 말 없이, 고객마다 5줄):',
    '고객1: (상황과 고민 한 줄)',
    '멈춤: 예 | 아니오   (피드에서 첫 3초에 멈추는가)',
    '끌리는 안: (결과물 안의 안 이름이나 문구 일부, 없으면 "없음")',
    '망설임: (행동하지 않는 이유 한 줄)',
    '의향: n/5   (클릭·가입·구매 의향)',
    '고객2: …',
    '고객3: …',
    '요약: (공통으로 나온 망설임이나 개선점 한 줄)',
  ].join('\n');
  try {
    const r = await ask({ systemPrompt: '너는 가상 고객 패널 진행자다. 고객의 솔직한 반응만 짧게 쓴다.', message: prompt, model: 'haiku', tools: [], maxTurns: 1, signal, memberId: member.id, memberName: `${member.name} 고객 패널` });
    const t = String(r.text || '');
    if (/고객\s*문구\s*없음/.test(t) && !/고객\s*1\s*[:：]/.test(t)) return null;
    return parsePanel(t);
  } catch (err) {
    return null;
  }
}

export function parsePanel(text) {
  const blocks = text.split(/\n(?=\s*고객\s*\d\s*[:：])/).filter((b) => /고객\s*\d/.test(b));
  const people = blocks.map((b) => ({
    who: (b.match(/고객\s*\d\s*[:：]\s*(.+)/) || [])[1]?.trim() || '',
    stop: /멈춤\s*[:：]\s*예/.test(b),
    pick: ((b.match(/끌리는\s*안\s*[:：]\s*(.+)/) || [])[1] || '').trim(),
    doubt: ((b.match(/망설임\s*[:：]\s*(.+)/) || [])[1] || '').trim(),
    intent: Number((b.match(/의향\s*[:：]\s*(\d(?:\.\d)?)\s*\/\s*5/) || [])[1] || NaN),
  })).filter((p) => p.who);
  if (!people.length) return null;
  const valid = people.filter((p) => Number.isFinite(p.intent));
  const avg = valid.length ? Math.round((valid.reduce((a, p) => a + p.intent, 0) / valid.length) * 10) / 10 : null;
  const stops = people.filter((p) => p.stop).length;
  const picks = new Map();
  for (const p of people) {
    const k = p.pick.replace(/["“”']/g, '').trim().slice(0, 20);
    if (k && !/^없음/.test(k)) picks.set(k, (picks.get(k) || 0) + 1);
  }
  const top = [...picks.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const summary = ((text.match(/요약\s*[:：]\s*(.+)/) || [])[1] || '').trim();
  return { people, avg, stops, top, summary, weak: (avg !== null && avg < 3) || stops < Math.ceil(people.length / 2) };
}

export function panelLine(p) {
  if (!p) return '';
  const parts = [`멈춤 ${p.stops}/${p.people.length}`];
  if (p.avg !== null) parts.push(`평균 의향 ${p.avg}/5`);
  if (p.top && p.top[1] > 1) parts.push(`선호 ${p.top[0]} ${p.top[1]}/${p.people.length}`);
  if (p.summary) parts.push(`망설임: ${p.summary.slice(0, 80)}`);
  return `가상 고객 패널 (AI 시뮬레이션, 사전 거르기용): ${parts.join(' · ')}`;
}

// 팀원이 시스템 줄(숫자 검증·품질 점검·가상 고객 패널)을 직접 써 넣었으면 지운다 — 시스템이 실제 결과로 다시 붙인다
export function stripSystemLines(text) {
  return String(text || '')
    .split('\n')
    .filter((l) => !/^\s*(>\s*)?(\*\*)?\s*(숫자\s*검증|품질\s*점검|가상\s*고객\s*패널)\s*(\*\*)?\s*[:：(]/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

// 보완할지 정한다: 치명적 실수·숫자 미확인이 많으면 반드시, 그 밖에는 점검표 85% 미만일 때만 (사용량 절약)
// 가상 고객 패널은 참고 신호라 혼자서는 보완을 부르지 않는다.
export function needsRevision(qc, numsFix) {
  if (!qc) return Boolean(numsFix);
  if (qc.fatal || numsFix) return true;
  if (qc.pass) return false;
  const m = String(qc.score || '').match(/(\d+)\s*\/\s*(\d+)/);
  if (m && Number(m[2]) > 0 && Number(m[1]) / Number(m[2]) >= 0.85) return false;
  return true;
}

// 보완본 맨 앞에 붙은 "수정 사항 / 보완한 부분" 메모를 끝으로 옮기고, 제목의 "(보완본)" 같은 표시를 지운다
export function tidyRevision(text) {
  const lines = String(text || '').split('\n');
  const isHead = (l) => /^\s*(#{1,6}\s*)?(\*\*)?\s*(수정\s*사항|보완한\s*(부분|점|내용)|보완\s*내용|수정\s*내용)\s*(\*\*)?\s*[:：]?\s*(\*\*)?\s*$/.test(l) || /^\s*(\*\*)?\s*(보완한\s*(부분|점|내용)은|수정\s*사항)[^\n]{0,40}(\*\*)?\s*$/.test(l);
  const isItem = (l) => /^\s*([-*•]|\d+[.)])\s+/.test(l);
  let start = -1;
  for (let i = 0; i < Math.min(lines.length, 18); i += 1) if (isHead(lines[i])) { start = i; break; }
  const out = [...lines];
  let note = [];
  if (start >= 0) {
    let end = start + 1;
    while (end < out.length && (isItem(out[end]) || (!out[end].trim() && end + 1 < out.length && isItem(out[end + 1])) || /^\s{2,}\S/.test(out[end]))) end += 1;
    note = out.slice(start + 1, end).filter((l) => l.trim()).map((l) => (/^\s{2,}/.test(l) ? l.replace(/^\s+([-*•]|\d+[.)])?\s*/, '  - ') : l.replace(/^\s*([-*•]|\d+[.)])\s+/, '- ')));
    if (note.length) out.splice(start, end - start);
  }
  // 제목의 보완본·수정본 표시
  for (let i = 0; i < Math.min(out.length, 3); i += 1) {
    if (/^\s*#/.test(out[i])) out[i] = out[i].replace(/[,，]\s*(보완본|수정본)\s*(?=[)）])/, '').replace(/\s*[(（]\s*(보완본|수정본)\s*[)）]/, '').replace(/[:,：]\s*(보완본|수정본)(?=\s*[(（]|\s*$)/, '').replace(/\s*(보완본|수정본)\s*$/, '');
  }
  let body = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (note.length && !/보완한\s*점\s*[:：]/.test(body)) body += `\n\n보완한 점:\n${note.slice(0, 5).join('\n')}`;
  return body;
}
