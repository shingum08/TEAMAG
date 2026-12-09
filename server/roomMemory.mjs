// v1.3 방 기억 — 대화가 길어져도 꼭 지켜야 할 것(사용자가 정한 결정·선호, 실패에서 배운 것)을 방마다 작은 파일 하나에 모은다.
// AI 없이 서버가 한다: 메시지에서 "📌"로 시작하는 줄(또는 사용자의 "기억:" 줄)을 찾아 work/방_기억.md에 덧붙인다.
// 모든 팀원은 매번 이 기억을 안내로 받는다 — 대화 기록(최근 30개) 밖으로 밀려나도 사라지지 않는다.
// 지우기: 사용자가 "기억 지우기: 낱말"이라고 쓰면 그 낱말이 든 기억을 뺀다.
import fs from 'node:fs';
import path from 'node:path';

export const MEMORY_FILE = 'work/방_기억.md';
const MAX_ITEMS = 40; // 이보다 많으면 오래된 것부터 뺀다
const NOTE_CHARS = 3000; // 팀원에게 주는 기억 글의 최대 길이 (한국어는 Claude 기준 100자에 약 106토큰 → 최대 약 3.2천 토큰)
const ITEM_CHARS = 300;
const PIN_RE = /^\s*(?:[-*>]\s*)?(?:\*\*)?(?:📌|기억\s*[:：])\s*(?:\*\*)?\s*(.+)$/;
const FORGET_RE = /^\s*기억\s*지우기\s*[:：]\s*(.+)$/;
const HEAD = '# 방 기억 (📌)\n\n서버가 대화의 📌 줄을 모은 것입니다. 모든 팀원이 매번 읽습니다. 직접 고쳐도 됩니다.\n\n';

const norm = (t) => String(t).replace(/\s+/g, ' ').replace(/[.。!]+$/, '').trim().toLowerCase();

// 메시지 글에서 기억할 줄을 찾는다 (한 메시지에서 최대 5줄)
export function pinsIn(text) {
  const out = [];
  let inCode = false;
  for (const line of String(text || '').split('\n')) {
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const m = line.match(PIN_RE);
    if (m && m[1].trim().length >= 4) out.push(m[1].replace(/\*\*$/, '').trim().slice(0, ITEM_CHARS));
    if (out.length >= 5) break;
  }
  return out;
}

export function forgetsIn(text) {
  return String(text || '').split('\n').map((l) => l.match(FORGET_RE)?.[1]?.trim()).filter((w) => w && w.length >= 2);
}

function readItems(base) {
  try {
    return fs.readFileSync(path.join(base, MEMORY_FILE), 'utf8').split('\n').filter((l) => /^- /.test(l));
  } catch {
    return [];
  }
}

function writeItems(base, items) {
  const file = path.join(base, MEMORY_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, HEAD + items.join('\n') + (items.length ? '\n' : ''), 'utf8');
}

// 메시지 하나를 보고 기억을 더하거나 뺀다. 바뀐 수를 돌려준다.
export function rememberFrom(base, msg, who = '') {
  const text = String(msg?.text || '');
  if (!/📌|기억\s*[:：]|기억\s*지우기/.test(text)) return { added: 0, removed: 0 };
  let items = readItems(base);
  let removed = 0;
  if (msg.authorKind === 'user') {
    for (const w of forgetsIn(text)) {
      const before = items.length;
      items = items.filter((l) => !l.toLowerCase().includes(w.toLowerCase()));
      removed += before - items.length;
    }
  }
  const seen = new Set(items.map((l) => norm(l.replace(/^- \S+ [^:]*: /, '').replace(/ \(#\d+\)$/, ''))));
  const day = new Date().toISOString().slice(0, 10);
  let added = 0;
  for (const p of pinsIn(text.replace(/^\s*기억\s*지우기.*$/gm, ''))) {
    if (seen.has(norm(p))) continue;
    seen.add(norm(p));
    items.push(`- ${day} ${who || '?'}: ${p}${msg.id ? ` (#${msg.id})` : ''}`);
    added += 1;
  }
  if (!added && !removed) return { added, removed };
  if (items.length > MAX_ITEMS) items = items.slice(items.length - MAX_ITEMS);
  writeItems(base, items);
  return { added, removed };
}

// 팀원 안내에 넣을 기억 글 (없으면 빈 글). 길면 최근 것을 남긴다.
export function memoryNote(base) {
  const items = readItems(base);
  if (!items.length) return '';
  const keep = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (used + items[i].length > NOTE_CHARS) break;
    used += items[i].length;
    keep.unshift(items[i]);
  }
  return [
    `[이 방의 기억 (📌) — 사용자가 정한 것과 이 방에서 배운 것. 대화 기록에 안 보여도 반드시 따른다. 파일: ${MEMORY_FILE}]`,
    ...keep,
    ...(keep.length < items.length ? [`(오래된 기억 ${items.length - keep.length}개는 파일에 있다)`] : []),
  ].join('\n');
}
