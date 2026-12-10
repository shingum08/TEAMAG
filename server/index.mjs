// Team AG 로컬 서버 (2단계: 팀으로 일하기)
// - 킥오프 회의 → 브리프·작업 보드·팀원별 모델 배정 → 사용자 승인 → 진행 → 최종 검수
// - 단체방·1:1방, 대화 저장, @멘션 협업, 방별 프로젝트 폴더
// - 웹 검색·웹 페이지 읽기, 파일 첨부, 결과물 미리보기, 명령 실행 승인
// - 실시간 화면 갱신(SSE), 사용량 표시
import './log.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { PATHS, ensureFolders, loadSettings } from './paths.mjs';
import { createPersona, updatePersona, removePersona, resetPersona, personaTemplates, loadPersonas, publicMember, readCompany, writeCompany } from './personas.mjs';
import { penpotLive } from './penpot.mjs';
import { toolsFor, setConcurrency, concurrencyState, getLastRateLimit, usingApiKey, getMcpStatus, getDataKeys, setAnthropicKey } from './claude.mjs';
import { summarizeUsage } from './usage.mjs';
import { listApprovals, decideApproval, onApprovalsChange } from './approvals.mjs';
import * as db from './db.mjs';
import * as orch from './orchestrator.mjs';
import * as projects from './projects.mjs';
import { getPrefs, setPrefs } from './prefs.mjs';
import { randomProfile } from './names.mjs';
import { chooseDesign, cancelDesignChoices } from './designRelay.mjs';
import { addClient, broadcast } from './events.mjs';
import { autostartState, setAutostart, buildPackage, packageVersion } from './install.mjs';
import { geminiInfo, connectGemini } from './gemini.mjs';
import { calibrate, getCalib } from './usageMeter.mjs';
import { PLANS, planAt, planHistory, setPlan } from './plan.mjs';
import { ensureRoomDir, resolveInDir, saveUpload, fileInfo, contentTypeFor, UPLOADS_DIR } from './workspace.mjs';

const settings = loadSettings();
setConcurrency(settings.proMode?.maxConcurrentMembers ?? 6);
orch.configure(settings.chat || {});
projects.configureProjects({ plan: settings.plan, models: settings.models || {}, chat: settings.chat || {} });
projects.recoverProjects();
ensureFolders();
// 업데이트 후 한 번: '디자인 방향 직접 고르기'를 켠다 (꺼져 있어 사용자가 원한 시안 대신 팀장 선택으로 진행되던 문제). 이후 끄면 그대로 둔다.
{
  const flag = path.join(PATHS.data, '.owner_gate_v1');
  if (!fs.existsSync(flag)) {
    try {
      if (!getPrefs().designRelayOwnerGate) {
        setPrefs({ designRelayOwnerGate: true });
        console.log('[설정] 디자인 방향을 직접 고를 수 있게 켰습니다. 팀 운영 설정에서 끌 수 있어요.');
      }
      fs.writeFileSync(flag, new Date().toISOString());
    } catch (err) {
      console.warn('[설정] 디자인 방향 고르기 켜기 건너뜀:', err.message);
    }
  }
}
// 업데이트 후 한 번: 길이를 모르는 기존 세션은 새로 시작하게 한다 (지나치게 길어진 세션이 짧은 요청에도 사용량을 크게 쓰던 문제)
{
  const flag = path.join(PATHS.data, '.session_ctx_v1');
  if (!fs.existsSync(flag)) {
    try {
      const n = db.resetUnmeasuredSessions();
      fs.writeFileSync(flag, new Date().toISOString());
      if (n) console.log(`[세션] 길이를 모르는 기존 대화 세션 ${n}개를 정리했습니다. 다음 요청부터 최근 대화만 이어서 전달합니다.`);
    } catch (err) {
      console.warn('[세션] 정리 건너뜀:', err.message);
    }
  }
}
db.ensureDefaultRooms(loadPersonas());
joinNewBuiltinMembers();

// 업데이트로 새 기본 팀원이 생기면 '전체 팀' 방에 한 번만 넣는다 (사용자가 뺀 팀원은 다시 넣지 않는다)
function joinNewBuiltinMembers() {
  const file = path.join(PATHS.data, 'known_members.json');
  const builtins = loadPersonas().filter((m) => !m.custom).map((m) => m.id);
  let known = null;
  try {
    known = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    known = null;
  }
  // 이 기능이 생기기 전 설치본: 이번 업데이트에서 새로 생긴 디자이너들만 새 팀원으로 본다
  if (!Array.isArray(known)) known = builtins.filter((id) => !['designer_graphic', 'designer_minimal'].includes(id));
  const fresh = builtins.filter((id) => !known.includes(id));
  if (fresh.length) {
    const team = db.getRoom('team-all');
    if (team) db.setRoomMembers('team-all', [...team.memberIds, ...fresh.filter((id) => !team.memberIds.includes(id))]);
    console.log(`[팀원] 새 기본 팀원을 전체 팀에 추가: ${fresh.join(', ')}`);
  }
  try {
    fs.writeFileSync(file, JSON.stringify([...new Set([...known, ...builtins])], null, 2), 'utf8');
  } catch {
    /* 기록 실패는 무시 */
  }
}

const port = Number(process.env.TEAM_AG_PORT || settings.port || 3939);
const appUrl = `http://localhost:${port}`;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
// 영상·소리 파일은 촬영본이 커서 따로 200MB까지 받는다 (영상 편집자가 쓴다)
const MAX_MEDIA_UPLOAD_BYTES = 200 * 1024 * 1024;
const isMediaName = (name) => /\.(mp4|mov|m4v|webm|mkv|mp3|m4a|wav|aac)$/i.test(String(name || ''));

onApprovalsChange((approvals) => broadcast('approvals', approvals));

// ---- 도우미 ----
function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function readRaw(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(httpError(413, `파일이 너무 큽니다. ${Math.round(maxBytes / 1024 / 1024)}MB 이하만 보낼 수 있습니다.`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readRaw(req, 300000);
  try {
    return buf.length ? JSON.parse(buf.toString('utf8')) : {};
  } catch {
    throw httpError(400, '요청 형식(JSON)이 올바르지 않습니다.');
  }
}

// 다른 사이트나 결과물 HTML이 몰래 API를 호출하지 못하게 막는다.
function isTrustedPost(req) {
  if (req.headers['x-teamag'] !== '1') return false;
  const origin = req.headers.origin;
  return !origin || origin === appUrl || origin === `http://127.0.0.1:${port}`;
}

function statusPayload() {
  return {
    stage: '2',
    models: projects.allowedModels(),
    prefs: getPrefs(),
    stageLabels: projects.STAGE_LABEL,
    plan: settings.plan,
    concurrency: concurrencyState(),
    usingApiKey: usingApiKey(),
    mcp: getMcpStatus(),
    penpotLive: penpotLive(),
    dataKeys: Object.fromEntries(Object.entries(getDataKeys()).map(([k, v]) => [k, Boolean(v)])),
    usage: summarizeUsage(getLastRateLimit()),
    alerts: settings.usageAlerts,
    workspace: PATHS.workspace,
    maxRuns: settings.chat?.maxAgentRunsPerRequest ?? 10,
    autostart: autostartState(),
    ai: { provider: getPrefs().aiProvider || 'claude', gemini: geminiInfo(), claudeApiKey: usingApiKey() },
    usageCalib: getCalib(),
    plan: { current: planAt(), label: PLANS[planAt()].label, mult: PLANS[planAt()].mult, history: planHistory() },
    version: packageVersion(),
  };
}

// 팀원이 바뀌면: 1:1 방을 맞추고, 새 팀원은 '전체 팀' 방에 넣고, 없어진 팀원은 방에서 뺀다.
function afterMembersChange({ added, removed } = {}) {
  const members = loadPersonas();
  db.ensureDefaultRooms(members);
  const valid = new Set(members.map((m) => m.id));
  for (const r of db.listRooms()) {
    if (r.kind === 'dm') {
      if (!valid.has(r.memberIds[0])) db.deleteRoom(r.id);
      continue;
    }
    let ids = r.memberIds.filter((id) => valid.has(id));
    if (added && r.id === 'team-all' && valid.has(added) && !ids.includes(added)) ids = [...ids, added];
    if (ids.length !== r.memberIds.length || ids.some((id, i) => id !== r.memberIds[i])) db.setRoomMembers(r.id, ids);
  }
  broadcast('members', { members: membersPayload(), allMembers: loadPersonas({ includeHidden: true }).map(publicMember) });
  broadcast('rooms', db.listRooms());
  if (removed) console.log(`[팀원] ${removed} 정리`);
}

function membersPayload() {
  return loadPersonas().map((m) => ({ ...publicMember(m), toolList: toolsFor(m.capabilities) }));
}

function requireRoom(id) {
  const room = db.getRoom(id);
  if (!room) throw httpError(404, '방을 찾을 수 없습니다.');
  return room;
}

const WEB_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/app.css': 'app.css',
  '/avatar.js': 'avatar.js',
  '/favicon.ico': 'teamag.ico',
  '/icon.svg': 'icon.svg',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/sw.js': 'sw.js',
  '/offline.html': 'offline.html',
  '/download': 'download.html',
  '/icon-192.png': 'icon-192.png',
  '/icon-512.png': 'icon-512.png',
};
// PC가 켜질 때 자동 시작으로 실행되면 창을 열지 않는다
const BACKGROUND = process.argv.includes('--background');
const WEB_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};

function serveWeb(res, name) {
  const full = path.join(PATHS.web, name);
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('파일을 찾을 수 없습니다.');
      return;
    }
    res.writeHead(200, { 'Content-Type': WEB_TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

// 방 폴더의 파일을 보여준다. HTML·SVG는 격리(sandbox)해서 앱 API에 접근하지 못하게 한다.
function serveRoomFile(res, roomId, relPath, download) {
  const room = db.getRoom(roomId);
  const base = room ? ensureRoomDir(room) : null;
  const full = base && relPath ? resolveInDir(base, relPath) : null;
  if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('파일을 찾을 수 없습니다.');
    return;
  }
  const type = contentTypeFor(full);
  const headers = {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox allow-scripts allow-popups allow-modals allow-forms',
  };
  if (download || type === 'application/octet-stream') {
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(full))}`;
  }
  // 영상·소리는 구간 요청(Range)을 받아야 재생 중 앞뒤로 넘길 수 있다
  const size = fs.statSync(full).size;
  const range = /^(video|audio)\//.test(type) ? String(res.req?.headers?.range || '').match(/^bytes=(\d*)-(\d*)$/) : null;
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(size - Number(range[2]), 0);
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, { ...headers, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(full, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, ...(/^(video|audio)\//.test(type) ? { 'Accept-Ranges': 'bytes', 'Content-Length': size } : {}) });
  fs.createReadStream(full).pipe(res);
}

function openAppWindow() {
  if (process.platform !== 'win32' || process.env.TEAM_AG_NO_BROWSER) return;
  if (settings.appWindow?.enabled !== false) {
    // 주소창 없는 앱 창(Edge 앱 모드). 실패하면 기본 브라우저로 연다.
    exec(`cmd /c start "" msedge --app=${appUrl} --window-size=1440,920`, (err) => {
      if (err) exec(`cmd /c start "" "${appUrl}"`);
    });
  } else {
    exec(`cmd /c start "" "${appUrl}"`);
  }
}

// ---- 라우팅 ----
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  const parts = pathname.split('/').filter(Boolean); // ['api','rooms',':id','messages']

  if (req.method === 'GET') {
    if (WEB_FILES[pathname]) return serveWeb(res, WEB_FILES[pathname]);
    if (pathname === '/api/events') return addClient(req, res);
    if (pathname === '/api/company') return sendJson(res, 200, { text: readCompany() });
    if (parts[0] === 'api' && parts[1] === 'members' && parts[3] === 'profile' && parts.length === 4) {
      const id = decodeURIComponent(parts[2]);
      if (!loadPersonas({ includeHidden: true }).some((m) => m.id === id)) return sendJson(res, 404, { error: '없는 팀원입니다' });
      return sendJson(res, 200, db.memberProfile(id));
    }
    if (pathname === '/api/random-profile') return sendJson(res, 200, randomProfile(loadPersonas({ includeHidden: true }).flatMap((m) => [m.nick, m.name])));
    if (pathname === '/api/bootstrap') {
      return sendJson(res, 200, {
        members: membersPayload(),
        allMembers: loadPersonas({ includeHidden: true }).map(publicMember),
        personaTemplates: personaTemplates(),
        rooms: db.listRooms(),
        jobs: orch.activeJobs(),
        approvals: listApprovals(),
        projects: db.listProjects(),
        status: statusPayload(),
      });
    }
    if (pathname === '/api/status') return sendJson(res, 200, statusPayload());
    if (pathname === '/download/TeamAG.zip') {
      // 설치판: 코드·실행 파일만 (내 데이터·키·작업 폴더는 넣지 않는다)
      const pkg = buildPackage();
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`TeamAG_설치판_v${pkg.version}.zip`)}` });
      return res.end(pkg.buffer);
    }
    if (pathname === '/api/rooms') return sendJson(res, 200, { rooms: db.listRooms() });
    if (parts[0] === 'api' && parts[1] === 'rooms' && parts[2] && parts[3] === 'messages') {
      requireRoom(parts[2]);
      const before = Number(url.searchParams.get('before')) || undefined;
      const limit = Math.min(Number(url.searchParams.get('limit')) || 60, 200);
      return sendJson(res, 200, { messages: db.listMessages(parts[2], { before, limit }) });
    }
    if (parts[0] === 'api' && parts[1] === 'rooms' && parts[2] && parts[3] === 'threads' && parts[4]) {
      requireRoom(parts[2]);
      const t = db.listThread(parts[2], Number(parts[4]));
      if (!t) throw httpError(404, '스레드를 찾을 수 없습니다.');
      return sendJson(res, 200, t);
    }
    if (parts[0] === 'api' && parts[1] === 'rooms' && parts[2] && parts[3] === 'files') {
      const room = requireRoom(parts[2]);
      const base = ensureRoomDir(room);
      const files = db
        .roomFiles(room.id)
        .map((f) => ({ ...f, ...(fileInfo(base, f.path) || { missing: true }) }))
        .filter((f) => !f.missing);
      return sendJson(res, 200, { files, folder: base });
    }
    if (parts[0] === 'files' && parts[1]) {
      const rel = parts.slice(2).map(decodeURIComponent).join('/');
      return serveRoomFile(res, decodeURIComponent(parts[1]), rel, url.searchParams.has('download'));
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }

  if (req.method === 'POST') {
    if (!isTrustedPost(req)) return sendJson(res, 403, { error: '허용되지 않은 요청입니다.' });

    if (pathname === '/api/rooms') {
      const body = await readJson(req);
      const name = String(body.name || '').trim().slice(0, 60);
      const valid = new Set(loadPersonas().map((m) => m.id));
      const memberIds = (Array.isArray(body.memberIds) ? body.memberIds : []).filter((id) => valid.has(id));
      if (!name) throw httpError(400, '방 이름을 입력하세요.');
      if (!memberIds.length) throw httpError(400, '팀원을 한 명 이상 고르세요.');
      const room = db.createRoom({ name, kind: 'group', memberIds });
      ensureRoomDir(room);
      broadcast('rooms', db.listRooms());
      return sendJson(res, 200, { room });
    }

    if (parts[0] === 'api' && parts[1] === 'rooms' && parts[2]) {
      const room = requireRoom(parts[2]);
      const action = parts[3];

      if (action === 'messages') {
        const body = await readJson(req);
        const text = String(body.text || '').trim();
        if (text.length > 20000) throw httpError(400, '메시지는 20,000자 이내로 보내주세요.');
        const base = ensureRoomDir(room);
        const attachments = (Array.isArray(body.attachments) ? body.attachments : [])
          .slice(0, 10)
          .map((a) => ({ name: String(a.name || path.basename(String(a.path || ''))), path: String(a.path || '') }))
          .filter((a) => a.path.startsWith(`${UPLOADS_DIR}/`) && fileInfo(base, a.path))
          .map((a) => ({ ...a, size: fileInfo(base, a.path).size }));
        if (!text && !attachments.length) throw httpError(400, '메시지를 입력하세요.');
        const result = orch.handleUserMessage(room.id, { text: text || '첨부 파일을 확인해 주세요.', attachments, threadId: body.threadId ? Number(body.threadId) : null });
        return sendJson(res, 200, result);
      }
      if (action === 'upload') {
        const name = decodeURIComponent(String(req.headers['x-filename'] || 'file'));
        const buf = await readRaw(req, isMediaName(name) ? MAX_MEDIA_UPLOAD_BYTES : MAX_UPLOAD_BYTES);
        if (!buf.length) throw httpError(400, '빈 파일입니다.');
        return sendJson(res, 200, saveUpload(ensureRoomDir(room), name, buf));
      }
      if (action === 'read') {
        const body = await readJson(req);
        db.markRead(room.id, Number(body.lastId) || 0);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'stop') {
        const cancelled = projects.cancelGeneration(room.id);
        const gates = cancelDesignChoices(room.id);
        return sendJson(res, 200, { stopped: orch.stopRoom(room.id) + (cancelled ? 1 : 0) + gates });
      }
      if (action === 'project') {
        const body = await readJson(req);
        const step = parts[4];
        if (step === 'kickoff') {
          const base = ensureRoomDir(room);
          const attachments = (Array.isArray(body.attachments) ? body.attachments : [])
            .slice(0, 10)
            .map((a) => ({ name: String(a.name || path.basename(String(a.path || ''))), path: String(a.path || '') }))
            .filter((a) => a.path.startsWith(`${UPLOADS_DIR}/`) && fileInfo(base, a.path))
            .map((a) => ({ ...a, size: fileInfo(base, a.path).size }));
          const unzipped = orch.withUnzipped(room, attachments);
          return sendJson(res, 200, {
            project: projects.startKickoff(room.id, body.goal, unzipped, {
              skipQuestions: body.skipQuestions !== false,
              autoApprove: body.autoApprove === true,
            }),
          });
        }
        if (step === 'answers') return sendJson(res, 200, { project: projects.submitAnswers(room.id, body.answers || {}) });
        if (step === 'replan') return sendJson(res, 200, { project: projects.replan(room.id, body.feedback) });
        if (step === 'approve') return sendJson(res, 200, { project: projects.approvePlan(room.id, body.models || {}) });
        if (step === 'review') return sendJson(res, 200, { project: projects.requestFinalReview(room.id) });
        if (step === 'finish') return sendJson(res, 200, { project: projects.finishProject(room.id) });
        if (step === 'resume') return sendJson(res, 200, { project: projects.resumeProject(room.id) });
        if (step === 'task') return sendJson(res, 200, { project: projects.setTaskStatus(room.id, String(body.id || ''), String(body.status || '')) });
        throw httpError(404, '없는 프로젝트 동작입니다.');
      }
      if (action === 'reset-member') {
        const body = await readJson(req);
        orch.resetMemberSession(room.id, String(body.memberId || ''));
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'update') {
        const body = await readJson(req);
        db.updateRoom(room.id, { name: room.kind === 'group' ? body.name : undefined, pinned: body.pinned });
        if (room.kind === 'group' && Array.isArray(body.memberIds)) {
          const valid = new Set(loadPersonas().map((m) => m.id));
          const ids = body.memberIds.filter((id) => valid.has(id));
          if (!ids.length) throw httpError(400, '팀원을 한 명 이상 남겨 주세요.');
          db.setRoomMembers(room.id, ids);
        }
        broadcast('rooms', db.listRooms());
        return sendJson(res, 200, { room: db.getRoom(room.id) });
      }
      if (action === 'delete') {
        if (room.kind !== 'group' || room.id === 'team-all') throw httpError(400, '이 방은 지울 수 없습니다.');
        orch.stopRoom(room.id);
        db.deleteRoom(room.id);
        broadcast('rooms', db.listRooms());
        return sendJson(res, 200, { ok: true });
      }
    }

    // ---- 팀원 만들기·고치기 ----
    if (pathname === '/api/personas') {
      const m = createPersona(await readJson(req));
      afterMembersChange({ added: m.id });
      return sendJson(res, 200, { member: publicMember(m) });
    }
    const personaMatch = pathname.match(/^\/api\/personas\/([\w-]+)\/(update|delete|reset|show)$/);
    if (personaMatch) {
      const [, id, op] = personaMatch;
      if (op === 'update') updatePersona(id, await readJson(req));
      else if (op === 'delete') removePersona(id);
      else if (op === 'reset') resetPersona(id);
      else updatePersona(id, { hidden: false });
      afterMembersChange({ removed: op === 'delete' ? id : null, added: op === 'show' ? id : null });
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/ai') {
      // AI 연결: 무료 체험판(Gemini 무료 키) 또는 Claude (이 PC 로그인 / Claude API 키)
      const body = await readJson(req);
      if (body.geminiKey) await connectGemini(body.geminiKey);
      if (typeof body.anthropicKey === 'string') setAnthropicKey(body.anthropicKey);
      if (body.provider === 'gemini' && !geminiInfo().connected) throw Object.assign(new Error('먼저 Gemini 키를 넣어 주세요.'), { status: 400 });
      if (['claude', 'gemini'].includes(body.provider)) setPrefs({ aiProvider: body.provider });
      const st = statusPayload();
      broadcast('status', st);
      return sendJson(res, 200, { ai: st.ai });
    }
    if (pathname === '/api/plan') {
      // 구독 플랜이 바뀌었을 때: 이 시각부터 사용량 %를 새 플랜 기준으로 환산한다
      const body = await readJson(req);
      setPlan(String(body.plan || ''));
      try { calibrate(); } catch {}
      const st = statusPayload();
      broadcast('status', st);
      return sendJson(res, 200, { plan: st.plan });
    }
    if (pathname === '/api/autostart') {
      const body = await readJson(req);
      return sendJson(res, 200, { autostart: await setAutostart(Boolean(body.on)) });
    }
    if (pathname === '/api/prefs') {
      const prefs = setPrefs(await readJson(req));
      broadcast('status', statusPayload());
      return sendJson(res, 200, { prefs });
    }

    // 회사·사용자 정보 (모든 팀원이 읽는다)
    if (pathname === '/api/company') {
      const body = await readJson(req);
      writeCompany(String(body.text ?? ''));
      return sendJson(res, 200, { ok: true });
    }

    // 디자인 함께 만들기: 사용자가 방향을 고른다 (기다리는 중인 잼에만)
    if (pathname === '/api/design/choose') {
      const body = await readJson(req);
      const ok = chooseDesign(String(body.stamp || ''), Number(body.choice), String(body.note || ''));
      return sendJson(res, ok ? 200 : 409, ok ? { ok: true } : { error: '이미 정해졌거나 시간이 지난 선택입니다.' });
    }

    const feedbackMatch = pathname.match(/^\/api\/messages\/(\d+)\/feedback$/);
    if (feedbackMatch) {
      const body = await readJson(req);
      const msg = db.getMessage(Number(feedbackMatch[1]));
      if (!msg || msg.authorKind !== 'agent') throw httpError(404, '평가할 수 없는 메시지입니다.');
      const value = [1, -1].includes(body.value) ? body.value : 0;
      const feedback = value ? { value, note: String(body.note || '').slice(0, 500), at: new Date().toISOString() } : null;
      const updated = db.patchMessageMeta(msg.id, { feedback });
      broadcast('message-update', updated);
      return sendJson(res, 200, { message: updated });
    }

    const approvalMatch = pathname.match(/^\/api\/approvals\/([\w-]+)$/);
    if (approvalMatch) {
      const body = await readJson(req);
      const ok = decideApproval(approvalMatch[1], body.allow === true);
      return sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: '이미 처리되었거나 없는 승인 요청입니다.' });
    }

    if (pathname === '/api/shutdown') {
      sendJson(res, 200, { ok: true });
      console.log('  화면에서 Team AG 끄기를 눌러 종료합니다.');
      setTimeout(() => process.exit(0), 300);
      return;
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }
  return sendJson(res, 405, { error: '지원하지 않는 요청입니다.' });
}

const server = http.createServer(async (req, res) => {
  try {
    await route(req, res);
  } catch (err) {
    if (!err.status) console.error('[서버 오류]', err);
    if (!res.headersSent) sendJson(res, err.status || 500, { error: String(err.message || err) });
  }
});

// 사용량 정보는 30초마다 보낸다. (작업이 끝나면 화면이 따로 다시 가져간다)
setInterval(() => broadcast('status', statusPayload()), 30000);
// 사용량 추정 보정: 쌓인 실제 5시간 사용량 기록으로 배율을 다시 맞춘다 (AI 사용 0)
try { const c = calibrate(); if (c.windows) console.log(`  사용량 보정: 실측 ${c.windows}구간, 배율 ${c.k}`); } catch {}
setInterval(() => { try { calibrate(); } catch {} }, 6 * 3600 * 1000);

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    // 이미 켜져 있으면 창만 다시 연다.
    try {
      const r = await fetch(`${appUrl}/api/status`);
      if (r.ok) {
        console.log('  Team AG가 이미 켜져 있어 창만 엽니다.');
        if (!BACKGROUND) openAppWindow();
        setTimeout(() => process.exit(0), 1500);
        return;
      }
    } catch {
      /* Team AG가 아닌 다른 프로그램 */
    }
    console.error(`\n[실행 실패] ${port}번 포트를 다른 프로그램이 쓰고 있습니다. config/settings.json의 port 값을 바꾸세요.\n`);
  } else {
    console.error('[실행 실패]', err.message);
  }
  process.exit(1);
});

// 지금은 내 PC에서만 접속한다. 휴대폰 접속은 3단계에서 Tailscale로 연다.
server.listen(port, '127.0.0.1', () => {
  console.log('');
  console.log('  Team AG가 켜졌습니다 (2단계: 팀으로 일하기)');
  console.log(`  주소: ${appUrl}`);
  console.log(`  팀원: ${loadPersonas().length}명 · 방: ${db.listRooms().length}개`);
  console.log(`  작업 폴더: ${PATHS.workspace}`);
  if (usingApiKey()) console.log('  주의: ANTHROPIC_API_KEY가 설정되어 있어 구독이 아닌 API 사용량으로 과금됩니다.');
  console.log('  끄려면 앱의 [Team AG 끄기]를 누르거나 이 창을 닫으세요.');
  console.log('');
  if (settings.openBrowserOnStart && !BACKGROUND) openAppWindow();
});
