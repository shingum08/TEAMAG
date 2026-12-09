// Team AG 저장소: 방, 참여 팀원, 메시지, 팀원별 대화 세션, 읽음 위치.
// Node.js에 들어 있는 SQLite(node:sqlite)를 써서 따로 설치할 것이 없다.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PATHS, ensureFolders } from './paths.mjs';

// Node 버전에 따라 나오는 "실험 기능" 경고는 숨긴다.
const originalEmit = process.emit;
process.emit = function (name, data, ...args) {
  if (name === 'warning' && data?.name === 'ExperimentalWarning' && /SQLite/i.test(String(data.message))) return false;
  return originalEmit.call(this, name, data, ...args);
};
const { DatabaseSync } = await import('node:sqlite');

ensureFolders();
const db = new DatabaseSync(path.join(PATHS.data, 'teamag.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,              -- 'group' | 'dm'
    folder TEXT NOT NULL,            -- workspace 안의 방 폴더 이름
    created_at TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS room_members (
    room_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    PRIMARY KEY (room_id, member_id)
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL,
    author_kind TEXT NOT NULL,       -- 'user' | 'agent' | 'system'
    author_id TEXT,
    text TEXT NOT NULL DEFAULT '',
    attachments TEXT,                -- JSON: [{name, path, size}]
    files TEXT,                      -- JSON: [{path, size}]
    meta TEXT,                       -- JSON: 모델, 걸린 시간, 토큰 등
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_room ON messages (room_id, id);
  CREATE TABLE IF NOT EXISTS sessions (
    room_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    session_id TEXT,
    last_seen_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, member_id)
  );
  CREATE TABLE IF NOT EXISTS reads (
    room_id TEXT PRIMARY KEY,
    last_read_id INTEGER NOT NULL DEFAULT 0
  );
  -- 단체방 프로젝트: 킥오프 질문·답변, 브리프, 작업 보드, 팀원별 모델 배정
  CREATE TABLE IF NOT EXISTS projects (
    room_id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    goal TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,            -- asking | answering | planning | approval | running | reviewing | reviewed | done
    data TEXT NOT NULL DEFAULT '{}', -- JSON: questions, answers, brief, tasks, models, history
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);
// 스레드 열 추가 (이전 버전 DB도 그대로 쓴다)
if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'thread_id')) {
  db.exec('ALTER TABLE messages ADD COLUMN thread_id INTEGER');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages (room_id, thread_id)');
// 디자인 함께 만들기 기록: 라운드별 작성자·고칠 점·반영 수·사용량, 고른 방향 (개선 판단의 근거)
db.exec(`
  CREATE TABLE IF NOT EXISTS design_rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL, stamp TEXT NOT NULL, round INTEGER NOT NULL,
    writer TEXT, must_fix INTEGER DEFAULT 0, resolved INTEGER DEFAULT 0,
    calls INTEGER DEFAULT 0, tokens INTEGER DEFAULT 0,
    shot TEXT, note TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_design_rounds_stamp ON design_rounds(stamp);
  CREATE TABLE IF NOT EXISTS design_choice (
    stamp TEXT PRIMARY KEY, room_id TEXT, chosen TEXT, rejected TEXT,
    note TEXT, final_html TEXT, created_at TEXT NOT NULL
  );
`);

const now = () => new Date().toISOString();
const parse = (s) => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

function rowToMessage(r) {
  if (!r) return null;
  return {
    id: r.id,
    roomId: r.room_id,
    authorKind: r.author_kind,
    authorId: r.author_id,
    text: r.text,
    attachments: parse(r.attachments) || [],
    files: parse(r.files) || [],
    meta: parse(r.meta) || {},
    threadId: r.thread_id ?? null,
    createdAt: r.created_at,
  };
}

// ---- 방 ----
export function listRooms() {
  const rooms = db.prepare('SELECT * FROM rooms ORDER BY pinned DESC, created_at ASC').all();
  const members = db.prepare('SELECT room_id, member_id FROM room_members').all();
  const last = db
    .prepare('SELECT m.* FROM messages m JOIN (SELECT room_id, MAX(id) mid FROM messages GROUP BY room_id) x ON m.id = x.mid')
    .all();
  const reads = db.prepare('SELECT * FROM reads').all();
  const unread = db
    .prepare(
      `SELECT m.room_id, COUNT(*) c FROM messages m LEFT JOIN reads r ON r.room_id = m.room_id
       WHERE m.author_kind = 'agent' AND m.id > COALESCE(r.last_read_id, 0) GROUP BY m.room_id`,
    )
    .all();
  const byRoom = (arr, key = 'room_id') => arr.reduce((acc, x) => ((acc[x[key]] = acc[x[key]] || []).push(x), acc), {});
  const mem = byRoom(members);
  const lastBy = Object.fromEntries(last.map((m) => [m.room_id, rowToMessage(m)]));
  const readBy = Object.fromEntries(reads.map((r) => [r.room_id, r.last_read_id]));
  const unreadBy = Object.fromEntries(unread.map((u) => [u.room_id, u.c]));
  return rooms.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    folder: r.folder,
    pinned: Boolean(r.pinned),
    createdAt: r.created_at,
    memberIds: (mem[r.id] || []).map((x) => x.member_id),
    lastMessage: lastBy[r.id] || null,
    lastReadId: readBy[r.id] || 0,
    unread: unreadBy[r.id] || 0,
  }));
}

export function getRoom(id) {
  return listRooms().find((r) => r.id === id) || null;
}

// 방 폴더 이름: 사람이 알아보기 쉽게 방 이름 + 짧은 구분자
function folderName(name, kind, roomId) {
  const safe = String(name).replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 40) || 'room';
  return kind === 'dm' ? `1대1_${safe}` : `${safe}_${roomId.slice(0, 4)}`;
}

export function createRoom({ name, kind = 'group', memberIds = [], id }) {
  const roomId = id || randomUUID();
  db.prepare('INSERT INTO rooms (id, name, kind, folder, created_at) VALUES (?, ?, ?, ?, ?)').run(
    roomId,
    name,
    kind,
    folderName(name, kind, roomId),
    now(),
  );
  setRoomMembers(roomId, memberIds);
  return getRoom(roomId);
}

export function updateRoom(id, { name, pinned }) {
  if (typeof name === 'string' && name.trim()) db.prepare('UPDATE rooms SET name = ? WHERE id = ?').run(name.trim(), id);
  if (typeof pinned === 'boolean') db.prepare('UPDATE rooms SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
  return getRoom(id);
}

export function setRoomMembers(roomId, memberIds) {
  db.prepare('DELETE FROM room_members WHERE room_id = ?').run(roomId);
  const ins = db.prepare('INSERT OR IGNORE INTO room_members (room_id, member_id) VALUES (?, ?)');
  for (const m of new Set(memberIds)) ins.run(roomId, m);
}

export function deleteRoom(id) {
  for (const t of ['messages', 'room_members', 'sessions', 'reads', 'projects']) db.prepare(`DELETE FROM ${t} WHERE room_id = ?`).run(id);
  db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
}

// ---- 메시지 ----
// v1.3 메시지가 저장될 때 알림을 받는 함수들 (방 기억 등 — 실패해도 저장은 그대로)
const addListeners = [];
export function onMessageAdded(fn) {
  addListeners.push(fn);
}

export function addMessage({ roomId, authorKind, authorId = null, text = '', attachments = [], files = [], meta = {}, threadId = null }) {
  const res = db
    .prepare(
      'INSERT INTO messages (room_id, author_kind, author_id, text, attachments, files, meta, created_at, thread_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(roomId, authorKind, authorId, text, JSON.stringify(attachments), JSON.stringify(files), JSON.stringify(meta), now(), threadId);
  const msg = getMessage(Number(res.lastInsertRowid));
  for (const fn of addListeners) {
    try { fn(msg); } catch (err) { console.warn(`[메시지 알림] ${err.message}`); }
  }
  return msg;
}

// ---- 스레드 (요청 하나에 달린 팀 대화) ----
// 채널 메시지(스레드 시작 글)에 달린 답글 수·마지막 시각·참여자
export function threadSummaries(roomId, rootIds) {
  if (!rootIds.length) return {};
  const marks = rootIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT thread_id, COUNT(*) c, MAX(created_at) last_at, GROUP_CONCAT(DISTINCT author_id) authors
       FROM messages WHERE room_id = ? AND thread_id IN (${marks}) GROUP BY thread_id`,
    )
    .all(roomId, ...rootIds);
  return Object.fromEntries(
    rows.map((r) => [r.thread_id, { count: r.c, lastAt: r.last_at, authors: String(r.authors || '').split(',').filter(Boolean) }]),
  );
}

export function threadSummary(roomId, rootId) {
  return { roomId, rootId, ...(threadSummaries(roomId, [rootId])[rootId] || { count: 0, lastAt: null, authors: [] }) };
}

export function listThread(roomId, rootId) {
  const root = getMessage(rootId);
  if (!root || root.roomId !== roomId) return null;
  const replies = db.prepare('SELECT * FROM messages WHERE room_id = ? AND thread_id = ? ORDER BY id ASC LIMIT 500').all(roomId, rootId).map(rowToMessage);
  return { root, replies };
}

// 메시지 meta에 값을 덧붙인다 (예: 사용자 평가 👍/👎)
export function patchMessageMeta(id, patch) {
  const msg = getMessage(id);
  if (!msg) return null;
  const meta = { ...msg.meta, ...patch };
  db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify(meta), id);
  return getMessage(id);
}

export function getMessage(id) {
  return rowToMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id));
}

// 채널 메시지만 (스레드 답글은 스레드 창에서 따로 불러온다). 스레드 시작 글에는 답글 요약을 붙인다.
export function listMessages(roomId, { before, limit = 60 } = {}) {
  const rows = before
    ? db.prepare('SELECT * FROM messages WHERE room_id = ? AND thread_id IS NULL AND id < ? ORDER BY id DESC LIMIT ?').all(roomId, before, limit)
    : db.prepare('SELECT * FROM messages WHERE room_id = ? AND thread_id IS NULL ORDER BY id DESC LIMIT ?').all(roomId, limit);
  const list = rows.reverse().map(rowToMessage);
  const sums = threadSummaries(roomId, list.map((m) => m.id));
  for (const m of list) if (sums[m.id]) m.thread = sums[m.id];
  return list;
}

// 가장 최근 메시지 id (채널·스레드 모두)
export function latestMessageId(roomId) {
  return db.prepare('SELECT MAX(id) id FROM messages WHERE room_id = ?').get(roomId)?.id || 0;
}

export function messagesAfter(roomId, afterId, limit = 40) {
  const rows = db
    .prepare('SELECT * FROM messages WHERE room_id = ? AND id > ? ORDER BY id DESC LIMIT ?')
    .all(roomId, afterId, limit);
  const total = db.prepare('SELECT COUNT(*) c FROM messages WHERE room_id = ? AND id > ?').get(roomId, afterId).c;
  return { messages: rows.reverse().map(rowToMessage), skipped: Math.max(0, total - rows.length) };
}

export function roomFiles(roomId) {
  const rows = db
    .prepare("SELECT * FROM messages WHERE room_id = ? AND (files != '[]' OR attachments != '[]') ORDER BY id DESC LIMIT 300")
    .all(roomId)
    .map(rowToMessage);
  const out = new Map();
  for (const m of rows) {
    // stage: 채널에 올라간 최종 답의 파일 = final, 스레드(작업 과정)의 파일 = process
    const stage = m.threadId ? 'process' : 'final';
    for (const f of m.files) if (!out.has(f.path)) out.set(f.path, { ...f, kind: 'output', stage, finalReport: m.meta?.project === 'final', authorId: m.authorId, messageId: m.id, threadId: m.threadId, createdAt: m.createdAt });
    for (const a of m.attachments) if (!out.has(a.path)) out.set(a.path, { ...a, kind: 'upload', authorId: 'user', messageId: m.id, createdAt: m.createdAt });
  }
  return [...out.values()];
}

// ---- 팀원 세션 (방마다 팀원별로 대화를 이어간다) ----
export function getSession(roomId, memberId) {
  return db.prepare('SELECT * FROM sessions WHERE room_id = ? AND member_id = ?').get(roomId, memberId) || null;
}

// 세션 길이(ctx_tokens): 마지막 호출에서 모델이 읽은 맥락 크기. 너무 길면 새 세션으로 바꾼다.
try { db.exec('ALTER TABLE sessions ADD COLUMN ctx_tokens INTEGER'); } catch {}

// updated_at: 마지막으로 이 세션을 쓴 시각 (오래 쉬면 캐시가 식어 새로 시작한다). cost_total: 이 세션의 누적 비용
try { db.exec('ALTER TABLE sessions ADD COLUMN updated_at TEXT'); } catch {}
try { db.exec('ALTER TABLE sessions ADD COLUMN cost_total REAL'); } catch {}

export function saveSession(roomId, memberId, { sessionId, lastSeenId, ctxTokens = null, costTotal = null }) {
  db.prepare(
    `INSERT INTO sessions (room_id, member_id, session_id, last_seen_id, ctx_tokens, updated_at, cost_total) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(room_id, member_id) DO UPDATE SET session_id = excluded.session_id, last_seen_id = excluded.last_seen_id,
       ctx_tokens = COALESCE(excluded.ctx_tokens, sessions.ctx_tokens), updated_at = excluded.updated_at,
       cost_total = CASE WHEN excluded.session_id IS sessions.session_id THEN COALESCE(excluded.cost_total, sessions.cost_total) ELSE excluded.cost_total END`,
  ).run(roomId, memberId, sessionId ?? null, lastSeenId ?? 0, ctxTokens, new Date().toISOString(), costTotal);
}

// 업데이트 후 한 번: 길이를 모르는 기존 세션은 정리한다 (지난 기록은 방 대화로 다시 전달된다)
export function resetUnmeasuredSessions() {
  return db.prepare('UPDATE sessions SET session_id = NULL WHERE session_id IS NOT NULL AND ctx_tokens IS NULL').run().changes;
}

export function clearSession(roomId, memberId) {
  db.prepare('UPDATE sessions SET session_id = NULL, ctx_tokens = NULL, cost_total = NULL WHERE room_id = ? AND member_id = ?').run(roomId, memberId);
}

// ---- 읽음 ----
export function markRead(roomId, lastId) {
  db.prepare(
    `INSERT INTO reads (room_id, last_read_id) VALUES (?, ?)
     ON CONFLICT(room_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`,
  ).run(roomId, lastId);
}

// 처음 켤 때: 팀원별 1:1 방과 '전체 팀' 방을 만든다. 새 팀원이 추가되면 1:1 방도 만든다.
export function ensureDefaultRooms(members) {
  const existing = new Set(db.prepare('SELECT id FROM rooms').all().map((r) => r.id));
  for (const m of members) {
    const id = `dm-${m.id}`;
    if (!existing.has(id)) createRoom({ id, name: m.name, kind: 'dm', memberIds: [m.id] });
    else db.prepare('UPDATE rooms SET name = ? WHERE id = ?').run(m.name, id);
  }
  if (!existing.has('team-all')) {
    createRoom({ id: 'team-all', name: '전체 팀', kind: 'group', memberIds: members.map((m) => m.id) });
    db.prepare('UPDATE rooms SET pinned = 1 WHERE id = ?').run('team-all');
  }
}

// ---- 프로젝트 ----
function rowToProject(r) {
  if (!r) return null;
  return { roomId: r.room_id, title: r.title, goal: r.goal, status: r.status, ...(parse(r.data) || {}), createdAt: r.created_at, updatedAt: r.updated_at };
}

export function getProject(roomId) {
  return rowToProject(db.prepare('SELECT * FROM projects WHERE room_id = ?').get(roomId));
}

export function listProjects() {
  return db.prepare('SELECT * FROM projects').all().map(rowToProject);
}

// 프로젝트를 새로 시작한다. 같은 방의 이전 프로젝트는 기록(history)으로 옮긴다.
export function startProject(roomId, { title, goal }) {
  const prev = getProject(roomId);
  const history = prev ? [...(prev.history || []), { title: prev.title, goal: prev.goal, status: prev.status, brief: prev.brief || '', endedAt: now() }].slice(-10) : [];
  const t = now();
  db.prepare(
    `INSERT INTO projects (room_id, title, goal, status, data, created_at, updated_at) VALUES (?, ?, ?, 'asking', ?, ?, ?)
     ON CONFLICT(room_id) DO UPDATE SET title = excluded.title, goal = excluded.goal, status = 'asking', data = excluded.data,
       created_at = excluded.created_at, updated_at = excluded.updated_at`,
  ).run(roomId, title, goal, JSON.stringify({ history }), t, t);
  return getProject(roomId);
}

// 상태와 데이터 일부를 바꾼다.
export function updateProject(roomId, { status, title, ...patch } = {}) {
  const cur = getProject(roomId);
  if (!cur) return null;
  const { roomId: _r, title: _t, goal: _g, status: _s, createdAt: _c, updatedAt: _u, ...data } = cur;
  const next = { ...data, ...patch };
  db.prepare('UPDATE projects SET status = ?, title = ?, data = ?, updated_at = ? WHERE room_id = ?').run(
    status || cur.status,
    title || cur.title,
    JSON.stringify(next),
    now(),
    roomId,
  );
  return getProject(roomId);
}

// ---- 디자인 함께 만들기 기록 ----
export function addDesignRound(r) {
  db.prepare(
    'INSERT INTO design_rounds (room_id, stamp, round, writer, must_fix, resolved, calls, tokens, shot, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(r.room_id, r.stamp, r.round, r.writer || null, r.must_fix || 0, r.resolved || 0, r.calls || 0, r.tokens || 0, r.shot || null, r.note || null, now());
}
export function listDesignRounds(stamp) {
  return db.prepare('SELECT * FROM design_rounds WHERE stamp = ? ORDER BY round, id').all(stamp);
}
export function addDesignChoice(r) {
  db.prepare(
    `INSERT INTO design_choice (stamp, room_id, chosen, rejected, note, final_html, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(stamp) DO UPDATE SET chosen = excluded.chosen, rejected = excluded.rejected, note = excluded.note,
       final_html = COALESCE(excluded.final_html, design_choice.final_html)`,
  ).run(r.stamp, r.room_id || null, r.chosen || null, r.rejected || null, r.note || null, r.final_html || null, now());
}
export function setDesignFinal(stamp, finalHtml) {
  db.prepare('UPDATE design_choice SET final_html = ? WHERE stamp = ?').run(finalHtml, stamp);
}
// 방향(축)별로 선택된 횟수 — 나중에 library/design/wins 후보를 고르는 근거
export function designChoiceStats() {
  return db.prepare('SELECT chosen, COUNT(*) AS n FROM design_choice GROUP BY chosen ORDER BY n DESC').all();
}

// 팀원 프로필: 실제 기록에서만 계산한다 (꾸민 숫자 없음)
export function memberProfile(memberId) {
  const rows = db.prepare("SELECT id, room_id, text, files, meta, thread_id, created_at FROM messages WHERE author_kind = 'agent' AND author_id = ? ORDER BY id DESC").all(memberId);
  const rooms = new Set();
  const seen = new Set();
  const works = [];
  let done = 0;
  let checked = 0;
  let passed = 0;
  let firstPass = 0;
  let ratioSum = 0;
  let ratioN = 0;
  for (const r of rows) {
    rooms.add(r.room_id);
    const meta = parse(r.meta) || {};
    if (!r.thread_id && !meta.phase) done++;
    const q = meta.quality;
    if (q && typeof q === 'object') {
      checked++;
      if (q.pass) passed++;
      if (q.pass && !q.revised) firstPass++;
      const m = String(q.score || '').match(/(\d+)\/(\d+)/);
      if (m && +m[2] > 0) { ratioSum += Math.min(1, +m[1] / +m[2]); ratioN++; }
    }
    for (const f of parse(r.files) || []) {
      const key = `${r.room_id}|${f.path}`;
      if (!f.path || seen.has(key)) continue;
      seen.add(key);
      if (works.length < 6) works.push({ roomId: r.room_id, path: f.path, size: f.size || 0, messageId: r.id, createdAt: r.created_at });
    }
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
  return {
    done,
    files: seen.size,
    rooms: rooms.size,
    checked,
    passRate: pct(passed, checked),
    firstPassRate: pct(firstPass, checked),
    checklist: ratioN ? Math.round((ratioSum / ratioN) * 100) : null,
    lastAt: rows[0]?.created_at || null,
    works,
  };
}
