// 단체방 협업 진행자.
// - 사용자가 @멘션한 팀원이 답한다. 단체방에서 멘션이 없으면 팀장이 받는다.
// - 팀원이 답변에 다른 팀원을 @멘션하면 그 팀원에게 일이 넘어간다 (팀 안의 대화 = 내부 메시지로 접어 보인다).
// - 맡긴 일이 모두 돌아오면 맡긴 팀원이 다시 불려 이어서 마무리한다 (이 답이 사용자에게 보이는 최종 보고).
// - 사용자 요청 하나당 팀원 호출 횟수에 상한, 5시간 사용량 상한을 둬서 사용량 폭주를 막는다.
// - runTask: 프로젝트 진행(projects.mjs)이 모델·도구·분량을 정해 팀원 한 명에게 일을 시킬 때 쓴다.
import { randomUUID } from 'node:crypto';
import * as db from './db.mjs';
import { ask, toolsFor, getLastRateLimit, CANVA_MCP, FIGMA_MCP, penpotMcp, dataMcp } from './claude.mjs';
import { summarizeUsage } from './usage.mjs';
import { getPrefs, freeMode } from './prefs.mjs';
import { PATHS } from './paths.mjs';
import { designSeedNote, conceptSeedNote } from './designSeed.mjs';
import { penpotStatus, penpotLive, penpotUrl } from './penpot.mjs';
import { exportToPenpot } from './penpotExport.mjs';
import { runDesignRelay } from './designRelay.mjs';
import { parseGrades, gradeModel, gradeGuide, classKey, shouldShareTopic, runTopicScan, takesBlock, runClassTeam, runCrossComments } from './teamwork.mjs';
import { loadPersonas, buildSystemPrompt, callName } from './personas.mjs';
import { designKind } from './designKind.mjs';
import { reviewField, fieldOf, qualityCheck, customerPanel, panelLine, panelFeedback, stripSystemLines, needsRevision, tidyRevision } from './craft.mjs';
import { codeChecks, codeLine, codeFeedback, needsCodeFix } from './codeChecks.mjs';
import { verifyNumbers, numberLine, needsNumberFix } from './numbers.mjs';
import { requestApproval, cancelApprovalsForJob } from './approvals.mjs';
import { ensureUnzipped, CONFIG_NAME, isTextFile } from './unzip.mjs';
import { loadTeams, teamRoster, findTeamCalls, teamMembers } from './teams.mjs';
import { convertDoc, DOC_EXT } from './docconvert.mjs';
import { codeMap } from './evidence.mjs';
import { SRC_TEXT, grepExcerpts, isTextAt, configPack, fetchRanges, counterNames, unseenNames, statusLine } from './evidence.mjs';
import { verifyRefs, needsRefFix, refLine, refFeedback } from './refs.mjs';
import { meterCtx, chainUsage, usageReport, tokensFor, ppOf, ppOfUsage } from './usageMeter.mjs';
import { planMult, planLabel } from './plan.mjs';
import { inspectHtml, visualIssues, visualLine, paletteOf, paletteDiff, colorDist, SKIN_MIN_DIFF, styleIssues, changeFromOriginal } from './visualCheck.mjs';
import { extractTokens, tokenTable, cssFromReply, sanitizeSkinCss, injectSkin, pickDirections } from './skins.mjs';
import { recordRequest, estimateRequest } from './requestHistory.mjs';
import { findRepoUrls, ensureRepo, repoPatches } from './repo.mjs';
import { rememberFrom, memoryNote, MEMORY_FILE } from './roomMemory.mjs';
import { ensureRoomDir, insideDir, toRel, changedFilesSince, fileInfo, UPLOADS_DIR, OUTPUTS_DIR } from './workspace.mjs';
import { broadcast } from './events.mjs';
import { projectModelFor, projectNote, applyTaskMarkers, onFinalReviewDone, onFinalReviewFailed } from './projects.mjs';
import path from 'node:path';
import fs from 'node:fs';

let settings = { maxAgentRunsPerRequest: 10, contextChars: 16000, contextMessages: 30 };
export function configure(chat = {}) {
  settings = { ...settings, ...chat };
}

const jobs = new Map(); // jobId → job
const chains = new Map(); // chainId → chain
const lanes = new Map(); // `${roomId}:${memberId}` → Promise (같은 방의 같은 팀원은 한 번에 하나씩)

const LEADER_ID = 'leader';

// v1.3 방 기억: 사용자 말과 팀장 답의 📌 줄을 서버가 방 기억 파일에 모은다 (AI 사용량 0)
db.onMessageAdded((msg) => {
  if (getPrefs().roomMemory === false) return;
  if (!(msg.authorKind === 'user' || (msg.authorKind === 'agent' && msg.authorId === LEADER_ID))) return;
  if (!/📌|기억\s*[:：]|기억\s*지우기/.test(msg.text || '')) return;
  const room = db.getRoom(msg.roomId);
  if (!room) return;
  const who = msg.authorKind === 'user' ? '사용자' : (membersById()[LEADER_ID]?.name || '팀장');
  const r = rememberFrom(ensureRoomDir(room), msg, who);
  if (msg.authorKind === 'user' && (r.added || r.removed)) {
    setTimeout(() => postSystem(room.id, `방 기억을 고쳤습니다: ${[r.added ? `${r.added}개 저장` : '', r.removed ? `${r.removed}개 지움` : ''].filter(Boolean).join(', ')} — 모든 팀원이 매번 읽습니다 (${MEMORY_FILE}).`, { memory: true }), 0);
  }
});
export const WORK_DIR = 'work'; // 중간 작업 파일 (스크립트, 미리보기, 섹션 초안) — 채팅 카드에는 안 보인다

// 채팅 안에서 팀원끼리 일을 주고받을 때 쓰는 모델과 상한 (사용량 절약)
const DELEGATE_MODEL = 'sonnet';
const DELEGATE_MAX_TURNS = 20;
const HEAVY_MAX_TURNS = 40; // 디자이너(화면 캡처)·개발처럼 단계가 많은 팀원
const CONTINUE_MAX_TURNS = 15; // 단계 한도에 닿았을 때 한 번 더 주는 마무리 단계
// v1.3 팀장은 Claude Code 기본 지침(확인하고 말하기·도구 쓰는 법) 위에 인격을 덧붙여 일한다 — 설정에서 끌 수 있다(전후 비교용)
const leaderPreset = (member) => (member?.id === LEADER_ID && getPrefs().leaderPreset !== false) || member?.id === 'solo'; // 혼자 모드는 늘 Claude Code 기본 지침 위에서 (1:1과 같은 조건)
const LEADER_MAX_TURNS = 12; // 팀장의 한 번 호출 안 단계 수
// 세션 길이 상한: 이어가던 대화가 이보다 길면 새 세션으로 시작한다 (최근 대화 30개는 방 기록으로 다시 전달).
// 긴 세션은 짧은 요청에도 전체를 다시 읽고, 캐시가 끊기면 전체를 다시 저장해서 사용량이 크게 든다.
export const SESSION_MAX_TOKENS = 100_000;
// 쉬는 동안 저장해 둔 대화(캐시)는 5분 정도면 만료된다. 그 뒤에 긴 세션을 이어 붙이면 지난 대화 전체를
// 다시 비싸게 써 넣는다 (팀장이 7.5분 기다린 뒤 21만 토큰을 Opus로 다시 넣은 일). 이럴 땐 최근 대화만 넘기고 새로 시작한다.
export const SESSION_COLD_MS = 5 * 60 * 1000;
export const SESSION_COLD_TOKENS = 30_000;
// 한 요청에서 팀원에게 Opus(·Fable)를 붙이는 것은 1명까지 (팀장 자신은 별도)
// 팀원 Opus는 한 요청에 1명까지 (설정 '팀원도 Opus 쓰기'를 끄면 0명).
// 재실행에서 개발 팀원 Opus가 전체의 41%였던 건 큰 소스를 직접 뒤졌기 때문 → 이제 탐색은 탐색원이 하고 Opus는 작은 기록으로 판단만 한다.
export const opusPerRequest = () => (getPrefs().memberOpus ? 1 : 0);
// 팀장 모델·노력은 왼쪽 아래 팀 운영 설정을 따른다 (프로젝트에서는 승인된 모델)
// 원칙 1: 팀장이 중심 — 기본 Opus·노력 높음 (왼쪽 아래 설정에서 바꿀 수 있다)
const leaderChatModel = () => gradeModel(getPrefs().leaderModel) || settings.leaderModel || 'opus';
const leaderEffort = () => getPrefs().leaderEffort || 'high';
// 디자이너가 쓰는 도구와 참고 자료
export const SHOT_SCRIPT = path.join(PATHS.root, 'tools', 'screenshot.mjs');
const LIBRARY_DIR = path.join(PATHS.root, 'library');
// 정해진 도구 스크립트 하나만 실행하는 명령인지 확인한다.
// 스크립트 경로는 따옴표로 감싼 경로이거나 띄어쓰기·옵션(-)이 없는 경로여야 하고(node --require 같은 옵션을 막는다),
// 경로와 인자 어디에도 명령을 잇는 기호(; & | ` $ > <)와 줄바꿈이 없어야 한다.
const toolCommand = (script, argPattern = '[^;&|`$><\\r\\n]+') => {
  const p = script.replace('.', '\\.');
  return new RegExp(`^\\s*node(\\.exe)?\\s+(?:"[^"\\r\\n;&|\`$><]*tools[\\\\/]${p}"|[^\\s"\\-;&|\`$><][^\\s";&|\`$><]*tools[\\\\/]${p}|tools[\\\\/]${p})\\s+${argPattern}$`, 'i');
};
// Canva 내보내기 파일 내려받기: node tools/fetch.mjs <canva 주소> <저장 경로> (스크립트가 canva.com 주소만 받는다)
export const FETCH_SCRIPT = path.join(PATHS.root, 'tools', 'fetch.mjs');
const FETCH_RE = toolCommand('fetch.mjs', '"?https:\\/\\/[^\\s"$`\\\\;&|><]+"?\\s+[^;&|`$><\\r\\n]+');
const isFetchCommand = (cmd) => FETCH_RE.test(String(cmd || ''));
const canvaOn = (member) => member.capabilities.includes('canva') && getPrefs().canva !== false && !freeMode();
const figmaOn = (member) => member.capabilities.includes('figma') && getPrefs().figma !== false && !freeMode();
// v1.5 키(주소)가 있을 때만 · v1.6.3 서버가 확인한 "연결된 탭"이 있을 때만 (없으면 도구가 실패해 사용량만 버린다)
const penpotOn = (member) => member.capabilities.includes('penpot') && getPrefs().penpot !== false && !freeMode() && Object.keys(penpotMcp()).length > 0 && penpotLive()?.connected === true;
const DATA_CAPS = ['law', 'dart', 'kosis'];
const dataCapsOf = (member) => DATA_CAPS.filter((c) => member.capabilities.includes(c));
const mcpFor = (member) => {
  const out = { ...(canvaOn(member) ? CANVA_MCP : {}), ...(figmaOn(member) ? FIGMA_MCP : {}), ...(penpotOn(member) ? penpotMcp() : {}), ...dataMcp(dataCapsOf(member)) };
  return Object.keys(out).length ? out : null;
};
// 영상 도구: node tools/video.mjs <명령> ... (분석·무음 컷·자막·배경음·세로 변환·릴스)
export const VIDEO_SCRIPT = path.join(PATHS.root, 'tools', 'video.mjs');
const VIDEO_RE = toolCommand('video.mjs', '(check|analyze|subtitle|cut|burn|music|vertical|reels)\\b[^;&|`$><\\r\\n]*');
const isVideoCommand = (cmd) => VIDEO_RE.test(String(cmd || ''));
const SHOT_RE = toolCommand('screenshot.mjs');
const isShotCommand = (cmd) => SHOT_RE.test(String(cmd || ''));
// v1.2 사진 찾기: node tools/photo.mjs "<검색어>" <저장 폴더> [개수] [cc0|by] (Openverse, 공개 라이선스만)
export const PHOTO_SCRIPT = path.join(PATHS.root, 'tools', 'photo.mjs');
const PHOTO_RE = toolCommand('photo.mjs', '"[^"`$\\r\\n;&|><]{1,80}"\\s+[^\\s;&|`$><"]+(\\s+\\d{1,2})?(\\s+(cc0|by))?\\s*');
export const isPhotoCommand = (cmd) => PHOTO_RE.test(String(cmd || ''));

// 디자이너로 보는 팀원: 화면 캡처 능력이 있거나 디자이너를 바탕으로 만든 팀원
export const isDesigner = (m) => Boolean(m && (m.capabilities?.includes('shot') || m.base === 'designer'));
// 디자인 잼 최대 인원 (설정에서 0·1이면 끈다)
const jamSize = () => (freeMode() ? 0 : Math.max(0, Math.min(3, Number(getPrefs().designJamSize ?? 3))));

// ---------- 사용량 상한 ----------
export function fiveHourPercent() {
  const sub = summarizeUsage(getLastRateLimit())?.subscription || {};
  // 마지막으로 받은 값이 이미 초기화 시각을 지났으면 0으로 본다 (밤에 받은 80%가 아침까지 남아 있던 문제)
  const r = Number(sub.fiveHourResetsAt);
  if (r && (r < 1e12 ? r * 1000 : r) < Date.now()) return 0;
  return sub.fiveHour ?? null;
}
export function usageBlocked() {
  if (freeMode()) return null; // 무료 체험판은 Claude 5시간 사용량과 무관
  const limit = getPrefs().pauseAtFiveHour;
  const now = fiveHourPercent();
  return limit > 0 && now !== null && now >= limit ? { now, limit } : null;
}

// 자동 승인이어도 항상 막는 명령 (디스크·시스템을 망가뜨릴 수 있는 것)
const DANGEROUS = [
  /\b(format|diskpart|mkfs|fdisk|bcdedit|vssadmin|cipher\s+\/w)\b/i,
  /\b(shutdown|restart-computer|stop-computer)\b/i,
  /\breg(\.exe)?\s+delete\b/i,
  /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~|\$home|c:)(\s|$|\\|\/\*)/i,
  /remove-item[^|;]*-recurse[^|;]*\s(c:\\?|~|\$home|\$env:userprofile)(\\)?(\s|$)/i,
  /\b(rd|rmdir|del|erase)\s+\/[sq][^|;]*\s(c:\\?|%userprofile%|%systemroot%)(\\)?(\s|$)/i,
];
function isDangerous(toolName, input) {
  if (toolName !== 'Bash' && toolName !== 'PowerShell') return false;
  const cmd = String(input?.command || '');
  return DANGEROUS.some((re) => re.test(cmd));
}

// ---------- 도우미 ----------
function membersById() {
  // 숨김 팀원은 빼되, 비교 실험용 '혼자 모드'(solo)는 부를 수 있게 둔다 (팀 목록·검토 계획에는 hidden이라 들어가지 않는다)
  return Object.fromEntries(loadPersonas({ includeHidden: true }).filter((m) => !m.hidden || m.id === 'solo').map((m) => [m.id, m]));
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 텍스트에서 @멘션된 방 팀원을 찾는다. 코드 블록 안의 @는 무시한다.
export function findMentions(text, roomMembers) {
  let body = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const found = [];
  const candidates = [];
  for (const m of roomMembers) {
    const aliases = new Set([m.name, m.name.replace(/[\s·]/g, ''), m.id, m.nick, m.nick && m.nick.replace(/\s/g, '')]);
    for (const a of aliases) if (a) candidates.push({ m, a });
  }
  candidates.sort((x, y) => y.a.length - x.a.length);
  for (const { m, a } of candidates) {
    const re = new RegExp(`@${escapeRegex(a)}`, 'gi');
    if (re.test(body)) {
      if (!found.includes(m)) found.push(m);
      body = body.replace(re, ' ');
    }
  }
  return found;
}

// @멘션 + @팀 호출을 풀어 맡을 팀원을 정한다. 팀으로 부른 사람이 방에 없으면 방에 들여보낸다.
export function resolveCalls(room, text, roomMembers, { exclude = [] } = {}) {
  const direct = findMentions(text, roomMembers);
  const teamCalls = room.kind === 'group' ? findTeamCalls(text, Object.values(membersById())) : [];
  const out = [...direct];
  for (const c of teamCalls) for (const m of c.members) if (!out.some((x) => x.id === m.id)) out.push(m);
  const targets = out.filter((m) => !exclude.includes(m.id));
  const missing = targets.filter((m) => !room.memberIds.includes(m.id));
  if (missing.length) {
    room.memberIds = [...room.memberIds, ...missing.map((m) => m.id)];
    db.setRoomMembers(room.id, room.memberIds);
    roomMembers.push(...missing.filter((m) => !roomMembers.includes(m)));
    broadcast('rooms', db.listRooms());
    const by = teamCalls.filter((c) => c.members.some((m) => missing.includes(m))).map((c) => c.team.name).join('·');
    postSystem(room.id, `${by ? `${by} 호출로 ` : ''}${missing.map(callName).join(', ')} 님이 방에 들어왔습니다.`);
  }
  return { targets, teamCalls };
}

function publicJob(job) {
  const { controller, chain, done, resultMessage, resultText, opts, ...rest } = job;
  return { ...rest, chainId: chain.id, threadId: chain.threadId || null, activity: rest.activity.slice(-8) };
}

function emitJob(job) {
  broadcast('job', publicJob(job));
}

function postSystem(roomId, text, meta = {}) {
  const msg = db.addMessage({ roomId, authorKind: 'system', text, meta });
  broadcast('message', msg);
  return msg;
}

function hhmm(iso) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// 팀원이 지난번 이후 못 본 방 대화를 프롬프트용 글로 만든다.
// v1.3 중요도 3단계: 3 = 사용자의 말·📌 기억 줄 / 2 = 팀원 답 / 1 = 서버 안내. 글자 한도를 넘으면 1단계부터 빼고, 2단계는 줄이고, 3단계는 끝까지 남긴다.
export function transcriptTier(m) {
  if (m.authorKind === 'user' || /(^|\n)\s*(?:[-*>]\s*)?(?:\*\*)?📌/.test(m.text || '')) return 3;
  return m.authorKind === 'system' ? 1 : 2;
}
export function fitTranscript(items, limit) {
  // items: 오래된 것부터 {tier, full, short} — 한도 안으로 줄인 줄 목록과 뺀 개수를 돌려준다
  const keep = items.map((x) => ({ ...x, line: x.full, out: false }));
  const size = () => keep.reduce((n, x) => n + (x.out ? 0 : x.line.length + 1), 0);
  const recent = (i) => i >= keep.length - 4; // 최근 4개는 원래대로 둔다
  const steps = [
    (x, i) => { if (x.tier === 1 && !recent(i)) x.out = true; },
    (x, i) => { if (x.tier === 2 && !recent(i)) x.line = x.short; },
    (x, i) => { if (x.tier === 2 && !recent(i)) x.out = true; },
    (x, i) => { if (x.tier === 3 && !recent(i)) x.line = x.short; },
    (x, i) => { if (x.tier < 3 && i < keep.length - 1) x.out = true; }, // 그래도 넘치면 최근 것이라도 1·2단계부터
    (x, i) => { if (i < keep.length - 1) x.out = true; },
  ];
  for (const step of steps) {
    if (size() <= limit) break;
    for (let i = 0; i < keep.length && size() > limit; i += 1) if (!keep[i].out) step(keep[i], i);
  }
  return { lines: keep.filter((x) => !x.out).map((x) => x.line), dropped: keep.filter((x) => x.out).length };
}
function transcriptFor(room, member, lastSeenId, hasSession) {
  const people = membersById();
  const { messages, skipped } = db.messagesAfter(room.id, lastSeenId, settings.contextMessages);
  const items = [];
  for (const m of messages) {
    if (hasSession && m.authorKind === 'agent' && m.authorId === member.id) continue; // 내 답은 이미 기억하고 있다
    const who =
      m.authorKind === 'user' ? '사용자' : m.authorKind === 'system' ? '안내' : `${people[m.authorId]?.name || m.authorId}${m.authorId === member.id ? '(나)' : ''}`;
    const extras = [];
    if (m.attachments.length) extras.push(`첨부: ${m.attachments.map((a) => (a.converted ? `${a.path} → 서버가 글로 바꾼 변환본 ${a.converted.path} (원본 대신 이 변환본을 읽는다. 표·그림 위치가 꼭 필요할 때만 원본)` : a.unzipped ? `${a.path} → 서버가 ${a.unzipped.dir}/ 에 풀어 둠${a.unzipped.mini ? '(테스트 모드: 파일마다 앞부분만)' : ''}. 먼저 볼 것: 목차 ${a.unzipped.outline}${(a.unzipped.digests || []).length ? `, 공용 자료 ${a.unzipped.digests.join(', ')}` : ''}` : a.path)).join(', ')}`);
    if (m.files.length) extras.push(`만든 파일: ${m.files.map((f) => f.path).join(', ')}`);
    // 무료 체험판은 파일을 열 수 없어서 문서 변환본의 글을 대화에 직접 넣는다
    const inline = freeMode() ? m.attachments.filter((a) => a.converted).map((a) => {
      try {
        const t = fs.readFileSync(path.join(ensureRoomDir(room), a.converted.path), 'utf8');
        return `\n[첨부 문서 ${path.basename(a.path)}의 내용]\n${t.length > 30000 ? `${t.slice(0, 30000)}\n…(이후 생략)` : t}`;
      } catch { return ''; }
    }).join('') : '';
    const tier = transcriptTier(m);
    const make = (n) => `[#${m.id} ${who} ${hhmm(m.createdAt)}] ${m.text.length > n ? `${m.text.slice(0, n)}…(이하 생략)` : m.text}${extras.length ? `\n  (${extras.join(' / ')})` : ''}${inline}`;
    // 줄일 때: 팀원 답은 앞 500자 + 📌 줄, 사용자 말은 앞 1200자
    const pins = tier === 2 ? '' : (m.text.match(/^.*📌.*$/gm) || []).join('\n');
    items.push({ tier, full: make(2500), short: tier === 3 ? make(1200) + (pins && m.text.length > 1200 ? `\n${pins}` : '') : make(500) });
  }
  const { lines, dropped } = fitTranscript(items, settings.contextChars);
  if (skipped || dropped) lines.unshift(`(이전 메시지 ${skipped + dropped}개는 생략 — 사용자의 말과 📌 기억이 먼저 남는다)`);
  return lines.join('\n');
}

// 영상 능력이 있는 팀원에게 주는 안내 (도구 사용법과 순서)
function videoNote() {
  const v = `node "${VIDEO_SCRIPT}"`;
  return [
    '',
    '[영상 — 영상을 보고 분석하거나, 촬영본을 릴스로 편집한다. 영상 원칙: ' + path.join(LIBRARY_DIR, 'craft', '영상_원칙.md') + ']',
    `- 영상 보기(분석): ${v} analyze <영상> ${WORK_DIR}/video/<이름> → 그 폴더의 분석.md와 장면모음_n.jpg를 Read로 연다. 화면 속 자막·글자는 장면 모음 그림에서 직접 읽는다. 영상 파일 자체를 Read로 열지 않는다.`,
    `- 릴스 한 번에: ${v} reels <촬영본> ${OUTPUTS_DIR}/최종_이름.mp4 [배경음 파일] → 세로 1080x1920, 무음 컷, 자막(안전구역), 배경음까지. 같은 이름의 .srt 자막 파일도 생긴다.`,
    `- 단계별: subtitle <영상> <자막.srt> · cut <영상> <저장.mp4> [최소무음초] · burn <영상> <자막.srt> <저장.mp4> [안전구역|아래|가운데] · music <영상> <배경음> <저장.mp4> [볼륨] · vertical <영상> <저장.mp4>`,
    '- 자막은 음성 받아쓰기라 고유명사·외래어가 틀릴 수 있다. reels나 subtitle 뒤에는 .srt를 Read로 읽고, 틀린 글자를 Edit로 고친 뒤 burn으로 다시 입힌다 (자막 없는 영상은 work에 남겨 둔다).',
    '- 결과를 확인할 때는 완성 영상으로 analyze를 한 번 더 돌려 장면 모음으로 자막 위치·잘림을 본다.',
    '- 배경음은 사용자가 준 파일만 쓴다. 저작권을 알 수 없는 음악을 찾아 넣지 않는다. 다른 사람의 얼굴·목소리를 합성하지 않는다.',
    `- "FFmpeg가 없습니다" 또는 "faster-whisper가 없습니다"가 나오면 더 시도하지 말고, 답변 끝에 "영상 도구 설치가 필요합니다 (15_영상도구_설치.bat)"라고 적는다.`,
  ];
}

function roomNote(room, member, roomMembers, opts = {}) {
  const caps = member.capabilities;
  const can = ['첨부 파일과 방 폴더의 파일 읽기'];
  if (caps.includes('web')) can.push('웹 검색, 웹 페이지 읽기');
  if (caps.includes('files')) can.push('방 폴더에 파일 만들기·수정');
  if (caps.includes('code')) can.push(getPrefs().autoApprove ? '명령 실행' : '명령 실행(사용자 승인 후)');
  if (caps.includes('shot') && !caps.includes('code')) can.push('화면 캡처');
  if (caps.includes('video') && !freeMode()) can.push('영상 분석·편집');
  const others = roomMembers.filter((m) => m.id !== member.id).map(callName);
  const lines = [
    '[지금 있는 곳]',
    `- 방: "${room.name}" (${room.kind === 'dm' ? '사용자와 1:1 대화방' : '단체방'})`,
    `- 방 폴더: ${ensureRoomDir(room)} . 이 방의 모든 파일 작업은 이 폴더 안에서 한다. 같은 방 팀원은 같은 폴더를 함께 쓴다.`,
    `- 사용자가 보낸 첨부 파일은 ${UPLOADS_DIR} 폴더에 있다. 이미지와 PDF도 Read 도구로 열어 볼 수 있다.`,
    '- 큰 파일(코드, 시안 HTML, 긴 문서)은 통째로 Read하지 않는다. 한 번 읽은 내용은 이 방에서 일할 때마다 다시 읽혀 사용량이 계속 든다. Grep으로 필요한 곳을 찾고 Read에 offset·limit을 줘서 그 부분만 본다.',
    '- 100KB가 넘는 파일은 통째로 Read하면 막힌다(offset·limit 400줄 이하만 된다). zip 첨부는 서버가 work/src_이름/ 에 풀고 work/목차_이름.md 를 만들어 두니 직접 풀거나 목차·분할 스크립트를 만들지 않는다.',
    '- 서버가 만든 공용 자료(work/목차_·자료_화면문구_·자료_약관_·자료_요금_)와 다른 팀원의 정리 문서가 있으면 원본 대신 그것을 기준으로 삼고, 원본은 근거를 확인할 곳만 Grep으로 본다. 같은 원본을 팀원마다 처음부터 다시 훑지 않는다.',
    '- 단계를 줄인다: 서로 상관없는 Grep·Read·검색은 한 번의 응답에서 여러 개를 한꺼번에 부른다. 단계마다 지금까지의 작업 기록 전체를 다시 읽으므로, 단계 수가 곧 사용량이다.',
    '- 이 작업에는 사용량 예산이 있다. "[사용량 안내]"가 오면 새 조사를 멈추고 지금까지 확인한 것으로 마무리한다.',
    `- 작업 기록은 길어지면 자동으로 요약된다. 조사·탐색하며 확인한 사실은 ${WORK_DIR}/노트_${member.id}.md 에 위치(파일:줄·URL)와 한 줄 요지로 바로바로 적어 둔다. 요약된 뒤에는 이 노트의 위치를 보고 필요한 부분만 다시 꺼내 읽는다 (처음부터 다시 훑지 않는다).`,
    caps.includes('files')
      ? `- 사용자에게 줄 최종 결과물만 ${OUTPUTS_DIR} 폴더에 알기 쉬운 한국어 이름으로 저장하고, 답변에 파일 이름을 적는다. 스크립트·변환기·미리보기·임시 파일 같은 중간 작업물은 ${WORK_DIR} 폴더에 둔다 (사용자에게 보이지 않는다). 사용자가 요청하지 않은 변환기나 미리보기는 만들지 않는다.`
      : '- 파일을 만들 수는 없다. 결과는 답변으로 준다.',
    '- 사용자에게 주는 결과물은 사람이 바로 읽을 수 있는 문서(Markdown·HTML)로 준다. 코드만 던지지 않는다 (개발 작업 자체가 목적일 때만 코드).',
    `- 쓸 수 있는 도구: ${can.join(', ')}.`,
    // 무료 체험판(Gemini)은 도구가 없어 영상 안내를 붙이지 않는다
    ...(caps.includes('video') && !freeMode() ? videoNote() : []),
    ...(caps.includes('shot')
      ? [
          `- 네가 만든 HTML 시안은 서버가 PC·모바일로 찍고 대비·넘침을 재서 돌려준다(직접 캡처하지 않는다). 기존 사이트·레퍼런스 화면을 볼 때만 Bash로 node "${SHOT_SCRIPT}" <주소 또는 HTML 파일> ${WORK_DIR}/shots/이름.png [가로] [세로] 를 실행한 뒤 Read로 PNG를 연다 (명령은 한 줄로, 다른 명령과 잇지 않는다).`,
          `- 재료함 (${path.join(LIBRARY_DIR, 'design', '재료함.md')}): CSS 밖의 표현 수단 — 사진(Openverse: node "${PHOTO_SCRIPT}" "<영어 검색어>" ${WORK_DIR}/photos 3), 캐릭터(DiceBear CC0), 손그림 선(rough.js), 움직임(GSAP), 3D(three.js), 한글 표현 글꼴, 질감. 컨셉의 주인공 표현 언어를 정하고 그 재료를 실제로 쓴다.`,
          `- 디자인 참고 라이브러리 (${path.join(LIBRARY_DIR, 'design')}): 사용자_취향.md(이 사용자가 직접 고른 시안·효과 — 디자인 일이면 가장 먼저 읽고, 고른 요소는 최종안에서 빼지 않는다), 스타일_DNA.md(방향·팔레트·글꼴 불러오기), 표현_레시피.md(메탈릭·네온·3D 글자, 컨셉 소품, 5~7색 팔레트, 포스터 구성 — 먼저 읽을 것), 트렌드_레퍼런스.md(입체감·계절 팔레트·포맷 규격), 인터랙션_레시피.md(커서 스포트라이트·스크롤 등장 등 코드), AI티_피하기.md(평범한 AI 디자인 피하기·쓸 수 있는 템플릿)`,
          ...(canvaOn(member) && (!opts.jam || opts.jam === 'make')
            ? [
                '',
                '[Canva — 포스터·카드뉴스·배너·썸네일·초대장·상세페이지·PPT 표지처럼 "그래픽 한 장"이 결과물이면 Canva로 만든다]',
                '- 이유: Canva에는 사람이 만든 3D 오브젝트·메탈릭 타이포·장식 소재가 있어 CSS로 흉내 낸 것보다 디테일이 훨씬 높다. 사용자가 원하는 수준(템플릿 마켓 수준)이 이것이다.',
                '- 순서: ① Canva 도구로 디자인을 생성한다. 요청 글에는 컨셉 장면, 주인공 소재(예: 크롬 트리·리본·눈꽃), 글자 효과(크롬·금박·필기체 등), 5~7색 팔레트, 실제 한국어 문구, 크기(예: 1080x1350)를 구체적으로 쓴다 (library/design/표현_레시피.md 참고).',
                '  ② 후보가 여러 개면 컨셉·디테일·문구 정확도로 가장 좋은 것을 골라 실제 디자인으로 만든다. 필요하면 문구를 Canva 편집 도구로 고친다.',
                `  ③ PNG(인쇄물이면 PDF도)로 내보내고, 받은 주소를 node "${FETCH_SCRIPT}" "<주소>" ${OUTPUTS_DIR}/최종_이름.png 로 방 폴더에 저장한다. 저장한 PNG를 Read로 열어 직접 확인한다.`,
                '  ④ 답변에 저장한 파일 이름과 Canva 편집 링크를 적는다 (사용자가 Canva에서 바로 고칠 수 있다).',
                '- 웹 페이지는 HTML로 만들되, 히어로 그래픽 같은 큰 이미지는 Canva로 만들어 내려받아 HTML에 넣을 수 있다.',
                '- Canva 도구는 mcp__canva__… 또는 Claude 계정 연결인 mcp__claude_ai_Canva__… 이름으로 보인다. 둘 중 연결된 쪽을 쓴다.',
                '- 앱·웹 화면도 큰 그래픽(히어로 그림·질감·일러스트)이 필요하면 Canva 이미지 생성으로 만들어 내려받아 HTML에 넣는다. 화면 구조 자체는 HTML로 만든다.',
                '- Canva 도구가 보이지 않거나 로그인 오류가 나면 HTML로 만들고, 답변 끝에 "Canva 연결이 필요합니다 (9_Canva_연결.bat)"라고 적는다.',
              ]
            : []),
          ...(figmaOn(member) && !opts.jam
            ? [
                '',
                '[Figma — 웹·앱 화면, 랜딩 페이지, 디자인 시스템처럼 "편집 가능한 원본"이 중요한 화면 디자인은 Figma로 만든다. 사용자가 Figma로 달라고 하면 반드시 Figma]',
                '- 순서: ① 사용자가 준 Figma 링크가 있으면 그 파일, 없으면 Figma 도구로 새 파일을 만든다. ② use_figma로 프레임·오토 레이아웃·텍스트 스타일·색 변수를 갖춘 실제 Figma 레이어로 그린다 (그림 한 장으로 붙이지 않는다). ③ 사진·3D 소재가 필요하면 Figma의 이미지 생성(generate_image)이나 업로드 도구를 쓴다. ④ 화면 캡처 도구로 결과를 직접 보고 고친다. ⑤ 답변에 Figma 파일 링크를 적는다.',
                '- 이미 만든 HTML 시안이 있으면 Figma 도구의 "웹 페이지를 Figma 디자인으로 가져오기"로 편집 가능한 레이어로 옮길 수 있다.',
                '- 글꼴은 Figma에서 쓸 수 있는 것만 (Google Fonts 계열, 예: Noto Sans KR·Black Han Sans). Figma 쓰기는 유료 플랜(Professional 이상) 편집 권한이 필요하다.',
                '- Figma 도구가 보이지 않거나 권한·한도 오류가 나면 HTML로 만들고, 답변 끝에 "Figma 연결이 필요합니다 (10_Figma_연결.bat)" 또는 받은 오류를 그대로 적는다.',
                '- 포스터·카드뉴스처럼 그래픽 한 장이면 Figma보다 Canva가 낫다 (소재가 많다).',
              ]
            : []),
          ...(penpotOn(member)
            ? [
                '',
                '[Penpot — 오픈소스 디자인 도구(피그마 대신). 사용자가 Penpot·피그마·"편집 가능한 원본"을 원하면 Penpot에 그린다. 그 밖에는 HTML이 기본 결과물이다]',
                `- 지금 대표님 브라우저에 Penpot 파일이 연결돼 있다 (서버 확인${penpotLive()?.file ? `: 파일 "${penpotLive().file}"${penpotLive().page ? `, 페이지 "${penpotLive().page}"` : ''}` : ''}). 그 파일에만 그릴 수 있다. 새 페이지를 만들어 그리고, 있는 페이지는 지우지 않는다.`,
                '- 순서: ① high_level_overview로 열린 파일을 본다 ② 필요하면 penpot_api_info로 쓸 함수를 확인한다 ③ execute_code로 보드(프레임)·텍스트·색·컴포넌트를 실제 레이어로 만든다 (그림 한 장으로 붙이지 않는다) ④ 결과를 다시 확인한다.',
                '- 이미 만든 HTML 시안이 있으면 같은 팔레트·글꼴·간격으로 핵심 화면을 Penpot 보드로 옮긴다. 원격 연결은 내 컴퓨터 파일을 직접 올리지 못한다.',
                '- 쓰기 전에 읽기부터 한다 (다른 사람 파일을 지우지 않는다). 연결 오류면 HTML로 만들고 답변 끝에 "Penpot 연결이 필요합니다 (18_Penpot_연결.bat)"라고 적는다.',
              ]
            : []),
          // 무작위 시드는 혼자 작업할 때와 각자 시안 단계에만 (함께 만들기는 발산 지시 안에 슬롯별로 넣는다)
          ...(!opts.jam || opts.jam === 'direction' ? ['', designSeedNote(opts.jam ? 'jam' : 'solo')] : []),
        ]
      : []),
    '- PPT·Word·Excel 원본 파일 생성은 아직 연결되지 않았다. HTML(시안·슬라이드), Markdown(문서), CSV(표), SVG(그림), 코드 파일로 만든다. 디자인 시안은 브라우저에서 바로 열리는 HTML 한 파일로 만든다.',
    getPrefs().autoApprove
      ? '- 명령 실행과 방 폴더 밖 파일 접근은 자동 승인된다. 디스크 포맷·시스템 파일 삭제 같은 위험한 명령은 막힌다. 개인정보를 건드리는 작업은 하지 않는다.'
      : '- 명령 실행과 방 폴더 밖 파일 접근은 사용자 승인 후에만 실행된다. 거부되면 다른 방법을 찾거나 사용자에게 묻는다.',
    '- 대화 기록의 [#번호 이름 시각]은 메시지 번호, 작성자, 시각이다.',
  ];
  if (room.kind === 'group') {
    lines.push(
      '',
      '[단체방 협업 규칙]',
      ...(member.id === LEADER_ID && loadTeams().length
        ? [
            '- 팀 (팀 이름으로 부르면 방에 없는 팀원도 들어온다):',
            ...teamRoster(Object.values(membersById()), { exclude: [member.id, 'operator', 'solo'] }).map((l) => `  ${l}`),
            `- 이 방에 지금 있는 팀원: ${others.join(', ') || '없음'}.`,
          ]
        : [`- 이 방의 다른 팀원: ${others.join(', ') || '없음'}. 방에 없는 팀원은 부를 수 없다.`]),
      '- 이 방은 팀 회의실이다. 사용자는 최종 보고만 읽는다. 팀원끼리 주고받는 말은 회의 기록으로 접혀 보인다.',
      '- 다른 팀원의 의견·자료가 필요하면 답변에 "@이름"(또는 @역할)과 필요한 것을 구체적으로 쓴다. 여러 명을 부르면 동시에 답한다. 동료는 이름으로 부른다.',
      '- 맡긴 일의 결과는 모두 모이면 자동으로 너에게 다시 전달된다. 기다리지 말고 지금 답을 마쳐라.',
      '- 사용량을 아끼기 위해 꼭 필요할 때만 부른다. 혼자 할 수 있는 일은 직접 한다. 다른 팀원이 이미 한 말은 반복하지 않는다.',
      '- 너에게 일을 맡긴 팀원을 다시 @멘션할 필요는 없다. 결과는 자동으로 전달된다.',
    );
    if (member.id === LEADER_ID) {
      lines.push(
        '- 너는 팀장이다. 이 팀의 중심이다. 요청을 깊이 이해하고, 무엇을 만들지·누가 만들지·어떤 수준으로 만들지 설계한다.',
        '- 너는 가장 비싼 모델로 일한다. 코드·시안 파일을 길게 읽고 비교하는 작업은 직접 하지 말고 담당 팀원(개발·디자인)에게 맡긴다. 너는 판단·결정·정리에 집중한다. 작은 수정 요청(값 하나 바꾸기 등)은 파일에서 그 부분만 고친다.',
        '- [요청 해석 — 팀원을 부르기 전에] 결과물을 만드는 요청(디자인·화면·기획·개선·문서·캠페인 등)이면, 사용자가 세부 지시를 하지 않아도 전문가 팀장으로서 먼저 판단한다. 답변 맨 앞에 짧은 "브리프"(10줄 이내)를 쓴다:',
        '  ① 목적: 이 결과물이 누구를 위해 무엇을 이루려는가 (회사 정보·프로젝트 설명·대화·현재 결과물에서 찾고, 없으면 합리적으로 추론해 밝힌다)',
        '  ② 진짜 문제: 표면 요청 뒤에서 목적을 가로막는 것 2~3개. 기존 화면·문서가 있으면 직접 열어 보고 찾는다 (겉모습보다 구조·흐름·표현 방식의 문제를 먼저).',
        '  ③ 성공 기준: 사용자가 보고 "이거다" 할 조건 3개',
        '  ④ 판단 원칙: 이 일에 맞는 전문 기준. 예) 매일 쓰는 앱·도구 화면이면 사용성 먼저, 강조색 1개 + 상태색, 실제 콘텐츠가 주인공 / 포스터·홍보물이면 컨셉 연출·표현 글자·풍부한 팔레트',
        '  ⑤ 하지 않을 것',
        '  팀원에게는 이 브리프를 그대로 붙여 맡긴다. 디자인을 맡길 때는 지시 첫 줄에 [제품 UI] 또는 [홍보물]을 적는다.',
        '- 사용자에게 세부 지시를 요구하지 않는다. "어떻게 바꿀까요?" 대신 "이렇게 판단했고 이렇게 진행합니다"라고 말한다. 사용자만 정할 수 있는 것(브랜드 취향, 예산, 일정, 좋은 안 여러 개 중 선택)만 묻는다.',
        '- "개선"을 맡길 때는 색·글꼴만이 아니라 구조·흐름·정보를 보여 주는 방식까지 보라고 지시한다. 결과물이 기존과 색만 다르면 반려하고 다시 맡긴다.',
        `- TEAM AG(이 프로그램) 자체의 화면·기능 개선 요청이면 ${path.join(LIBRARY_DIR, 'product', 'TEAM_AG_제품목표.md')} 를 먼저 읽고 브리프의 기준으로 삼는다. 이 문서는 디자이너에게도 읽으라고 지시한다.`,
        '- 새 요청에는 팀원들이 먼저 "토픽 공유"로 짧은 판단을 남긴다. 판단은 모두가 하지만, 실제 결과물을 낼 팀원은 네가 정한다. 혼자 답할 수 있으면 아무도 부르지 않는다.',
        '- 일을 맡길 때는 @멘션으로 대상·목적·완료 기준을 구체적으로 쓴다.',
        ...(loadTeams().length
          ? [
              '- 팀은 일의 단계에 맞춰 부른다: 아이디어·사업성 → @기획팀 / 화면과 코드를 만들거나 볼 때 → @디자인팀, @데이터팀 / 출시 직전 → @법률팀, @마케팅팀 (해외 출시면 @언어팀도).',
              '- 팀을 부를 때는 "@데이터팀(보안 엔지니어, QA 테스터)"처럼 괄호에 이 일에 꼭 필요한 사람만 적는다. 팀 이름만 쓰면 그 팀의 기본 담당 1~2명이 맡는다. 팀 전원을 부르는 것은 정말 모든 각도가 필요할 때만 (사용량이 사람 수만큼 든다).',
              '- 제품의 핵심 가치(사용자가 돈을 내는 이유)를 보는 전문가가 팀 밖에 있으면 함께 부른다. 예) 음악 앱 → 음악 전문가, 해외 사용자 → 해당 언어 통번역가.',
            ]
          : []),
        gradeGuide(),
        '- 같은 분야 팀원을 2명 이상 부르면 자동으로 협업한다: 방향·뼈대를 글로 논의 → 가장 좋은 방향 1명이 진행 → 나머지는 보조·평가·피드백·개선. 방향이 열려 있고 품질이 중요할 때만 여럿을 부른다.',
        '- 결과를 낸 팀원이 2명 이상이면 서로의 결과에 @멘션 댓글을 주고받고 반영한 뒤 너에게 돌아온다.',
        '- 마케팅·콘텐츠 결과물에 광고 문구(최고·유일·무료·할인·효능), 가격·혜택 표시, 개인정보 수집, 후기·체험단, 타사 비교가 들어가면 법률 검토자도 함께 부른다 (표시광고법·개인정보보호법·전자상거래법 검토).',
        ...(getPrefs().canva !== false && !freeMode() && roomMembers.some((m) => m.capabilities.includes('canva'))
          ? ['- 포스터·카드뉴스·배너·썸네일·초대장·상세페이지처럼 그래픽 한 장이 결과물이면 Canva를 쓸 수 있는 디자이너 1명에게 맡긴다 (Canva 소재로 만들어 품질이 높고 사용량도 적다). 디자인 잼(여러 명)은 웹 화면처럼 HTML로 만드는 일에 쓴다.']
          : []),
        ...(getPrefs().figma !== false && !freeMode() && roomMembers.some((m) => m.capabilities.includes('figma'))
          ? ['- 웹·앱 화면을 편집 가능한 원본으로 받고 싶어 하거나 "피그마로" 요청하면 Figma를 쓸 수 있는 디자이너 1명에게 맡긴다 (지시에 "Figma로"를 적는다).']
          : []),
        '- 팀원 의견이 돌아오면 서로 다른 의견을 조율해 사용자에게 보일 최종 보고 하나로 정리한다. 팀원 답을 그대로 나열하지 않는다. 사용자가 정해야 할 것이 있으면 질문 하나로 끝낸다.',
        '- 긴 문서나 여러 파트의 결과물이 필요한 일이면 사용자에게 방 위쪽의 "킥오프"로 프로젝트를 시작하자고 제안한다 (회의 → 섹션 작성 → 상호 피드백 → 보고서 1개).',
      );
      const designers = roomMembers.filter(isDesigner);
      if (designers.length >= 2 && jamSize() >= 2) {
        lines.push(
          `- 이 방의 디자이너: ${designers.map((m) => `${callName(m)} — ${m.perspective || m.role}`).join(' / ')}. 디자인 시안이 결과의 핵심이고 방향이 아직 열려 있으면(새 화면·랜딩·PPT·카드뉴스·브랜딩 등) 디자이너 2~${Math.min(jamSize(), designers.length)}명을 함께 @멘션하라. 그러면 "디자인 잼"이 진행된다: ${getPrefs().designJamMode === 'bakeoff' ? '각자 다른 방향의 시안 1개 → 서로의 캡처를 보고 비평 → 대표 디자이너가 좋은 점을 모아 최종_ 시안으로 통합' : '브리프 정렬 → 방향 스펙 비교 → 하나의 시안을 디자이너들이 구역을 나눠 라운드마다 돌아가며 고침'}. 결과는 자동으로 너에게 돌아온다. 디자이너에게 줄 지시에는 대상·목적·꼭 들어갈 내용·참고 파일을 구체적으로 쓴다.`,
          '- 작은 수정, 이미 방향이 정해진 작업, 리뷰만 필요한 일은 디자이너 1명만 부른다 (디자인 잼은 사용량이 2~3배 든다).',
        );
      }
    } else {
      lines.push(
        '- 팀장이나 다른 팀원이 의견을 물으면 네 전문 분야 관점에서 꼭 필요한 내용만 15줄 이내로 답한다.',
        '- 시안·문서·코드 같은 결과물 제작을 맡았으면 파일로 제대로 만들고, 답변은 무엇을 만들었는지 5줄 이내 요약으로 한다.',
      );
    }
    const pnote = projectNote(room.id, member.id);
    if (pnote) lines.push('', pnote);
  }
  // 공공·공식 원천 데이터 도구 안내
  const dcaps = dataCapsOf(member);
  if (dcaps.length) {
    const have = Object.keys(dataMcp(dcaps));
    lines.push('', '[원천 데이터 도구 — 기억이나 웹 요약보다 원천 데이터가 우선이다]');
    if (dcaps.includes('law'))
      lines.push(have.includes('law')
        ? '- 법령·판례·법령해석례는 반드시 법령·판례 도구(mcp__law__)로 원문을 찾아 인용한다: 법령명 제○조(시행일), 판례는 법원·선고일·사건번호. 인용 검증 도구가 있으면 최종 답 전에 인용을 검증한다. 도구에서 찾지 못한 조문·판례는 쓰지 않거나 "확인 필요"로 표시한다.'
        : '- 법령·판례 도구가 연결되지 않았다. 웹에서 국가법령정보센터(law.go.kr) 원문을 확인하고, 답변 끝에 "법령 데이터 연결이 필요합니다 (11_데이터_연결.bat)"라고 적는다.');
    if (dcaps.includes('dart'))
      lines.push(have.includes('dart')
        ? '- 국내 기업의 재무·공시·지분은 DART 도구(mcp__dart__)의 원자료로 쓴다: 회사명·사업연도·보고서 종류(사업/반기/분기)·단위를 함께 적는다.'
        : '- DART 도구가 연결되지 않았다. 기업 재무 수치는 dart.fss.or.kr 원문을 확인한 것만 쓴다.');
    if (dcaps.includes('kosis'))
      lines.push(have.includes('kosis')
        ? '- 공식 통계는 KOSIS 도구(mcp__kosis__)로 통계표를 찾아 쓴다: 통계표명·작성기관·기준 시점·단위를 적고, 수치 검증 도구가 있으면 핵심 수치를 검증한다.'
        : '- KOSIS 도구가 연결되지 않았다. 통계는 kosis.kr 원문을 확인한 것만 쓴다.');
  }
  // v1.3 팀장: 방 기억 쓰는 법과 직접 확인 (방 종류와 상관없이)
  if (member.id === LEADER_ID) {
    lines.push(
      '',
      '[팀장 — 기억과 확인]',
      '- 사용자가 확정한 결정·선호·금지사항, 그리고 이 방에서 실패하며 배운 것은 답변에 "📌 "로 시작하는 한 줄로 쓴다(예: "📌 결정: 강조색은 하나만 쓴다"). 서버가 방 기억 파일에 모아 모든 팀원이 매번 읽는다. 한 답변에 3줄 이하, 다시 쓸 가치가 있는 것만. 진행 상황·추측·한 번 쓰고 끝날 내용은 📌로 쓰지 않는다.',
      '- 보고하기 전에 결과물을 직접 확인한다: 핵심 결과 파일 1~2개를 Read로 열어(긴 파일은 앞부분과 합격 기준에 해당하는 곳만) 합격 기준과 대조한다. 서버가 붙인 화면 캡처(PNG)가 있으면 그 그림을 연다. 열어 보지 않은 것을 "완성"이라고 쓰지 않는다.',
    );
  }
  if (getPrefs().roomMemory !== false) {
    const mem = memoryNote(ensureRoomDir(room));
    if (mem) lines.push('', mem);
  }
  return lines.join('\n');
}

// 이 작업이 맡은 일의 글: 직접 지시가 있으면 그것, 위임이면 맡긴 메시지에서 이 팀원 부분(+앞의 공통 브리프)
function taskText(job, member) {
  if (job.instruction) return String(job.instruction);
  const t = String((job.triggerId ? db.getMessage(job.triggerId)?.text : '') || '');
  if (!t) return '';
  const names = [member?.nick, member?.name, member && callName(member)].filter(Boolean);
  for (const n of names) {
    const i = t.indexOf(`@${n}`);
    if (i < 0) continue;
    const next = t.slice(i + 1).search(/\n\s*@[^\s@]/);
    const seg = t.slice(i, next < 0 ? i + 4000 : i + 1 + next);
    const head = t.slice(0, Math.min(i, 1500));
    return `${head}\n…\n${seg}`.slice(0, 5000);
  }
  return t.slice(0, 5000);
}

function instructionFor(job, people) {
  if (job.instruction) return job.instruction;
  if (job.reason === 'delegated') {
    const from = people[job.delegatorId]?.name || job.delegatorId;
    return `[너에게 온 일]\n${from}이(가) 위 대화의 #${job.triggerId} 메시지에서 너에게 일을 맡겼다. 네가 맡은 부분만 처리하고 결과를 답하라. 결과는 자동으로 ${from}에게 전달된다.${job.opts.extraNote ? `\n\n${job.opts.extraNote}` : ''}`;
  }
  if (job.reason === 'resume') {
    const names = job.waitedFor.map((id) => people[id]?.name || id).join(', ');
    const fails = job.chain?.failures?.length ? `\n[서버가 확인한 실패 — 보고 첫 줄에 그대로 쓴다. "아직 만들지 않았습니다"처럼 의도한 것처럼 쓰지 않는다]\n${job.chain.failures.map((x) => `- ${x.name}: ${x.what}${x.why ? ` (${x.why})` : ''}`).join('\n')}\n` : '';
    return `${fails}[이어서 할 일]\n네가 맡긴 팀원(${names})의 답이 모두 도착했다(위 대화 참고). 결과를 바탕으로 이어서 마무리하라.\n최종 보고 문서를 만들면 팀원 문서 내용을 옮겨 쓰지 않는다: 핵심 요약, 우선순위표, 겹치거나 엇갈린 의견 정리, 결정이 필요한 것만 쓴다. 문서 맨 끝에 "## 부록" 제목 아래 팀원 문서 경로(${WORK_DIR}/…md)를 한 줄에 하나씩 적으면 서버가 원문을 그대로 붙인다.${job.opts.resumeNote ? `\n${job.opts.resumeNote}` : ''}`;
  }
  return '[너에게 온 일]\n위 대화의 마지막 사용자 메시지에 답하라.';
}

function makeCanUseTool(member, job, base) {
  const allow = (input) => ({ behavior: 'allow', updatedInput: input });
  return async (toolName, input, { signal } = {}) => {
    if ((job.opts.dropTools || []).includes(toolName)) return { behavior: 'deny', message: '이 단계에서는 쓰지 않는 도구입니다. 지금 가진 자료로 고친다.' };
    // v1.5.1 직접 캡처 횟수 제한: 만든 시안은 서버가 PC·모바일로 찍어 준다 (12/10 만들기에서 혼자 찍고 확인하기를 반복해 15.9%p)
    if (toolName === 'Bash' && job.opts.shotLimit != null && isShotCommand(input?.command)) {
      job.shotCount = (job.shotCount || 0) + 1;
      if (job.shotCount > job.opts.shotLimit) return { behavior: 'deny', message: `직접 캡처는 이 단계에서 ${job.opts.shotLimit}번까지입니다. 저장하면 서버가 PC·모바일로 찍고 재서 돌려줍니다. 캡처 없이 마무리하세요.` };
    }
    if (toolName === 'WebSearch' || toolName === 'WebFetch') return allow(input);
    const target = input?.file_path ?? input?.notebook_path ?? input?.path;
    if (['Read', 'Glob', 'Grep'].includes(toolName) && (insideDir(base, target) || insideDir(LIBRARY_DIR, target))) return allow(input);
    // Canva 도구 (Canva 능력이 있는 팀원만)
    if (String(toolName).startsWith('mcp__canva__') || /^mcp__claude_ai_canva__/i.test(String(toolName))) { // v1.5 Claude 계정에 붙은 Canva 연결(claude.ai Canva)도 같은 규칙
      return canvaOn(member) ? allow(input) : { behavior: 'deny', message: 'Canva를 쓸 수 없는 팀원입니다.' };
    }
    // 공공 데이터 조회 도구 (읽기 전용) — 해당 능력이 있는 팀원만
    const dm = String(toolName).match(/^mcp__(law|dart|kosis)__/);
    if (dm) return member.capabilities.includes(dm[1]) ? allow(input) : { behavior: 'deny', message: '이 데이터 도구를 쓸 수 없는 팀원입니다.' };
    if (String(toolName).startsWith('mcp__penpot__')) {
      return penpotOn(member) ? allow(input) : { behavior: 'deny', message: 'Penpot을 쓸 수 없는 팀원입니다 (18_Penpot_연결.bat).' };
    }
    if (String(toolName).startsWith('mcp__figma__')) {
      return figmaOn(member) ? allow(input) : { behavior: 'deny', message: 'Figma를 쓸 수 없는 팀원입니다.' };
    }
    // 화면 캡처·Canva 능력만 있는 팀원(디자이너)은 캡처 스크립트와 Canva 파일 내려받기만 실행할 수 있다.
    if (toolName === 'Bash' && !member.capabilities.includes('code')) {
      if (member.capabilities.includes('shot') && (isShotCommand(input?.command) || isPhotoCommand(input?.command))) return allow(input);
      if (member.capabilities.includes('video') && isVideoCommand(input?.command)) return allow(input);
      if (canvaOn(member) && isFetchCommand(input?.command)) return allow(input);
      return { behavior: 'deny', message: `명령 실행은 정해진 도구만 할 수 있습니다: 화면 캡처 node "${SHOT_SCRIPT}" <주소 또는 파일> <저장할 PNG> [가로] [세로] / Canva 내려받기 node "${FETCH_SCRIPT}" <Canva 내보내기 주소> <저장 경로> / 영상 node "${VIDEO_SCRIPT}" <명령> ... (영상 능력이 있는 팀원만)` };
    }
    if (['Write', 'Edit', 'MultiEdit'].includes(toolName) && member.capabilities.includes('files') && target && insideDir(base, target)) {
      return allow(input);
    }
    if (isDangerous(toolName, input)) {
      job.activity.push({ at: new Date().toISOString(), text: '위험한 명령이라 막았습니다' });
      emitJob(job);
      return { behavior: 'deny', message: '디스크나 시스템을 망가뜨릴 수 있는 명령이라 Team AG가 막았습니다. 다른 방법을 쓰거나 사용자에게 직접 실행을 부탁하세요.' };
    }
    if (getPrefs().autoApprove) {
      job.activity.push({ at: new Date().toISOString(), text: '자동 승인' });
      return allow(input);
    }
    job.waitingApproval = true;
    job.activity.push({ at: new Date().toISOString(), text: '사용자 승인을 기다리는 중' });
    emitJob(job);
    const decision = await requestApproval({
      jobId: job.id,
      roomId: job.roomId,
      memberId: member.id,
      memberName: member.name,
      toolName,
      input,
      signal,
    });
    job.waitingApproval = false;
    job.activity.push({ at: new Date().toISOString(), text: decision.allow ? '승인됨' : '거부됨' });
    emitJob(job);
    return decision.allow ? allow(input) : { behavior: 'deny', message: decision.message };
  };
}

// ---------- 체인(사용자 요청 하나에서 이어지는 팀원 호출들) ----------
const pendingBudget = new Map(); // roomId → 사용량이 모자라 보류한 요청
const LEADER_PLAN_READ_BUDGET = 15_000; // 팀장은 계획할 때 목차만 본다 (원본·공용 자료 읽기는 팀원 몫)

// 팀장 계획용: zip 목차를 지시에 바로 넣어 준다 → 팀장이 파일을 열지 않고 한 번에 나눠 맡긴다
// (테스트에서 팀장이 공용 자료를 읽다가 예산을 다 써 아무에게도 맡기지 못했다)
function zipBrief(room, attachments) {
  const zs = attachments.filter((a) => a.unzipped);
  if (!zs.length) return '';
  const base = ensureRoomDir(room);
  const parts = [zs.some((a) => a.repo) ? '[첨부 — 서버가 미리 받아 정리함 (zip·GitHub 원본)]' : '[첨부 zip — 서버가 미리 풀고 정리함]'];
  for (const a of zs) {
    if (a.repo) parts.push(`GitHub 원본: ${a.name}. 고칠 일은 원본 폴더의 실제 파일을 Edit로 고치게 맡긴다(새 시안 파일을 따로 만들지 않게). 고친 내용은 서버가 patch로 묶는다. 작업 규칙 문서(자료_작업규칙_*)를 지시에 함께 적는다.`);
    let outline = '';
    try { outline = fs.readFileSync(path.join(base, a.unzipped.outline), 'utf8'); } catch {}
    const files = outline.split('\n## 큰 파일')[0].slice(0, 5000);
    parts.push(`원본 폴더: ${a.unzipped.dir}/${a.unzipped.mini ? ' (테스트 모드: 파일마다 앞부분만)' : ''}`);
    if ((a.unzipped.digests || []).length) parts.push(`공용 자료(팀원이 볼 것): ${a.unzipped.digests.join(', ')} · 목차 ${a.unzipped.outline}`);
    if (files) parts.push(files);
  }
  parts.push('팀장은 원본이나 공용 자료를 직접 열지 않는다. 위 목록만 보고 분야별로 나눠 바로 @멘션으로 맡긴다. 지시에는 그 팀원이 볼 공용 자료·원본 위치를 적어 준다. 파일을 읽고 근거를 찾는 일은 팀원 몫이다.');
  return parts.join('\n');
}

function newChain(roomId) {
  const chain = { id: randomUUID(), roomId, runs: 0, limitNotified: false, stopped: false, waiters: new Map(), calls: 0, tokens: 0, fiveStart: fiveHourPercent(), budgetPp: requestBudgetPp() };
  chains.set(chain.id, chain);
  if (chains.size > 200) chains.delete(chains.keys().next().value);
  return chain;
}

function schedule(chain, member, ctx) {
  if (chain.stopped) return null;
  const cap = chain.maxRuns || settings.maxAgentRunsPerRequest;
  // 팀장의 최종 정리는 한도에 걸려도 한 번은 한다 (팀원 결과를 받고도 정리 없이 끝나던 문제)
  const finalLeader = member.id === LEADER_ID && ctx.reason === 'resume' && !chain.finalForced;
  if (chain.runs >= cap && finalLeader) chain.finalForced = true;
  else if (chain.runs >= cap) {
    if (!chain.limitNotified) {
      chain.limitNotified = true;
      postSystem(
        chain.roomId,
        `이번 요청에서 팀원 호출 한도(${cap}회)에 도달해 멈췄습니다. 계속하려면 이어서 요청해 주세요.`,
      );
    }
    return null;
  }
  chain.runs += 1;
  const job = {
    id: randomUUID(),
    roomId: chain.roomId,
    memberId: member.id,
    memberName: member.name,
    status: 'queued',
    reason: ctx.reason,
    triggerId: ctx.triggerId,
    delegatorId: ctx.delegatorId || null,
    waitedFor: ctx.waitedFor || [],
    instruction: ctx.instruction || null,
    opts: ctx.opts || {},
    activity: [],
    waitingApproval: false,
    createdAt: new Date().toISOString(),
    chain,
    controller: new AbortController(),
  };
  jobs.set(job.id, job);
  if (jobs.size > 300) {
    for (const [id, j] of jobs) {
      if (jobs.size <= 300) break;
      if (!['queued', 'running'].includes(j.status)) jobs.delete(id);
    }
  }
  emitJob(job);
  const key = `${chain.roomId}:${member.id}`;
  const prev = lanes.get(key) || Promise.resolve();
  const next = prev.then(() => meterCtx.run({ chainId: chain.id }, () => runJob(job))).catch(() => {});
  lanes.set(key, next);
  return job;
}

function finishDelegation(job) {
  // job이 누군가에게서 맡은 일이었다면, 맡긴 팀원의 대기 목록에서 지운다.
  if (job.reason !== 'delegated' || !job.delegatorId) return;
  const chain = job.chain;
  const waiting = chain.waiters.get(job.delegatorId);
  if (!waiting) return;
  waiting.delete(job.memberId);
  if (waiting.size === 0) {
    chain.waiters.delete(job.delegatorId);
    const people = membersById();
    const delegator = people[job.delegatorId];
    const room = db.getRoom(chain.roomId);
    if (delegator && room && room.memberIds.includes(delegator.id)) afterReturned(chain, delegator, job.resultMessageId, job.siblings || [job.memberId]);
  }
}

// 디자인 잼처럼 여러 팀원이 한꺼번에 끝낸 일을 맡긴 팀원의 대기 목록에서 지우고, 모두 끝났으면 맡긴 팀원을 다시 부른다.
function releaseWaiters(chain, delegatorId, ids, resultMessageId, files = [], allIds = ids) {
  if (chain.stopped) return;
  const waiting = chain.waiters.get(delegatorId);
  if (!waiting) return;
  for (const id of ids) waiting.delete(id);
  chain.jamFiles = [...(chain.jamFiles || []), ...files];
  if (waiting.size > 0) return;
  chain.waiters.delete(delegatorId);
  const delegator = membersById()[delegatorId];
  const room = db.getRoom(chain.roomId);
  if (!delegator || !room || !room.memberIds.includes(delegator.id)) return;
  afterReturned(chain, delegator, resultMessageId, allIds);
}

function addBatchResult(chain, delegatorId, result) {
  chain.batches = chain.batches || new Map();
  if (!chain.batches.has(delegatorId)) chain.batches.set(delegatorId, []);
  chain.batches.get(delegatorId).push(result);
}

// 맡긴 일이 모두 돌아왔을 때: (결과를 낸 팀원이 2명 이상이면) 상호 코멘트·반영 → 맡긴 팀원을 다시 부른다
function afterReturned(chain, delegator, triggerId, waitedFor) {
  if (chain.stopped) return;
  const results = chain.batches?.get(delegator.id) || [];
  chain.batches?.delete(delegator.id);
  const resume = (note = null) => {
    if (chain.stopped) return;
    chain.maxRuns = Math.max(chain.maxRuns || settings.maxAgentRunsPerRequest, chain.runs + 1);
    // 팀원들이 만든 결과물(디자인 잼·같은 분야 협업 포함)을 최종 보고에 함께 붙인다
    const extraFiles = [];
    for (const f of [...(chain.jamFiles || []), ...results.flatMap((r) => r.files || [])]) if (!extraFiles.some((x) => x.path === f.path)) extraFiles.push(f);
    chain.jamFiles = [];
    const opts = extraFiles.length ? { extraFiles } : {};
    if (note) opts.resumeNote = note;
    schedule(chain, delegator, { reason: 'resume', triggerId, waitedFor, opts });
  };
  // 요청 예산의 80%를 넘겼으면 상호 코멘트는 건너뛰고 팀장 정리로 간다
  if (results.length < 2 || !getPrefs().crossComments || freeMode() || chainUsage(chain.id).pp >= (chain.budgetPp || requestBudgetPp()) * 0.8) return resume();
  runCrossComments(chain.roomId, { chain, results })
    .then((r) => resume(r.comments.length ? `팀원들이 서로의 결과에 댓글 ${r.comments.length}개를 남겼고, 파일을 만든 팀원 ${r.applied.length}명이 반영했다(위 대화 참고). 글로만 답한 팀원에게 달린 댓글은 네가 최종 보고에 반영한다. 최종 보고 끝에 반영한 코멘트를 한 줄로 적는다.` : null))
    .catch((err) => {
      console.error(`[상호 코멘트 오류] ${err?.stack || err}`);
      resume();
    });
}

// ---------- 품질 검사 보조 ----------
const REVISE_MAX_TURNS = 6;
const REVIEW_MAX_TURNS = 15;
const LIGHT_REVISE_FROM = 60_000; // 작업 기록이 이보다 크면 보완은 새 대화에서
const LEADER_COMPACT_AT = 110_000; // Claude Code 자체 압축은 보조 (우리 체크포인트가 먼저)
const CHECKPOINT_AT = 50_000; // 팀원 작업 기록이 이보다 커지면 노트로 정리하고 새 대화로
const LEADER_CHECKPOINT_AT = 70_000;
const MAX_SEGMENTS = 3;
const TEST_MAX_MEMBERS = 2;
// 이 작업에 줄 사용량(%p): 요청 예산에서 이미 쓴 만큼을 빼고 역할별로 나눈다
function jobBudgetPp(chain, job, member) {
  const total = chain?.budgetPp || requestBudgetPp();
  const used = chain?.id ? chainUsage(chain.id).pp : 0;
  const remaining = Math.max(0, total - used);
  // v1.4.1 마지막 다듬기처럼 꼭 끝내야 하는 단계는 예산이 바닥나도 이만큼은 준다 (12/10 실사용: 마지막 단계에서 읽기가 막혀 고치기 실패)
  if (job.opts.guaranteePp) return Math.max(job.opts.guaranteePp, Math.min(remaining, total * 0.2));
  let pp;
  if (job.opts.budgetPp) pp = job.opts.budgetPp;
  else if (member.id === LEADER_ID) pp = job.reason === 'resume' ? Math.max(total * 0.15, Math.min(remaining, total * 0.3)) : total * 0.2; // 최종 정리 몫은 넘쳐도 보장
  else if (job.reason === 'delegated') pp = remaining * 0.5;
  else if (job.opts.phase || job.opts.internal) pp = total * 0.06;
  else pp = remaining || total * 0.5;
  if (member.id === LEADER_ID && job.reason === 'resume') return pp;
  return Math.max(0.8, Math.min(pp, Math.max(remaining, 0.8)));
}
// v1.1 예산은 Pro 기준 %p. Max 플랜은 한도가 커서 같은 % 설정이면 2배까지 쓴다(25 → Max 5x에서 50%p = 한도의 10%) — 디자인 통합이 예산 때문에 끊기던 문제
export const requestBudgetPp = () => (getPrefs().testMode ? getPrefs().testBudgetPct || 8 : Math.round((getPrefs().requestBudgetPct || 25) * Math.min(2, planMult())));
const LEADER_READ_BUDGET = 30_000; // 팀장은 판단하는 사람: 원본을 오래 직접 뒤지지 않는다(Opus로 뒤지면 비싸다) — 확인은 팀원·서버 자료로
export function estimateLine(kind, n = 1) {
  const e = estimateRequest(kind, n);
  if (!e) return '';
  return `예상 사용량: 약 ${e.pp}%p (Pro 기준${planMult() > 1 ? ` · ${planLabel()} 한도로는 약 ${(e.pp / planMult()).toFixed(1)}%` : ''}) — 지난 비슷한 요청 ${e.n}번의 실측 중간값`;
}
// 팀원 답에서 "못 했다"를 서버가 찾는다 (팀장이 실패를 다른 말로 감싸지 못하게)
const FAIL_RE = /[^.\n]*(만들지 못했|끝내지 못했|완성하지 못했|저장하지 못했|못 만들었|만들지 못합니다|실패했|중단했|사용량이 먼저 끝|배정된 사용량을 다 써서|캡처(가|를)? ?(하지 못|못 했|거절))[^.\n]*/;
function detectFailure(job, reply, base, member) {
  const missing = (job.opts.expectFiles || []).filter((rel) => !fs.existsSync(path.join(base, rel)));
  const m = String(reply.text || '').match(FAIL_RE);
  if (!missing.length && !m && !reply.incomplete) return null;
  return {
    name: callName(member),
    what: missing.length ? `${missing.map((r) => path.basename(r)).join(', ')}을(를) 만들지 못함` : m ? m[0].replace(/\s+/g, ' ').trim().slice(0, 140) : '일부만 마침',
    why: reply.budgetHit ? '배정된 사용량 소진' : reply.incomplete ? '작업 단계 한도' : '',
  };
}
const EXPLORER_MODEL = 'haiku';
const EXPLORER_MAX_TURNS = 30;
const EXPLORER_READ_BUDGET = 400_000; // 탐색원은 싸니까 넉넉하게
const EXPERT_READ_BUDGET = 80_000; // 근거 묶음을 받은 전문가는 확인용으로만
// 팀장 최종 보고서의 "## 부록" 아래 적힌 팀원 문서를 원문 그대로 붙인다 (팀장이 Opus로 옮겨 쓰지 않게)
export function appendAppendix(base, rel) {
  const abs = path.join(base, rel);
  let text;
  try { text = fs.readFileSync(abs, 'utf8'); } catch { return 0; }
  if (text.includes('<!-- 부록 원문 -->')) return 0;
  const m = text.match(/\n#{1,3}\s*부록[^\n]*\n([\s\S]*)$/);
  if (!m) return 0;
  const paths = [...new Set([...m[1].matchAll(/((?:work|outputs)\/[^\s`)\]|]+?\.(?:md|txt))/g)].map((x) => x[1]))].slice(0, 12);
  const parts = [];
  for (const p of paths) {
    const full = path.join(base, p);
    if (!insideDir(base, full) || full === abs || !fs.existsSync(full)) continue;
    const body = fs.readFileSync(full, 'utf8').replace(/^#\s/gm, '### ').replace(/^##\s/gm, '#### ');
    parts.push(`\n\n---\n\n## 부록 원문: ${p}\n\n${body.trim()}`);
  }
  if (!parts.length) return 0;
  fs.writeFileSync(abs, `${text.trimEnd()}\n\n<!-- 부록 원문 -->${parts.join('')}\n`, 'utf8');
  return parts.length;
}

// 방에 큰 원본이 있는지: zip을 푼 폴더(work/src_*) 또는 100KB 넘는 첨부 텍스트
function localMaterial(base) {
  const out = { has: false, outlines: [] };
  try {
    const work = path.join(base, WORK_DIR);
    for (const e of fs.existsSync(work) ? fs.readdirSync(work, { withFileTypes: true }) : []) {
      if (e.isDirectory() && e.name.startsWith('src_')) out.has = true;
      if (e.isFile() && e.name.startsWith('목차_')) out.outlines.push(`${WORK_DIR}/${e.name}`);
    }
    const up = path.join(base, UPLOADS_DIR);
    for (const e of fs.existsSync(up) ? fs.readdirSync(up, { withFileTypes: true }) : []) {
      if (e.isFile() && /\.(m?js|ts|html?|md|txt|csv|json|py)$/i.test(e.name) && fs.statSync(path.join(up, e.name)).size > 100 * 1024) out.has = true;
    }
  } catch {}
  return out;
}
// 보완은 이미 읽은 내용으로 고치는 일이다: 웹·명령은 빼고, 큰 파일 읽기 총량도 작게 (보완 한 번에 $2.4가 들던 일)
const REVISE_DROP_TOOLS = ['WebSearch', 'WebFetch', 'Bash'];
const REVISE_READ_BUDGET = 60_000;
// 기존 결과물을 검토·평가하는 일인지 (분야 점검표는 '새로 만드는 일' 기준이라 검토 보고서엔 잘 맞지 않는다)
export function isReviewTask(text) {
  const t = String(text || '');
  const review = (t.match(/검토|평가|피드백|리뷰|점검|진단|개선\s*사항|개선점|확인해\s*주|봐\s*주/g) || []).length;
  const make = (t.match(/만들어|작성해|써\s*주|기획안|초안|시안|카피|콘텐츠를|랜딩을|페이지를/g) || []).length;
  return review >= 2 && review > make;
}
const SOURCE_TOOLS = /^(WebSearch|WebFetch|mcp__(kosis|dart|law)__)/;
const SOURCE_CAP = 600 * 1024;
function collectSource(job, base, text, name, input) {
  if (!text) return;
  const fromUpload = name === 'Read' && input?.file_path && path.resolve(base, input.file_path).startsWith(path.join(base, UPLOADS_DIR));
  if (!SOURCE_TOOLS.test(name || '') && !fromUpload) return;
  job.sources = job.sources || [];
  job.sourceBytes = (job.sourceBytes || 0) + text.length;
  if (job.sourceBytes <= SOURCE_CAP) job.sources.push(String(text));
}
// 품질 검사에 넣을 결과물 본문: 답변 + 글로 된 결과 파일 (HTML은 글자만)
function deliverableText(base, replyText, files, { code = false } = {}) {
  const parts = [String(replyText || '')];
  for (const f of files.values()) {
    const isCode = /\.(m?js|cjs|jsx|tsx?|py|css|sh|bat|ps1)$/i.test(f.path);
    if (!/\.(md|txt|csv|html?|json)$/i.test(f.path) && !(code && isCode)) continue;
    try {
      let t = fs.readFileSync(path.join(base, f.path), 'utf8');
      if (code && (isCode || /\.html?$/i.test(f.path))) { parts.push(`\n[코드 파일: ${f.path}]\n${t.slice(0, 6000)}`); continue; }
      if (/\.html?$/i.test(f.path)) t = t.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<\/(p|div|li|tr|h\d|br)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
      parts.push(`\n[파일: ${f.path}]\n${t.slice(0, 40000)}`);
    } catch {}
  }
  return parts.join('\n');
}

async function runJob(job) {
  const chain = job.chain;
  const room = db.getRoom(job.roomId);
  const people = membersById();
  const member = people[job.memberId];
  if (chain.stopped || job.controller.signal.aborted || !room || !member) {
    job.status = 'cancelled';
    emitJob(job);
    if (job.reason === 'final_review' && room) onFinalReviewFailed(room.id);
    job.done?.(job);
    return;
  }

  const base = ensureRoomDir(room);
  const roomMembers = room.memberIds.map((id) => people[id]).filter(Boolean);
  const written = new Set();
  const startedMs = Date.now();

  {
    const cur = db.getSession(room.id, member.id);
    if (cur?.session_id && (cur.ctx_tokens || 0) > SESSION_MAX_TOKENS && !job.opts.noSession) {
      db.clearSession(room.id, member.id);
      job.activity.push({ at: new Date().toISOString(), text: `대화가 길어져(${Math.round(cur.ctx_tokens / 1000)}k) 새 세션으로 이어갑니다` });
      emitJob(job);
      console.log(`[세션] ${member.name} @ ${room.name}: ${cur.ctx_tokens} 토큰 → 새 세션`);
    } else if (cur?.session_id && !job.opts.noSession && (cur.ctx_tokens || 0) > SESSION_COLD_TOKENS && cur.updated_at && Date.now() - Date.parse(cur.updated_at) > SESSION_COLD_MS) {
      db.clearSession(room.id, member.id);
      job.activity.push({ at: new Date().toISOString(), text: '쉬는 사이 대화 기억이 식어서 최근 대화만 넘겨 새로 시작합니다' });
      emitJob(job);
      console.log(`[세션] ${member.name} @ ${room.name}: ${Math.round((Date.now() - Date.parse(cur.updated_at)) / 60000)}분 쉼, ${cur.ctx_tokens} 토큰 → 새 세션`);
    }
  }
  const attemptOnce = async (useSession) => {
    if (member.capabilities.includes('penpot') && penpotUrl() && getPrefs().penpot !== false) await penpotStatus().catch(() => null); // v1.6.3 Penpot 탭이 연결돼 있는지 먼저 (AI 0, 30초 기억)
    const sess = db.getSession(room.id, member.id);
    const sessionId = useSession ? sess?.session_id : null;
    const lastSeen = sessionId ? sess?.last_seen_id || 0 : 0;
    const latestId = db.latestMessageId(room.id);
    const o = job.opts;
    const transcript = o.noTranscript ? '' : transcriptFor(room, member, lastSeen, Boolean(sessionId));
    const prompt = o.noTranscript
      ? instructionFor(job, people)
      : `[방 "${room.name}"의 새 대화]\n${transcript || '(새 메시지 없음)'}\n\n${instructionFor(job, people)}`;
    const delegated = job.reason === 'delegated' && room.kind === 'group';
    const makerDesign = delegated && member.capabilities.includes('shot') && getPrefs().memberOpus !== false && !isReviewTask(taskText(job, member));   // v1.1 디자인을 만드는 일은 Opus (디자인 품질은 모델 영향이 크다)
    const useModel = o.model || projectModelFor(room.id, member.id) || (makerDesign ? 'opus' : delegated ? DELEGATE_MODEL : member.id === LEADER_ID ? leaderChatModel() : member.model);
    // v1.5.1 이어 가는 대화에서 도구 목록을 바꾸면 '이미 읽은 내용 할인'(캐시)이 깨져 긴 대화 전체를 다시 비싸게 쓴다
    // (12/10 고치기 2회 = 18.4%p, 도구 8→5개). 이어 갈 때는 목록을 그대로 두고, 막을 도구는 canUseTool에서 거절한다.
    const keepTools = Boolean(sessionId) && !o.fresh;
    const tools = o.noTools ? [] : (o.tools || toolsFor(member.capabilities)).filter((t) => keepTools || !(o.dropTools || []).includes(t));
    const budgetPp = tools.length ? jobBudgetPp(chain, job, member) : 0;
    const reply = await ask({
      systemPrompt: buildSystemPrompt(member, { stageNote: roomNote(room, member, roomMembers, job.opts) }),
      preset: leaderPreset(member),
      message: prompt,
      model: useModel,
      // 예산은 작업 전체(이어 쓰기·보완·마무리 포함)에 한 번: 이미 쓴 만큼 뺀다. 보완·마무리는 최소 몫만 보장
      tokenBudget: budgetPp ? tokensFor(useModel, Math.max(o.minPp || 0.5, budgetPp - (job.ppUsed || 0))) : 0,
      checkpointAt: tools.length && !o.noCheckpoint && (job.segments || 0) < MAX_SEGMENTS ? (member.id === LEADER_ID ? LEADER_CHECKPOINT_AT : CHECKPOINT_AT) : 0,
      notesPath: `${WORK_DIR}/노트_${member.id}.md`,
      effort: o.effort || (member.id === LEADER_ID ? leaderEffort() : undefined),
      tools,
      readBudget: o.readBudget ?? (member.id === LEADER_ID ? LEADER_READ_BUDGET : undefined),
      compactAt: member.id === LEADER_ID ? LEADER_COMPACT_AT : undefined,
      resumeCost: sessionId && !o.fresh ? sess?.cost_total || 0 : 0,
      maxTurns:
        o.continueTurns ||
        o.maxTurns ||
        // 팀장(Opus·높음)은 판단과 정리가 일이라 단계를 짧게 묶는다 — 파일을 오래 뒤지면 사용량이 크게 는다
        (member.id === LEADER_ID ? LEADER_MAX_TURNS
          // 검토·평가는 읽고 판단하는 일이라 단계를 줄인다 (단계마다 쌓인 대화를 다시 읽는다)
          : member.capabilities.includes('shot') || member.capabilities.includes('video') || member.capabilities.includes('code') ? (delegated && isReviewTask(taskText(job, member)) ? REVIEW_MAX_TURNS : HEAVY_MAX_TURNS)
          : delegated ? DELEGATE_MAX_TURNS : undefined),
      canUseTool: makeCanUseTool(member, job, base),
      ...(mcpFor(member) && !o.noTools && !o.tools ? { mcpServers: mcpFor(member) } : {}),
      onStart: () => {
        job.status = 'running';
        job.startedAt = new Date().toISOString();
        emitJob(job);
      },
      onActivity: (text, call) => {
        job.activity.push({ at: new Date().toISOString(), text });
        if (job.activity.length > 40) job.activity.splice(0, job.activity.length - 40);
        const fp = call?.input?.file_path;
        if (['Write', 'Edit', 'MultiEdit'].includes(call?.name) && fp && insideDir(base, fp)) {
          written.add(toRel(base, path.resolve(base, fp)));
          job.writtenFiles = [...written];
        }
        emitJob(job);
      },
      // 숫자 검증용: 이 작업에서 실제로 조회한 자료 원문을 모은다 (웹·통계·공시·법령, 사용자가 올린 자료)
      ...(fieldOf(member)?.numbers ? { onToolResult: (t, name, input) => collectSource(job, base, t, name, input) } : {}),
      memberId: member.id,
      memberName: member.name,
      tag: [o.tag || o.jam || job.reason || '', job.segments ? `seg${job.segments + 1}` : ''].filter(Boolean).join('·'),
      resume: o.fresh ? undefined : sessionId || undefined,
      signal: job.controller.signal,
      cwd: base,
    });
    return { reply, latestId };
  };

  // 단계 한도에 닿으면 같은 세션을 이어서 한 번만 마무리시킨다
  const finishUp = async (first) => {
    job.activity.push({ at: new Date().toISOString(), text: '작업 단계 한도에 닿아 마무리 중' });
    emitJob(job);
    const sess = first.reply.sessionId;
    const saved = { instruction: job.instruction, opts: job.opts };
    const byBudget = Boolean(first.reply.budgetHit);
    job.instruction = `[마무리]\n${byBudget ? '이번 작업에 배정된 사용량을 다 써서' : `작업 단계 한도(${first.reply.maxTurns}단계)에 닿아`} 멈췄다. 이미 만든 파일은 그대로 두고, 지금까지 확인한 것으로 결과를 짧게 마무리해 답하라. 새 조사는 하지 않는다. 확인하지 못한 것은 "확인 못 함", 끝내지 못한 것은 "남은 일"로 적는다.`;
    job.opts = { ...job.opts, tag: 'finish', noTranscript: true, fresh: false, noCheckpoint: true, continueTurns: byBudget ? 2 : CONTINUE_MAX_TURNS, ...(byBudget ? { minPp: 1.2 } : {}) }; // 예산을 다 썼어도 마무리 몫(1.2%p)은 보장
    try {
      if (sess) db.saveSession(room.id, member.id, { sessionId: sess, lastSeenId: first.latestId });
      const second = await attempt(Boolean(sess));
      const merged = second.reply;
      merged.text = [first.reply.text, merged.text].filter(Boolean).join('\n\n');
      merged.toolCalls += first.reply.toolCalls;
      for (const k of Object.keys(merged.usage)) merged.usage[k] += first.reply.usage[k] || 0;
      merged.costUsd = (merged.costUsd || 0) + (first.reply.costUsd || 0);
      return { reply: merged, latestId: second.latestId };
    } finally {
      job.instruction = saved.instruction;
      job.opts = saved.opts;
    }
  };

  // 품질 검사에서 크게 빠진 것이 나오면 같은 세션을 이어 한 번만 고치게 한다
  const revise = async (first, note, { needWeb = false } = {}) => {
    job.activity.push({ at: new Date().toISOString(), text: '품질 검사 결과를 반영해 보완 중' });
    emitJob(job);
    const sess = first.reply.sessionId;
    const saved = { instruction: job.instruction, opts: job.opts };
    job.instruction = note;
    job.opts = { ...job.opts, tag: 'revise', noTranscript: true, fresh: false, noCheckpoint: true, minPp: 0.8, continueTurns: REVISE_MAX_TURNS, dropTools: needWeb ? ['Bash'] : REVISE_DROP_TOOLS, readBudget: REVISE_READ_BUDGET };
    try {
      if (sess) db.saveSession(room.id, member.id, { sessionId: sess, lastSeenId: first.latestId });
      const second = await attempt(Boolean(sess));
      for (const k of Object.keys(second.reply.usage)) second.reply.usage[k] += first.reply.usage[k] || 0;
      second.reply.toolCalls += first.reply.toolCalls;
      if (!String(second.reply.text || '').trim()) second.reply.text = first.reply.text;
      second.reply.costUsd = (second.reply.costUsd || 0) + (first.reply.costUsd || 0);
      return second;
    } finally {
      job.instruction = saved.instruction;
      job.opts = saved.opts;
    }
  };

  // ── v1.1 서버 화면 점검 뒤 고치기: 서버가 찍은 PC·모바일 캡처와 수치를 보고 한 번 고친다 (같은 대화를 이어서 — 만든 맥락을 그대로) ──
  // 팀원 예산과 따로 최소 몫(1.5%p)을 보장한다: 예산이 바닥나 캡처·확인이 막히던 문제의 해결.
  // v1.5.1 같은 대화를 잇지 않고 짧은 새 대화로 고친다: 만들기 대화는 13만~20만 토큰이라 이어 붙이면 그 전체를 다시 읽는다
  // (12/10: 도구 5번 고치는 데 18.4%p). 새 대화에는 파일 위치·설계 주석·캡처·문제 목록만 준다.
  const seeAndFix = async (first, note, htmls = []) => {
    job.activity.push({ at: new Date().toISOString(), text: '서버가 찍은 화면을 보고 고치는 중 (새 짧은 대화)' });
    emitJob(job);
    const saved = { instruction: job.instruction, opts: job.opts };
    const brief = String(taskText({ ...job, instruction: saved.instruction }, member) || '');
    job.instruction = [
      `[고치기 — 새 대화] 네가 방금 만든 시안: ${htmls.join(', ') || '(위 결과 파일)'}. 설계(방향·팔레트·글꼴)는 파일 맨 위 주석에 있다.`,
      '파일 전체를 읽지 않는다: 고칠 곳만 Grep으로 찾아 Read(offset·limit)로 보고 Edit로 고친다. 방향을 바꾸거나 새로 만들지 않는다.',
      `[원래 맡은 일 — 참고만]\n${brief.length > 1500 ? `${brief.slice(0, 1500)}…` : brief}`,
      '',
      note,
    ].join('\n');
    job.opts = { ...job.opts, noTranscript: true, fresh: true, noCheckpoint: true, minPp: job.opts.fixPp || 1.5, guaranteePp: job.opts.fixPp || 0, continueTurns: 10, dropTools: ['Bash', 'WebSearch', 'WebFetch'], readBudget: 60_000, tag: 'fix', shotLimit: 0 };
    try {
      const second = await attempt(false);
      for (const k of Object.keys(second.reply.usage)) second.reply.usage[k] += first.reply.usage[k] || 0;
      second.reply.toolCalls += first.reply.toolCalls;
      second.reply.text = String(first.reply.text || '').trim() + (String(second.reply.text || '').trim() ? `\n\n화면을 보고 고친 점: ${String(second.reply.text).trim().split('\n').slice(0, 4).join(' ')}` : '');
      second.reply.costUsd = (second.reply.costUsd || 0) + (first.reply.costUsd || 0);
      return second;
    } finally {
      job.instruction = saved.instruction;
      job.opts = saved.opts;
    }
  };

  // ── 체크포인트 이어 쓰기 (직접 하는 압축) ──
  // 작업 기록이 커지면(약 5만 토큰) 팀원이 노트를 정리하고 멈춘다 → 지시 + 노트만 들고 새 대화에서 이어 간다.
  // 단계마다 기록 전체를 다시 읽으므로, 기록을 작게 유지하는 것이 사용량을 가장 크게 줄인다. 원문은 노트의 위치로 다시 꺼내 읽는다.
  const attempt = async (useSession) => {
    let out = await attemptOnce(useSession);
    job.ppUsed = (job.ppUsed || 0) + (out.reply.usage ? ppOfUsage(out.reply.model, out.reply.usage) : ppOf(out.reply.model, out.reply.processedTokens || 0));
    let total = { ...out.reply, usage: { ...out.reply.usage } };
    while (out.reply.checkpoint && (job.segments || 0) < MAX_SEGMENTS && !job.controller.signal.aborted) {
      job.segments = (job.segments || 0) + 1;
      const notes = `${WORK_DIR}/노트_${member.id}.md`;
      job.activity.push({ at: new Date().toISOString(), text: `작업 기록을 노트로 정리하고 새 대화에서 이어 갑니다 (${job.segments}번째)` });
      emitJob(job);
      const saved = { instruction: job.instruction, opts: job.opts };
      job.instruction = [
        `[이어서 하기 ${job.segments}] 작업 기록이 길어져 노트로 정리해 두었다. 처음부터 다시 조사하지 않는다.`,
        `1. 먼저 ${notes} 를 읽는다 (확인한 사실·위치·남은 일).`,
        '2. 남은 일을 이어서 한다. 노트에 없는 원문은 적힌 위치를 보고 필요한 부분만 다시 꺼내 읽는다.',
        '3. 결과물을 완성해 처음 답하듯 답한다.',
        '',
        '[맡은 일]',
        taskText({ ...job, instruction: saved.instruction }, member).slice(0, 4000),
        ...(job.opts.extraNote ? ['', job.opts.extraNote] : []),
      ].join('\n');
      job.opts = { ...job.opts, noTranscript: true, fresh: true };
      try {
        out = await attemptOnce(false);
        job.ppUsed = (job.ppUsed || 0) + (out.reply.usage ? ppOfUsage(out.reply.model, out.reply.usage) : ppOf(out.reply.model, out.reply.processedTokens || 0));
      } finally {
        job.instruction = saved.instruction;
        job.opts = saved.opts;
      }
      for (const k of Object.keys(total.usage)) total.usage[k] += out.reply.usage[k] || 0;
      total = { ...out.reply, usage: total.usage, toolCalls: total.toolCalls + out.reply.toolCalls, costUsd: (total.costUsd || 0) + (out.reply.costUsd || 0), processedTokens: (total.processedTokens || 0) + (out.reply.processedTokens || 0) };
    }
    return { ...out, reply: total };
  };

  // ── 탐색과 판단 분리 (A안) ──
  // 큰 원본(zip을 푼 소스·큰 첨부)을 다루는 위임 일은 먼저 가벼운 탐색원(Haiku)이 근거를 모으고,
  // 전문가는 그 근거 묶음으로 판단한다. 전문가의 작업 기록이 작게 유지돼 같은 판단을 훨씬 적은 양으로 한다.
  const explore = async () => {
    const rel = `${WORK_DIR}/근거_${member.id}.md`;
    job.activity.push({ at: new Date().toISOString(), text: '탐색원이 근거를 모으는 중' });
    emitJob(job);
    const outlines = localMaterial(base).outlines;
    const message = [
      `[탐색 요청] 너는 ${member.name}(${member.role})의 탐색원이다. 아래 일을 ${member.name}이(가) 판단할 수 있도록, 원본에서 관련 근거를 찾아 한 파일로 정리한다.`,
      '판단·평가·개선안은 쓰지 않는다. 근거만 모은다. 빠뜨리는 것보다 넉넉한 편이 낫지만, 관계없는 것은 넣지 않는다.',
      '',
      '[맡은 일]',
      taskText(job, member).slice(0, 4000),
      '',
      '[찾는 법]',
      ...(outlines.length ? outlines.map((o) => `- 목차 먼저: ${o}`) : []),
      '- Grep으로 위치(줄 번호)를 찾고, Read에 offset·limit을 붙여 그 부분만 읽는다.',
      '',
      `[쓸 파일] ${rel}`,
      '형식 (항목 20~40개, 맡은 일의 관점별로 묶는다):',
      '### 관점 이름',
      '- 위치: 파일:시작줄-끝줄 (또는 화면·URL)',
      '  발췌: 핵심 코드·문구 1~15줄 (그대로 옮긴다)',
      '  보여 주는 것: 이 근거가 무엇을 보여 주는지 한 줄 (사실만)',
      '끝에 "못 찾은 것:" 목록을 둔다.',
      '다 쓰면 "근거 정리 완료"라고만 답한다.',
    ].join('\n');
    try {
      const r = await ask({
        tag: 'explore',
        systemPrompt: `너는 Team AG의 탐색원이다. 큰 원본에서 필요한 근거만 정확히 찾아 위치와 함께 옮겨 적는다. 지어내지 않는다. 한국어로 쓴다. 작업 폴더: ${base}`,
        message,
        model: EXPLORER_MODEL,
        tools: ['Read', 'Grep', 'Glob', 'Write'],
        cwd: base,
        maxTurns: EXPLORER_MAX_TURNS,
        readBudget: EXPLORER_READ_BUDGET,
        canUseTool: makeCanUseTool(member, job, base),
        signal: job.controller.signal,
        memberId: member.id,
        memberName: `${member.name} 탐색원`,
        roomId: room.id,
      });
      chain.tokens = (chain.tokens || 0) + (r.usage?.inputTokens || 0) + (r.usage?.outputTokens || 0) + (r.usage?.cacheCreationTokens || 0);
      if (!fs.existsSync(path.join(base, rel))) return null;
      job.activity.push({ at: new Date().toISOString(), text: `근거 묶음 준비 완료 (${rel})` });
      emitJob(job);
      return rel;
    } catch (err) {
      console.warn('[탐색원] 건너뜀:', err.message);
      return null;
    }
  };
  if (
    job.reason === 'delegated' && room.kind === 'group' && member.id !== LEADER_ID && !job.opts.phase && !job.opts.jam && !job.opts.noExplore &&
    getPrefs().explorer !== false && localMaterial(base).has && (isReviewTask(taskText(job, member)) || /코드|소스|목차_|src_|\.(m?js|html|py|ts)\b/.test(taskText(job, member)))
  ) {
    const ev = await explore();
    if (ev && !job.controller.signal.aborted) {
      const note = `[탐색원이 모은 근거 묶음] ${ev} — 먼저 이 파일을 읽고 이 근거로 판단한다. 근거가 부족한 곳만 Grep으로 원본 위치를 확인한다 (원본을 처음부터 다시 훑지 않는다).`;
      job.opts = { ...job.opts, evidencePath: ev, readBudget: job.opts.readBudget || EXPERT_READ_BUDGET, extraNote: [job.opts.extraNote, note].filter(Boolean).join('\n') };
      if (job.instruction) job.instruction = `${job.instruction}\n\n${note}`;
    }
  }

  // 새 대화에서 가볍게 보완: 지난 작업 기록(수십만 토큰)을 다시 읽지 않고, 결과물·지적 사항·근거만 넘긴다
  const reviseLight = async (first, note, { files = [], needWeb = false } = {}) => {
    job.activity.push({ at: new Date().toISOString(), text: '품질 검사 결과를 반영해 보완 중 (새 대화에서 가볍게)' });
    emitJob(job);
    const saved = { instruction: job.instruction, opts: job.opts };
    const evid = job.opts.evidencePath ? [`- 탐색원이 모은 근거 묶음: ${job.opts.evidencePath}`] : [];
    const notes = fs.existsSync(path.join(base, WORK_DIR, `노트_${member.id}.md`)) ? [`- 네 작업 노트: ${WORK_DIR}/노트_${member.id}.md`] : [];
    job.instruction = [
      '[보완 작업] 네가 방금 낸 결과물을 품질 검사 결과에 맞춰 고친다. 처음부터 다시 조사하지 않는다.',
      '',
      '[맡았던 일]',
      taskText({ ...job, instruction: saved.instruction }, member).slice(0, 3000),
      '',
      '[고칠 결과물]',
      ...(files.length ? files.map((f) => `- ${f} (Read로 연 뒤 Edit로 해당 부분만 고친다)`) : ['- 아래 답변 원문']),
      '',
      '[방금 낸 답변 원문]',
      String(stripSystemLines(first.reply.text) || '').slice(0, 6000),
      '',
      '[참고할 근거]',
      ...evid,
      ...notes,
      '- 원본 확인이 필요하면 Grep(줄 번호 표시)으로 그 위치만 본다.',
      '',
      note,
    ].join('\n');
    job.opts = { ...job.opts, noTranscript: true, fresh: true, noCheckpoint: true, minPp: 0.8, continueTurns: REVISE_MAX_TURNS + 2, dropTools: needWeb ? ['Bash'] : REVISE_DROP_TOOLS, readBudget: REVISE_READ_BUDGET };
    try {
      const second = await attempt(false);
      for (const k of Object.keys(second.reply.usage)) second.reply.usage[k] += first.reply.usage[k] || 0;
      second.reply.toolCalls += first.reply.toolCalls;
      if (!String(second.reply.text || '').trim()) second.reply.text = first.reply.text;
      second.reply.costUsd = (second.reply.costUsd || 0) + (first.reply.costUsd || 0);
      return second;
    } finally {
      job.instruction = saved.instruction;
      job.opts = saved.opts;
    }
  };

  let outcome;
  try {
    try {
      outcome = await attempt(true);
    } catch (err) {
      // 이어가던 세션이 깨졌으면 새 세션으로 한 번 더 시도한다.
      const sess = db.getSession(room.id, member.id);
      if (sess?.session_id && !job.controller.signal.aborted && !/한도|limit|429|중단/.test(String(err.message))) {
        db.clearSession(room.id, member.id);
        job.activity.push({ at: new Date().toISOString(), text: '대화 세션을 새로 시작합니다' });
        emitJob(job);
        outcome = await attempt(false);
      } else {
        throw err;
      }
    }
    if (outcome.reply.incomplete && !job.controller.signal.aborted) outcome = await finishUp(outcome);
    let { reply, latestId } = outcome;
    if (reply.incomplete) reply.text = `${reply.text || ''}\n\n(${reply.budgetHit ? '배정된 사용량을 다 써서' : '작업 단계 한도에 닿아'} 일부만 마쳤습니다. 만든 파일은 방 폴더에 있습니다. "이어서 해줘"라고 하면 계속합니다.)`.trim();

    // 결과 파일: 직접 쓴 파일 + (명령 실행 권한이 있으면) 그동안 새로 생긴 파일
    const files = new Map();
    // 직접 쓴 파일 + 이 작업이 만들기로 정해진 파일(디자인 잼 시안·캡처처럼 명령으로 생기는 것 포함)
    for (const rel of [...written, ...(job.opts.expectFiles || [])]) {
      const info = fileInfo(base, rel);
      if (info) files.set(info.path, info);
    }
    if (member.capabilities.includes('code')) {
      const others = new Set();
      for (const j of jobs.values()) if (j.id !== job.id && j.roomId === job.roomId) for (const p of j.writtenFiles || []) others.add(p);
      for (const f of changedFilesSince(base, startedMs)) if (!files.has(f.path) && !others.has(f.path)) files.set(f.path, f);
    }
    // 채팅 카드에는 최종 결과물만: 중간 작업 폴더와 첨부 폴더는 뺀다.
    for (const key of [...files.keys()]) if (key.startsWith(`${WORK_DIR}/`) || key.startsWith(`${UPLOADS_DIR}/`)) files.delete(key);
    for (const f of job.opts.extraFiles || []) if (!files.has(f.path)) files.set(f.path, f);
    if (member.id === LEADER_ID && job.reason === 'resume') {
      for (const rel of written) {
        if (!/\.md$/i.test(rel) || !rel.startsWith(`${OUTPUTS_DIR}/`)) continue;
        const n = appendAppendix(base, rel);
        if (n) {
          const info = fileInfo(base, rel);
          if (info) files.set(info.path, info);
          job.activity.push({ at: new Date().toISOString(), text: `보고서 끝에 팀원 원문 ${n}개를 붙였습니다` });
        }
      }
    }

    // 분야별 품질 검사 (리서치·기획·마케팅·콘텐츠·BM·개발): 점검표 + 숫자 검증·실행 검사 → 크게 빠지면 한 번 보완
    // 이미 있는 것을 검토·평가하는 위임 일은 '검토 점검표'로 본다 (분야가 없는 법률·디자인 팀원도 포함)
    const review = job.reason === 'delegated' && isReviewTask(taskText(job, member));
    const field = review ? reviewField(member) : fieldOf(member);
    let quality = null;
    if (
      field && getPrefs().qualityGate !== false && !job.opts.phase && !job.opts.noGate && !chain.stopped && !job.controller.signal.aborted &&
      (files.size || (review && [...written].some((r) => /\.(md|txt|html?)$/i.test(r))) || (job.reason === 'delegated' && String(outcome.reply.text || '').length > 700)) &&
      !findMentions(outcome.reply.text || '', roomMembers).some((m) => m.id !== member.id && m.id !== job.delegatorId)
    ) {
      try {
        const trig = job.triggerId ? db.getMessage(job.triggerId) : null;
        const brief = [trig?.text ? `[맡긴 사람의 지시]\n${String(trig.text).slice(0, 2500)}` : '', instructionFor(job, people).slice(0, 1500)].filter(Boolean).join('\n\n');
        const check = async () => {
          // 검토 보고서는 work/ 에 두는 경우가 많아 이 작업이 쓴 문서도 함께 본다
          const checkFiles = new Map(files);
          if (review) for (const rel of written) { const info = fileInfo(base, rel); if (info && /\.(md|txt|html?)$/i.test(rel) && !/^work\/(노트|근거)_/.test(info.path)) checkFiles.set(info.path, info); }
          const content = deliverableText(base, stripSystemLines(outcome.reply.text), checkFiles, { code: Boolean(field.code) });
          const nums = field.numbers ? verifyNumbers(content, job.sources || []) : null;
          const code = field.code ? codeChecks(base, [...files.values()], job.activity) : null;
          const refs = review ? verifyRefs(base, content) : null;
          job.activity.push({ at: new Date().toISOString(), text: field.panel ? '가상 고객 패널과 품질 검사 중' : '결과물 품질 검사 중' });
          emitJob(job);
          const panel = field.panel && getPrefs().customerPanel !== false ? await customerPanel({ member, brief, content, signal: job.controller.signal }) : null;
          const auto = [numberLine(nums), panelLine(panel), codeLine(code), refLine(refs)].filter(Boolean).join(' / ');
          const qc = await qualityCheck({ member, brief, content, numbers: auto, signal: job.controller.signal, field });
          return { nums, qc, panel, code, refs, checkFiles };
        };
        let { nums, qc, panel, code, refs, checkFiles } = await check();
        let revised = false;
        const overBudget = chainUsage(chain.id).pp >= (chain.budgetPp || requestBudgetPp());
        if (overBudget && needsRevision(qc, needsNumberFix(nums) || needsCodeFix(code) || needsRefFix(refs))) job.activity.push({ at: new Date().toISOString(), text: '요청 예산을 다 써서 보완은 건너뜁니다 (검사 결과는 답 끝에 표시)' });
        if (!overBudget && needsRevision(qc, needsNumberFix(nums) || needsCodeFix(code) || needsRefFix(refs)) && !job.controller.signal.aborted) {
          const lines = ['[품질 검사 결과 — 한 번만 보완한다]'];
          if (!qc.pass) lines.push('검토자가 지적한 빠진 점:', ...qc.issues.map((x) => `- ${x}`));
          if (needsNumberFix(nums)) {
            lines.push('', '조회한 자료에서 찾을 수 없는 숫자:', ...nums.unverified.slice(0, 8).map((n) => `- ${n.raw} — "${n.line}"`));
            lines.push('각 숫자마다: 출처를 다시 확인해 출처에 적힌 그대로 고치고 출처를 붙이거나 / 직접 계산·추정한 값이면 같은 줄에 "추정" 또는 "계산"과 계산식을 붙이거나 / 확인할 수 없으면 빼거나 "확인 필요"로 표시한다.');
          }
          lines.push(...panelFeedback(panel));
          lines.push(...codeFeedback(code));
          lines.push(...refFeedback(refs));
          lines.push('', '결과 파일이 있으면 Edit로 해당 부분만 고친다 (전체를 새로 쓰지 않는다). 답변은 고친 뒤의 최종 결과를 처음 답처럼 다시 쓴다.', '보완 내역은 본문(특히 맨 앞)에 넣지 않고 제목에 "보완본·수정본"을 붙이지 않는다. 맨 끝에만 "보완한 점:" 1~3줄을 쓴다.');
          // 작업 기록이 크면(검토·탐색 일) 이어 붙이지 않고 새 대화에서 가볍게 고친다: 결과물 + 지적 사항 + 근거만 들고
          const heavy = review || (outcome.reply.contextTokens || 0) > LIGHT_REVISE_FROM;
          outcome = heavy
            ? await reviseLight(outcome, lines.join('\n'), { files: [...checkFiles.keys()], needWeb: needsNumberFix(nums) })
            : await revise(outcome, lines.join('\n'), { needWeb: needsNumberFix(nums) });
          outcome.reply.text = tidyRevision(outcome.reply.text);
          revised = true;
          for (const rel of written) {
            const info = fileInfo(base, rel);
            if (info && !info.path.startsWith(`${WORK_DIR}/`) && !info.path.startsWith(`${UPLOADS_DIR}/`)) files.set(info.path, info);
          }
          if (field.code) for (const f of changedFilesSince(base, startedMs)) if (!files.has(f.path) && !f.path.startsWith(`${WORK_DIR}/`) && !f.path.startsWith(`${UPLOADS_DIR}/`)) files.set(f.path, f);
          ({ nums, qc, panel, code, refs } = await check());
        }
        quality = { field: field.key, score: qc.score || '', pass: qc.pass, revised, refs: refs ? { total: refs.total, ok: refs.ok.length, missing: refs.missing.length } : null, numbers: nums ? { verified: nums.verified.length, derived: nums.derived.length, unverified: nums.unverified.length } : null, panel: panel ? { avg: panel.avg, overall: panel.overall, msgs: panel.perMsg?.length || 0, stops: panel.stops, n: panel.people.length } : null, code: code ? { files: code.results.length, failed: code.failed.length, tests: code.tests.length } : null };
        const foot = [`품질 점검: ${qc.pass ? '통과' : '일부 보완 필요'}${qc.score ? ` (점검표 ${qc.score})` : ''}${revised ? ' · 검사 후 1회 보완' : ''}`];
        if (nums?.total) foot.push(numberLine(nums));
        if (panel) foot.push(panelLine(panel));
        if (code) foot.push(codeLine(code));
        if (refs?.total) foot.push(refLine(refs));
        if (!qc.pass && qc.issues.length) foot.push(`남은 보완점: ${qc.issues.join(' / ')}`);
        outcome.reply.text = `${stripSystemLines(outcome.reply.text).trim()}\n\n> ${foot.join('\n> ')}`;
      } catch (err) {
        console.warn('[품질 검사] 건너뜀:', err.message);
      }
    }

    // ── v1.1 서버 화면 점검 (디자이너가 HTML을 냈을 때) — AI 0: 서버가 PC·모바일로 열어 캡처하고 대비·넘침·잘린 글자·작은 단추를 잰다.
    // 디자이너는 그 캡처를 직접 보고 한 번 고친다(만든 뒤 한 번도 못 보던 문제). 다시 재서 꼬리말에 붙이고, 최종 PC 캡처를 결과 카드에 올린다.
    if (member.capabilities.includes('shot') && getPrefs().visualCheck !== false && !chain.stopped && !job.controller.signal.aborted && job.opts.jam !== 'critique' && !job.opts.noVisual) {
      const htmls = [...new Set([...(job.opts.expectFiles || []), ...files.keys()])].filter((rel) => /\.html?$/i.test(rel) && rel.startsWith(`${OUTPUTS_DIR}/`) && fs.existsSync(path.join(base, rel))).slice(0, 2);
      if (htmls.length) {
        try {
          job.activity.push({ at: new Date().toISOString(), text: '서버가 시안을 PC·모바일로 열어 확인하는 중' });
          emitJob(job);
          const look = async (tag) => { const out = []; for (const rel of htmls) out.push({ rel, res: await inspectHtml(base, rel, { tag }) }); return out; };
          const firstLook = await look('1차');
          let after = firstLook;
          const shotLines = firstLook.flatMap((f) => f.res.shots.flatMap((x) => [x.rel, ...(x.slices || [])].map((r2, i) => `- ${htmls.length > 1 ? `${path.basename(f.rel)} ` : ''}${x.key}${i ? ` ${i + 1}장` : ''} ${x.width}px: ${r2}`)));
          const issues = firstLook.flatMap((f) => visualIssues(f.res).map((x) => (htmls.length > 1 ? `${path.basename(f.rel)} ${x}` : x)));
          // v1.6 디자인 만들기면 '흔한 모양'과 '원본과 거의 같음'도 서버가 잰다 (AI 0)
          if (job.opts.jam === 'make' || job.opts.styleCheck) {
            for (const f of firstLook) {
              issues.push(...styleIssues(f.res));
              const orig = (chain.nowRes || []).map((o) => changeFromOriginal(o.res, f.res)).filter(Boolean);
              if (orig.length && orig.every((c) => c.same)) issues.push(`원본 화면과 거의 같다(색 차이 ${Math.min(...orig.map((c) => c.color))}, 글꼴 그대로) — 개선 요청이므로 색·글꼴·주인공 표현을 눈에 띄게 바꾼다`);
            }
          }
          const spent = chainUsage(chain.id).pp >= (chain.budgetPp || requestBudgetPp()) * 1.2;
          if (shotLines.length && !job.opts.noVisualFix && !spent) {
            const note = [
              '[서버 화면 점검 — 한 번만 고친다]',
              '서버가 네 시안을 실제 브라우저로 열어 캡처했다. 아래 PNG를 Read로 직접 열어 눈으로 본다:',
              ...shotLines,
              '',
              issues.length ? '서버가 숫자로 잰 문제:' : '서버가 잰 수치에는 큰 문제가 없다. 화면을 보고 판단한다.',
              ...issues.slice(0, 14).map((x) => `- ${x}`),
              '',
              '고칠 순서: 겹침·깨진 배치·가로 넘침·잘린 글자 → 대비 부족(글자색이나 바탕색을 바꿔 기준 이상으로) → 모바일에서 작은 단추(40px 이상) → 화면을 보고 브리프와 어긋나거나 어색한 곳 1~2개.',
              '새로 만들지 말고 Edit로 해당 부분만 고친다. 캡처 명령은 쓰지 않는다 — 고치면 서버가 다시 잰다.',
              '답변: 고친 것 3줄 이내.',
            ].join('\n');
            outcome = await seeAndFix(outcome, note, htmls);
            after = await look('확인');
            // v1.5 2번째 고치기: 서버가 잰 문제가 아직 남았고, 이 작업이 여러 번 고치기를 허락했을 때만 (같은 대화에서)
            for (let round = 2; round <= (job.opts.visualRounds || 1); round++) {
              const left2 = after.flatMap((f) => visualIssues(f.res).map((x) => (htmls.length > 1 ? `${path.basename(f.rel)} ${x}` : x)));
              if (!left2.length || chain.stopped || chainUsage(chain.id).pp >= (chain.budgetPp || requestBudgetPp()) * 1.2) break;
              const lines2 = after.flatMap((f) => f.res.shots.flatMap((x) => [x.rel, ...(x.slices || [])].map((r2) => `- ${r2}`)));
              outcome = await seeAndFix(outcome, ['[서버 화면 점검 — 다시 찍었다. 아직 남은 문제만 고친다]', '새 캡처:', ...lines2, '', '남은 문제:', ...left2.slice(0, 10).map((x) => `- ${x}`), '', 'Edit로 해당 부분만 고친다. 답변: 고친 것 2줄 이내.'].join('\n'), htmls);
              after = await look(`확인${round}`);
            }
          }
          const line = htmls.map((rel, i) => `${htmls.length > 1 ? `${path.basename(rel)} ` : ''}${visualLine(after === firstLook ? null : firstLook[i].res, after[i].res)}`).join(' / ');
          for (const a of after) {
            const pc = a.res.shots.find((x) => x.key === 'PC');
            const info = pc && fileInfo(base, pc.rel);
            if (info) files.set(info.path, info);
          }
          job.visual = { shots: after.flatMap((a) => a.res.shots.flatMap((x) => [x.rel, ...(x.slices || [])])), issues: after.flatMap((a) => visualIssues(a.res)), before: issues.length };
          outcome.reply.text = `${String(outcome.reply.text || '').trim()}\n\n> ${line}`;
        } catch (err) {
          console.warn('[화면 점검] 건너뜀:', err.message);
        }
      }
    }

    ({ reply, latestId } = outcome);
    const tokens = reply.usage.inputTokens + reply.usage.outputTokens;
    chain.calls = (chain.calls || 0) + 1;
    chain.tokens = (chain.tokens || 0) + tokens + (reply.usage.cacheCreationTokens || 0);
    // 이 답에서 다른 팀원을 부르는지 먼저 본다 (부르는 답은 스레드로, 최종 답은 채널로)
    let targets =
      room.kind === 'group' && !chain.stopped && !job.opts.noDelegate
        ? resolveCalls(room, reply.text, roomMembers, { exclude: [member.id, job.delegatorId] }).targets
        : [];
    // 토픽 공유의 "할 일 없음"처럼 올릴 필요 없는 답은 채팅에 남기지 않는다 (사용량은 센다)
    if (job.opts.quietIf && new RegExp(job.opts.quietIf).test(String(reply.text || '').trim())) {
      job.resultText = reply.text || '';
      job.resultMessage = null;
      job.status = 'done';
      job.finishedAt = new Date().toISOString();
      emitJob(job);
      return;
    }
    // v1.1 실패 기록(팀원) · 팀장 최종 보고가 실패를 첫머리에 말하지 않으면 서버가 맨 위에 붙인다
    if (member.id !== LEADER_ID) {
      const f = detectFailure(job, reply, base, member);
      if (f) (chain.failures = chain.failures || []).push(f);
    } else if (job.reason === 'resume' && chain.failures?.length && !chain.failuresShown) {
      chain.failuresShown = true;
      const head = String(reply.text || '').split('\n').filter((l) => l.trim()).slice(0, 3).join(' ');
      if (!/(못 ?(했|만들|끝|마쳤|함)|실패|빠졌|중단|끊겼)/.test(head)) reply.text = `> ⚠ 서버 확인: ${chain.failures.map((x) => `${x.name} — ${x.what}${x.why ? ` (${x.why})` : ''}`).join(' / ')}\n\n${reply.text || ''}`;
    }
    // v1.1 팀장이 팀원을 부르면 예상 사용량을 실측 숫자로 알린다 (요청마다 한 번)
    if (member.id === LEADER_ID && targets.length && !chain.estimated && !job.opts.phase) {
      chain.estimated = true;
      const est = estimateLine('delegate', targets.length);
      if (est) postSystem(room.id, est, { estimate: true });
    }
    let threadId = null;
    if (room.kind === 'group' && chain.threadId) {
      if (chain.inThread || job.opts.internal || job.reason === 'delegated' || targets.length) threadId = chain.threadId;
    }
    const msg = db.addMessage({
      threadId,
      roomId: room.id,
      authorKind: 'agent',
      authorId: member.id,
      text: reply.text || '(답변 없음)',
      files: [...files.values()],
      meta: {
        model: reply.model,
        durationMs: reply.durationMs,
        toolCalls: reply.toolCalls,
        tokens,
        apiEquivalentUsd: reply.costUsd,
        reason: job.reason,
        ...(threadId ? { internal: true } : {}),
        // 채널에 올라가는 최종 답에는 이 요청 전체의 사용량을 붙인다 (Team AG가 쓴 양만)
        ...(!threadId && !job.opts.phase
          ? { usage: { calls: chain.calls, tokens: chain.tokens, fiveStart: chain.fiveStart ?? null, fiveEnd: fiveHourPercent() } }
          : {}),
        ...(job.opts.phase ? { phase: job.opts.phase } : {}),
        ...(quality ? { quality } : {}),
      },
    });
    // 요청이 끝나 채널에 최종 답이 올라가면 사용량 보고를 붙인다 (테스트 모드면 팀원별로 자세히)
    if (!threadId && !job.opts.phase && !chain.reported) {
      chain.reported = true;
      const fiveStart = chain.fiveStart ?? null;
      setTimeout(async () => {
        if (chain.reportWait) await Promise.race([chain.reportWait, new Promise((r) => setTimeout(r, 90_000))]); // v1.5.1 스킨 캡처 안내가 먼저 올라가게
        const text = usageReport(chain.id, { fiveStart, fiveEnd: fiveHourPercent(), budgetPp: chain.budgetPp, detail: Boolean(getPrefs().testMode) });
        { const u = chainUsage(chain.id); recordRequest({ kind: chain.kind || 'delegate', pp: u.pp, members: u.byMember?.size || 0, calls: u.calls || 0 }); }
        // v1.1 GitHub 원본을 고쳤으면 patch 파일로 돌려준다
        try {
          const ps = repoPatches(base, stampNow());
          for (const pt of ps) {
            const info = fileInfo(base, pt.rel);
            const pm = db.addMessage({ roomId: room.id, authorKind: 'system', text: `원본 저장소에서 고친 파일 ${pt.files.length}개를 patch로 묶었습니다: ${pt.files.slice(0, 8).join(', ')}${pt.files.length > 8 ? ' …' : ''}\n적용: 저장소 폴더에서 git apply "${path.basename(pt.rel)}"`, files: info ? [info] : [], meta: { patch: true } });
            broadcast('message', pm);
          }
        } catch (err) {
          console.warn('[patch] 건너뜀:', err.message);
        }
        // 가벼운 대화(1%p 미만)는 테스트 모드가 아니면 보고를 붙이지 않는다
        if (text && (getPrefs().testMode || chainUsage(chain.id).pp >= 1)) postSystem(room.id, text, { usageReport: true });
      }, 1500);
    }
    // 이 팀원이 실제로 본 마지막 메시지까지만 '읽음'으로 둔다.
    // (일하는 동안 다른 팀원이 올린 메시지는 다음 차례에 보이도록)
    if (!job.opts.noSession) db.saveSession(room.id, member.id, { sessionId: reply.sessionId, lastSeenId: latestId, ctxTokens: reply.contextTokens || null, costTotal: reply.costTotal ?? null });
    broadcast('message', msg);
    if (threadId) broadcast('thread', db.threadSummary(room.id, threadId));
    job.resultText = reply.text || '';
    job.resultMessage = msg;
    // 맡은 일의 결과를 모아 둔다 (원칙 5: 상호 코멘트에 쓴다)
    if (job.reason === 'delegated' && job.delegatorId) addBatchResult(chain, job.delegatorId, { memberId: member.id, name: member.name, text: reply.text || '', files: msg.files || [] });
    if (room.kind === 'group') applyTaskMarkers(room.id, reply.text);
    if (job.reason === 'final_review') onFinalReviewDone(room.id);
    job.status = 'done';
    job.resultMessageId = msg.id;
    job.finishedAt = new Date().toISOString();
    emitJob(job);

    // 답변에서 다른 팀원을 불렀으면 일을 넘긴다.
    if (room.kind === 'group' && !chain.stopped && !job.opts.noDelegate) {
      if (targets.length) {
        const ids = targets.map((t) => t.id);
        chain.waiters.set(member.id, new Set(ids));
        chain.batches = chain.batches || new Map();
        chain.batches.set(member.id, []);
        // 원칙 2: 부를 때 붙인 등급 (@이름[opus/high])
        const grades = parseGrades(reply.text, targets);
        const brief = briefFrom(room, msg, people, `${member.name}의 지시 (#${msg.id}): ${reply.text}`);
        // 원칙 3: 같은 분야 2명 이상은 함께 일한다 — 디자이너는 디자인 잼, 그 밖의 분야는 같은 분야 협업
        const groups = new Map();
        for (const t of targets) {
          const k = classKey(t);
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(t);
        }
        for (const [k, group] of groups) {
          if (group.length < 2) continue;
          if (k === 'designer') {
            const jamTeam = pickJamDesigners(group);
            if (!jamTeam) continue;
            const jamIds = new Set(jamTeam.map((m) => m.id));
            for (const t of group) if (!jamIds.has(t.id)) chain.waiters.get(member.id)?.delete(t.id); // 인원 초과분은 빠진다
            runDesignTeam(room.id, { designers: jamTeam, brief, chain, finalInternal: true })
              .then((r) => {
                addBatchResult(chain, member.id, { memberId: jamTeam[0].id, name: `${jamTeam.map((m) => m.name).join('·')} (디자인 잼)`, text: r.text || '', files: r.files || [], team: true });
                releaseWaiters(chain, member.id, [...jamIds], r.message?.id || msg.id, r.files, ids);
              })
              .catch((err) => {
                postSystem(room.id, `디자인 잼 중 문제가 생겼습니다. ${friendly(String(err.message || err))}`, { error: true });
                releaseWaiters(chain, member.id, [...jamIds], msg.id, [], ids);
              });
          } else {
            const teamIds = group.map((m) => m.id);
            runClassTeam(room.id, { members: group, brief, chain, grades, finalInternal: true })
              .then((r) => {
                const lead = group.find((m) => m.id === r.lead) || group[0];
                addBatchResult(chain, member.id, { memberId: lead.id, name: `${group.map((m) => m.name).join('·')} (같은 분야 협업)`, text: r.text || '', files: r.files || [], team: true });
                releaseWaiters(chain, member.id, teamIds, r.message?.id || msg.id, r.files, ids);
              })
              .catch((err) => {
                postSystem(room.id, `같은 분야 협업 중 문제가 생겼습니다. ${friendly(String(err.message || err))}`, { error: true });
                releaseWaiters(chain, member.id, teamIds, msg.id, [], ids);
              });
          }
          const taken = new Set(group.map((m) => m.id));
          targets = targets.filter((t) => !taken.has(t.id));
        }
        // 테스트 모드: 팀원은 2명까지만 (나머지 분야는 다음 테스트에서)
        if (getPrefs().testMode && targets.length > TEST_MAX_MEMBERS) {
          const dropped = targets.slice(TEST_MAX_MEMBERS);
          targets = targets.slice(0, TEST_MAX_MEMBERS);
          jamThreadNote(room.id, chain.threadId || null, `테스트 모드라 ${targets.map(callName).join(', ')} 님만 진행합니다. ${dropped.map(callName).join(', ')} 님은 다음 테스트에서 따로 불러 주세요.`);
        }
        // 사용량 예산: 남은 예산에서 팀장 마무리 몫(20%)을 빼고 팀원끼리 나눈다
        {
          const total = chain.budgetPp || requestBudgetPp();
          const avail = Math.max(0, total * 0.8 - chainUsage(chain.id).pp);
          chain.memberPp = Math.max(0.8, avail / Math.max(1, targets.length));
        }
        // v1.1 디자인을 '만드는' 디자이너는 팀장이 sonnet을 붙였어도 Opus로 올린다 (아래 1명 한도는 그대로 적용)
        if (getPrefs().memberOpus !== false && !isReviewTask(reply.text || '')) for (const t of targets) {
          if (!t.capabilities.includes('shot')) continue;
          const g = grades.get(t.id) || {};
          if (!/opus|fable/.test(String(g.model || ''))) grades.set(t.id, { ...g, model: 'opus', effort: g.effort || 'high' });
        }
        // Opus·Fable은 한 요청에 1명까지: 넘치면 sonnet으로 낮추고 알린다 (같은 일이 sonnet이면 사용량이 절반 정도)
        const lowered = [];
        for (const t of targets) {
          const g = grades.get(t.id);
          if (!g || !/opus|fable/.test(String(g.model))) continue;
          if ((chain.opusUsed || 0) < opusPerRequest()) chain.opusUsed = (chain.opusUsed || 0) + 1;
          else { g.model = 'sonnet'; if (g.effort === 'max' || g.effort === 'xhigh') g.effort = 'high'; lowered.push(callName(t)); }
        }
        if (lowered.length) jamThreadNote(room.id, chain.threadId || null, `사용량을 아끼려고 ${lowered.join(', ')} 님은 Opus 대신 Sonnet으로 진행합니다${opusPerRequest() ? ' (한 요청에 Opus는 팀원 1명까지)' : ' (팀 운영 설정에서 \'팀원도 Opus 쓰기\'를 켜면 1명까지 Opus)'}.`);
        for (const t of targets) {
          const g = grades.get(t.id);
          const child = schedule(chain, t, { reason: 'delegated', triggerId: msg.id, delegatorId: member.id, opts: { ...(g ? { model: g.model, ...(g.effort ? { effort: g.effort } : {}) } : {}), budgetPp: chain.memberPp } });
          if (child) child.siblings = ids;
          else chain.waiters.get(member.id)?.delete(t.id);
        }
        if (chain.waiters.get(member.id)?.size === 0) chain.waiters.delete(member.id);
      }
    }
  } catch (err) {
    const stopped = job.controller.signal.aborted || chain.stopped;
    job.status = stopped ? 'cancelled' : 'error';
    job.error = String(err.message || err);
    job.finishedAt = new Date().toISOString();
    emitJob(job);
    if (job.reason === 'final_review') onFinalReviewFailed(room.id);
    if (!stopped) {
      console.error(`[작업 오류] ${room.id} ${member.id} (${job.reason}): ${job.error}`);
      postSystem(room.id, `${member.name}: 작업 중 문제가 생겼습니다. ${friendly(job.error)}`, { memberId: member.id, error: true });
    }
  } finally {
    cancelApprovalsForJob(job.id);
    if (!chain.stopped) finishDelegation(job);
    job.done?.(job);
  }
}

function delegatedInGroup(job, room) {
  return room.kind === 'group' && job.reason === 'delegated';
}

function friendly(msg) {
  if (/log ?in|auth|credential|401|unauthorized|oauth/i.test(msg)) return `Claude 로그인이 필요해 보입니다. PowerShell에서 claude 를 실행해 로그인하세요. (${msg})`;
  if (/rate.?limit|429|usage limit/i.test(msg)) return `사용량 한도에 닿았을 수 있습니다. 초기화 후 다시 시도하세요. (${msg})`;
  return msg;
}

// 디자인 잼 브리프: 요청 원문 + (팀장이 맡겼으면) 팀장의 지시 + 첨부 경로
function briefFrom(room, msg, people, extra = null) {
  const root = msg.threadId ? db.getMessage(msg.threadId) : null;
  const parts = [];
  const userMsgs = [root, msg].filter((m) => m && m.authorKind === 'user');
  for (const m of userMsgs) {
    parts.push(`사용자 요청 (#${m.id}): ${m.text}`);
    if (m.attachments?.length) parts.push(`  첨부: ${m.attachments.map((a) => a.path).join(', ')}`);
  }
  if (extra) parts.push(extra);
  return parts.join('\n').slice(0, 6000);
}

// zip 첨부는 서버가 미리 풀고 목차를 만든다 (팀원이 압축 해제·목차 스크립트를 만드느라 쓰던 사용량 0으로)
// 문서 첨부를 Markdown 변환본과 짝지어 둔다 (MarkItDown 스위치가 켜져 있을 때)
export function withConverted(room, attachments = []) {
  if (!getPrefs().markitdown || !attachments.some((a) => DOC_EXT.test(a.path || ''))) return attachments;
  const base = ensureRoomDir(room);
  return attachments.map((a) => {
    if (!DOC_EXT.test(a.path || '') || a.converted) return a;
    try {
      const c = convertDoc(base, a.path);
      return c ? { ...a, converted: c } : a;
    } catch (err) {
      console.warn('[문서 변환] 실패:', a.path, err.message);
      return a;
    }
  });
}

export function withUnzipped(room, attachments = []) {
  if (!attachments.some((a) => /\.zip$/i.test(a.path || ''))) return attachments;
  const base = ensureRoomDir(room);
  return attachments.map((a) => {
    if (!/\.zip$/i.test(a.path || '')) return a;
    try {
      const z = ensureUnzipped(base, a.path, { mini: Boolean(getPrefs().testMode) });
      return z ? { ...a, unzipped: z } : a;
    } catch (err) {
      console.warn('[zip] 풀기 실패:', a.path, err.message);
      return a;
    }
  });
}

// v1.1 메시지의 GitHub 주소 → 서버가 원본을 받아 zip처럼 정리한 '첨부'로 붙인다 (공개 저장소)
export function withRepos(room, text, attachments = []) {
  const urls = findRepoUrls(text);
  if (!urls.length || freeMode()) return { attachments, errors: [] };
  const base = ensureRoomDir(room);
  const errors = [];
  const add = [];
  for (const r of urls) {
    try {
      const z = ensureRepo(base, r);
      add.push({ name: `${r.owner}/${r.name} (GitHub 원본${z.repo?.commit ? ` @ ${z.repo.commit}` : ''})`, path: z.outline, size: 0, unzipped: z, repo: true });
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { attachments: [...attachments, ...add], errors };
}

// ---------- 바깥에서 부르는 함수 ----------
export function handleUserMessage(roomId, { text, attachments = [], threadId = null }) {
  const room = db.getRoom(roomId);
  if (!room) throw Object.assign(new Error('방을 찾을 수 없습니다.'), { status: 404 });
  const people = membersById();
  const roomMembers = room.memberIds.map((id) => people[id]).filter(Boolean);
  if (threadId) {
    const root = db.getMessage(Number(threadId));
    if (!root || root.roomId !== roomId || root.threadId) throw Object.assign(new Error('스레드를 찾을 수 없습니다.'), { status: 404 });
    threadId = root.id;
  }

  const repos = withRepos(room, text, attachments);
  attachments = withConverted(room, withUnzipped(room, repos.attachments));
  let msg = db.addMessage({ roomId, authorKind: 'user', text, attachments, threadId });
  broadcast('message', msg);
  if (repos.errors.length) postSystem(roomId, `GitHub 원본을 받지 못했습니다: ${repos.errors.join(' / ')}`, { error: true });
  if (threadId) broadcast('thread', db.threadSummary(roomId, threadId));
  const blocked = usageBlocked();
  if (blocked) {
    postSystem(
      roomId,
      `5시간 사용량이 ${blocked.now}%라 새 작업을 멈췄습니다 (멈춤 기준 ${blocked.limit}%). 사용량이 초기화된 뒤 다시 보내거나, 왼쪽 아래 사용량에서 멈춤 기준을 바꿔 주세요.`,
      { usageBlocked: true },
    );
    return { message: msg, jobs: [] };
  }

  // 5시간 남은 사용량이 이 요청의 예산보다 적으면 먼저 묻는다 (어제처럼 한도에 걸려 끝내지 못하는 일을 막는다)
  let budgetOverride = null;
  {
    const said = String(text || '').trim();
    const pend = pendingBudget.get(roomId);
    const sub = summarizeUsage(getLastRateLimit())?.subscription || {};
    const resetAt = sub.fiveHourResetsAt ? new Date(Number(sub.fiveHourResetsAt) * (Number(sub.fiveHourResetsAt) < 1e12 ? 1000 : 1)) : null;
    const five = resetAt && resetAt.getTime() < Date.now() ? 0 : fiveHourPercent();
    if (pend && /^(그래도\s*)?진행$|^줄여서\s*진행$/.test(said)) {
      pendingBudget.delete(roomId);
      // 예산은 Pro 기준 %p, 남은 사용량은 지금 플랜 기준 % → Pro 기준으로 바꿔 비교한다
      if (/줄여서/.test(said) && five != null) budgetOverride = Math.max(2, Math.floor((100 - five - 3) * planMult()));
      ({ text, attachments, threadId } = pend);
      msg = pend.msg;
    } else if (five != null && (100 - five) * planMult() < requestBudgetPp() && !threadId) {
      pendingBudget.set(roomId, { msg, text, attachments, threadId });
      const left = Math.max(0, Math.round(100 - five));
      postSystem(
        roomId,
        `5시간 사용량이 ${left}% 남았습니다 (${planLabel()} 기준${resetAt ? `, 초기화 ${hhmm(resetAt.toISOString())}` : ''}). 이 요청의 예산은 약 ${(requestBudgetPp() / planMult()).toFixed(1)}%라 중간에 한도에 걸릴 수 있습니다.\n그래도 하려면 "진행", 남은 만큼으로 줄여서 하려면 "줄여서 진행"이라고 보내 주세요. 초기화 뒤에 하려면 그대로 두셔도 됩니다.`,
        { budgetAsk: true },
      );
      return { message: msg, jobs: [] };
    }
  }

  // v1.5 혼자 모드(대조군): "/혼자 …" 또는 "[혼자] …"로 보내면 팀 없이 Opus 한 명이 같은 도구·같은 예산으로 처음부터 끝까지 한다.
  // Team AG 결과와 품질·사용량·시간을 같은 계량기로 비교하려는 것 (Claude 1:1과 같은 조건).
  const soloMode = /^\s*(\/혼자|\[혼자\])/.test(String(text || '')) && people.solo;
  let targets;
  if (soloMode) {
    if (!room.memberIds.includes('solo')) { room.memberIds = [...room.memberIds, 'solo']; db.setRoomMembers(room.id, room.memberIds); broadcast('rooms', db.listRooms()); }
    targets = [people.solo];
  } else if (room.kind === 'dm') targets = roomMembers.slice(0, 1);
  else {
    // 사용자가 "@데이터팀 검토해줘"처럼 팀만 지목한 검토 요청은 팀장 검토 계획으로 보낸다 (팀 안에서 필요한 사람을 팀장이 고른다)
    const teamReview = !findMentions(text, roomMembers).length && findTeamCalls(text, Object.values(membersById())).length && wantsReviewPipeline(text, msg.attachments);
    targets = teamReview ? [] : resolveCalls(room, text, roomMembers).targets;
    if (!targets.length) {
      const leader = roomMembers.find((m) => m.id === LEADER_ID);
      if (leader) targets = [leader];
    }
  }
  if (!targets.length) {
    postSystem(roomId, '이 방에는 팀장이 없어서 답할 팀원이 정해지지 않았습니다. @이름 으로 팀원을 불러 주세요.');
    return { message: msg, jobs: [] };
  }
  const chain = newChain(roomId);
  if (budgetOverride) chain.budgetPp = budgetOverride;
  if (soloMode) { chain.kind = 'solo'; chain.budgetPp = Math.round(chain.budgetPp * 1.5); } // Team AG의 '검토 + 시안'과 같은 예산
  meterCtx.enterWith({ chainId: chain.id }); // 토픽 공유·잼·협업도 이 요청의 사용량으로 센다
  if (room.kind === 'group') {
    // 단체방: 이 요청이 스레드가 된다. 팀원끼리의 대화는 스레드에, 최종 답은 채널에.
    chain.threadId = threadId || msg.id;
    chain.inThread = Boolean(threadId);
  }
  // 사용자가 같은 분야 팀원을 2명 이상 함께 부르면 함께 일한다 (디자이너는 디자인 잼, 그 밖은 같은 분야 협업)
  if (room.kind === 'group' && targets.length >= 2) {
    const groups = new Map();
    for (const t of targets) {
      if (!groups.has(classKey(t))) groups.set(classKey(t), []);
      groups.get(classKey(t)).push(t);
    }
    const brief = briefFrom(room, msg, people);
    for (const [k, group] of groups) {
      if (group.length < 2) continue;
      if (k === 'designer') {
        const jamTeam = pickJamDesigners(group);
        if (!jamTeam) continue;
        runDesignTeam(roomId, { designers: jamTeam, brief, chain }).catch((err) =>
          postSystem(roomId, `디자인 잼 중 문제가 생겼습니다. ${friendly(String(err.message || err))}`, { error: true }),
        );
      } else {
        runClassTeam(roomId, { members: group, brief, chain, finalInternal: false }).catch((err) =>
          postSystem(roomId, `같은 분야 협업 중 문제가 생겼습니다. ${friendly(String(err.message || err))}`, { error: true }),
        );
      }
      const taken = new Set(group.map((m) => m.id));
      targets = targets.filter((t) => !taken.has(t.id));
    }
  }
  // 원칙 4: 팀장에게 온 새 요청이면 먼저 모든 팀원이 토픽을 보고 판단만 남긴다 → 팀장이 누가 결과물을 낼지 정한다
  const onlyLeader = targets.length === 1 && targets[0].id === LEADER_ID;
  // 검토·분석 요청 + 첨부 원본: 서버가 자료를 모으고 분야별 전문가가 한 번에 판단하는 파이프라인 (에이전트 반복 없음)
  if (room.kind === 'group' && onlyLeader && !threadId && !findMentions(text, roomMembers).length && wantsReviewPipeline(text, msg.attachments)) {
    runReviewPipeline(room, msg, chain).catch((err) => {
      console.error(`[검토 파이프라인 오류] ${err?.stack || err}`);
      postSystem(roomId, `검토 중 문제가 생겼습니다. ${friendly(String(err.message || err))}`, { error: true });
    });
    return { message: msg, jobs: [] };
  }
  if (room.kind === 'group' && onlyLeader && !threadId && !findMentions(text, roomMembers).length && shouldShareTopic(text, attachments)) {
    chain.maxRuns = (chain.maxRuns || settings.maxAgentRunsPerRequest) + roomMembers.length;
    runTopicScan(roomId, { msg, chain })
      .catch((err) => {
        console.error(`[토픽 공유 오류] ${err?.stack || err}`);
        return [];
      })
      .then((takes) => {
        if (chain.stopped) return;
        const block = takesBlock(takes);
        const zb = zipBrief(room, msg.attachments || []);
        schedule(chain, targets[0], {
          reason: 'user',
          triggerId: msg.id,
          instruction: `[너에게 온 일]\n위 대화의 마지막 사용자 메시지(#${msg.id})에 답하라.${block ? `\n\n${block}` : ''}${zb ? `\n\n${zb}` : ''}`,
          opts: zb ? { readBudget: LEADER_PLAN_READ_BUDGET } : {},
        });
      });
    return { message: msg, jobs: [] };
  }
  if (soloMode) {
    // 혼자 모드: 팀원을 부르지 않는다. 첨부 zip은 팀장과 같은 안내(목차·공용 자료)를 받는다.
    const sz = zipBrief(room, msg.attachments || []);
    const job = schedule(chain, people.solo, { reason: 'user', triggerId: msg.id, instruction: `[너에게 온 일 — 혼자 모드: 팀원을 부르지 않고 처음부터 끝까지 직접 한다]\n위 대화의 마지막 사용자 메시지(#${msg.id})를 처리하라. 맨 앞의 "/혼자"는 실험 표시이니 무시한다.${sz ? `\n\n${sz}` : ''}`, opts: { noDelegate: true, maxTurns: 60, noCheckpoint: true } }); // v1.6 1:1처럼 중간에 끊지 않는다 (12/10 혼자 모드도 3번 끊겨 파일을 다시 읽었다)
    return { message: msg, jobs: job ? [publicJob(job)] : [] };
  }
  const zb = targets.length === 1 && targets[0].id === LEADER_ID ? zipBrief(room, msg.attachments || []) : '';
  const created = targets
    .map((t) => schedule(chain, t, zb ? { reason: 'user', triggerId: msg.id, instruction: `[너에게 온 일]\n위 대화의 마지막 사용자 메시지(#${msg.id})에 답하라.\n\n${zb}`, opts: { readBudget: LEADER_PLAN_READ_BUDGET } } : { reason: 'user', triggerId: msg.id }))
    .filter(Boolean);
  return { message: msg, jobs: created.map(publicJob) };
}

// ═══════════════════════════════════════════════════════════════════════════
// 검토·분석 파이프라인 (구조 개편, 2026-12-08)
// 문제: 분석 일을 "도구를 쓰며 스스로 돌아다니는 에이전트 반복"으로 시키면, 반복할 때마다 기록 전체(시작만 7만 토큰 안팎)를
//       다시 읽어 비용이 '반복 횟수 × 기록 크기'로 곱해진다. 도구 없이 한 번에 답하는 호출은 6천~1만 토큰이었다.
// 해결: 자료를 찾아 모으는 일은 서버(AI 0)가 하고, 분야별 전문가는 그 자료 묶음으로 "한 번에" 판단한다.
//       더 볼 곳이 있으면 전문가가 위치를 적고, 서버가 꺼내 와 한 번 더 준다. 세분화(분야별 전문가)는 그대로.
// ═══════════════════════════════════════════════════════════════════════════
const REVIEW_WORDS = /검토|평가|피드백|리뷰|점검|진단|개선|분석|살펴|문제점/;
export function wantsReviewPipeline(text, attachments) {
  if (getPrefs().reviewPipeline === false) return false;
  return REVIEW_WORDS.test(String(text || '')) && (attachments || []).some((a) => a.unzipped);
}





// 검토 계획용 팀원 목록: 팀별로 묶어 "id | 이름 | 역할"
function pipelineRoster(staff) {
  const lines = [];
  const used = new Set();
  for (const t of loadTeams()) {
    const ms = teamMembers(t, staff).filter((m) => !used.has(m.id));
    if (!ms.length) continue;
    lines.push(`${t.name}:`);
    for (const m of ms) { used.add(m.id); lines.push(`- ${m.id} | ${callName(m)} | ${m.role}`); }
  }
  const rest = staff.filter((m) => !used.has(m.id));
  if (rest.length) { lines.push('개별 전문가:'); for (const m of rest) lines.push(`- ${m.id} | ${callName(m)} | ${m.role}`); }
  return lines;
}

// 설정 파일 묶음을 받을 팀원 (코드·보안·개인정보 쪽)
function wantsConfig(m) {
  return /developer|security|backend|frontend|qa|privacy/.test(`${m.id} ${m.base}`) || /개발|보안|코드|백엔드|프론트|테스트|QA|개인정보/.test(m.role || '');
}




const capText = (t, n) => (String(t).length > n ? `${String(t).slice(0, n)}\n…(이후 생략)` : String(t));
function readRel(base, rel, n) { try { return capText(fs.readFileSync(path.join(base, rel), 'utf8'), n); } catch { return ''; } }
function reviewPrinciples() {
  const t = readRel(PATHS.root, path.join('library', 'craft', '검토_원칙.md'), 6000);
  return t.split('\n## 1.')[1] ? `## 1.${t.split('\n## 1.')[1]}` : t;
}

// 파이프라인 단계도 화면에 '작업 중'으로 보이게 한다 (작업 목록·팀원 줄·진행 막대)
function pipeJob(room, member, chain, text) {
  const job = { id: randomUUID(), roomId: room.id, memberId: member.id, memberName: member.name, reason: 'pipeline', status: 'running', activity: [{ at: new Date().toISOString(), text }], waitingApproval: false, createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), chain, controller: new AbortController(), opts: {} };
  jobs.set(job.id, job);
  emitJob(job);
  return {
    act(t) { job.activity.push({ at: new Date().toISOString(), text: t }); emitJob(job); },
    done(status = 'done') { job.status = chain.stopped ? 'cancelled' : status; job.finishedAt = new Date().toISOString(); emitJob(job); },
  };
}

// 요청이 디자인·UI 쪽인지, 사용자가 다른 분야를 직접 말했는지
const DESIGN_REQ = /디자인|UI|UX|화면|편의|레이아웃|시안|스킨|테마|홈페이지|랜딩|사용성/i;
const WHOLE_REQ = /전체|전반|분야별|모든 분야|출시 전|출시전|종합/;
const EXTRA_FIELDS = [
  { name: '기획', re: /기능|아이디어|기획|전환|수익|요금|가격/, ids: /^(strategist|bm|market|researcher)$/ },
  { name: '음악', re: /음악|사운드|소리|화성|연주|반주/, ids: /^musician$/ },
  { name: 'QA', re: /버그|오류|에러|결제 흐름|테스트|QA|동작/, ids: /^qa$/ },
  { name: '법률', re: /약관|법|개인정보|광고 문구/, ids: /^(legal|privacy|commerce)$/ },
  { name: '개발', re: /코드|성능|속도|로딩|보안/, ids: /^(developer|security|backend)$/ },
];
export function reviewScope(text) {
  const t = String(text || '');
  const design = DESIGN_REQ.test(t) && !WHOLE_REQ.test(t);
  const extra = EXTRA_FIELDS.filter((f) => f.re.test(t));
  const designTeam = new Set(loadTeams().find((x) => x.id === 'design')?.members || []);
  const allows = (m) => designTeam.has(m.id) || designTeam.has(m.base) || /frontend/.test(`${m.id} ${m.base}`) || extra.some((f) => f.ids.test(m.id) || f.ids.test(m.base || ''));
  return { design, extra: extra.map((f) => f.name), allows };
}
// v1.4 검토 전에 서버가 현재 화면을 찍는다 (AI 0): 풀린 자료에서 대표 HTML 페이지(홈·앱)를 고른다. 약관류는 뺀다.
const PAGE_SKIP = /(^|\/)(terms|privacy|refund|licenses?|legal|docs?|test|tests|examples?|vendor)(\/|$)/i;
export function findPages(base, dirRel, max = 3) {
  const root = path.join(base, dirRel);
  const found = [];
  const walk = (abs, rel, depth) => {
    if (depth > 3) return;
    let ents = [];
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!/^(node_modules|__MACOSX)$/.test(e.name) && !e.name.startsWith('.') && !PAGE_SKIP.test(r)) walk(path.join(abs, e.name), r, depth + 1); }
      else if (e.name.toLowerCase() === 'index.html' && !PAGE_SKIP.test(r)) found.push({ rel: r, depth });
    }
  };
  walk(root, '', 0);
  found.sort((a, b) => a.depth - b.depth || a.rel.localeCompare(b.rel));
  return found.slice(0, max).map(({ rel }) => {
    const parts = rel.split('/').slice(0, -1);
    return { rel: `${dirRel}/${rel}`, key: parts.length ? parts[parts.length - 1].replace(/[^\w가-힣-]/g, '') || 'page' : 'home' };
  });
}
// 디자인 개선 요청이면 검토 뒤 시안까지 만든다 ("진단해 줘"가 아니라 "고쳐 줘")
const MAKE_REQ = /개선|시안|리뉴얼|리디자인|바꿔|바꾸|고쳐|새로\s*(만들|디자인|짜)|만들어|디자인해/;
export function wantsMakeAfterReview(text, scope) {
  return Boolean(scope?.design) && MAKE_REQ.test(String(text || '')) && getPrefs().reviewThenMake !== false;
}
async function runReviewPipeline(room, msg, chain) {
  const people = membersById();
  const roomMembers = room.memberIds.map((id) => people[id]).filter(Boolean);
  const leader = roomMembers.find((m) => m.id === LEADER_ID);
  const base = ensureRoomDir(room);
  const z = (msg.attachments || []).find((a) => a.unzipped)?.unzipped;
  const threadId = chain.threadId;
  const note = (t) => jamThreadNote(room.id, threadId, t);
  const say = (member, text, files = [], meta = {}, inThread = true) => {
    const m = db.addMessage({ roomId: room.id, authorKind: 'agent', authorId: member.id, text, files, threadId: inThread ? threadId : null, meta: { pipeline: true, ...(inThread ? { internal: true } : {}), ...meta } });
    broadcast('message', m);
    if (inThread && threadId) broadcast('thread', db.threadSummary(room.id, threadId));
    return m;
  };
  const request = String(msg.text || '');
  const outline = readRel(base, z.outline, 4000).split('\n## 큰 파일')[0];
  const digests = (z.digests || []).map((d) => ({ rel: d, kind: /작업규칙/.test(d) ? '규칙' : /화면문구/.test(d) ? '화면문구' : /약관/.test(d) ? '약관' : /요금/.test(d) ? '요금' : '자료' }));
  // 방에 없는 팀원도 팀으로는 고를 수 있다 (고르면 방에 들여보낸다). 사용자가 팀을 지목했으면 그 팀 안에서만 고른다.
  const everyone = Object.values(people).filter((m) => m.id !== LEADER_ID && !m.hidden && m.id !== 'operator');
  const userTeams = findTeamCalls(String(msg.text || ''), everyone).map((c) => c.team);
  const staff = userTeams.length ? everyone.filter((m) => userTeams.some((t) => teamMembers(t, [m]).length)) : [...new Map([...roomMembers, ...everyone].filter((m) => m.id !== LEADER_ID && !m.hidden && m.id !== 'operator').map((m) => [m.id, m])).values()];
  let maxPick = getPrefs().testMode ? TEST_MAX_MEMBERS : 6;
  note(`검토 방식: 서버가 자료를 모으고, 분야별 전문가가 한 번에 판단합니다 (팀장 계획 → 자료 묶음 → 분야별 검토 → 근거 대조·품질 검사 → 팀장 정리).`);
  chain.kind = 'review';
  { const est = estimateLine(wantsMakeAfterReview(request, reviewScope(request)) ? 'review_design' : 'review'); if (est) note(est); }
  // v1.1 요청 종류에 맞는 사람만: 디자인·UI 요청이면 디자인팀 + 프론트엔드 중심. 다른 분야는 사용자가 그 분야를 말했을 때만.
  const scope = reviewScope(request);
  // v1.5 시안까지 만드는 요청이면 글 검토는 짧게: 2명(디자이너 + 프론트), 보고서 짧게 — 아낀 몫을 디자이너가 쓴다 (12/10: 검토가 57%를 씀)
  const makeMode = wantsMakeAfterReview(request, scope);
  if (makeMode) maxPick = Math.min(maxPick, 2);

  // 코드 지도 (스위치: prefs.codeMap) — 팀장은 전체 지도, 팀원은 자기 키워드에 맞춘 지도
  const useMap = getPrefs().codeMap !== false;
  const globalMap = useMap ? codeMap(base, z.dir, { maxDefs: 40, maxChars: 3500 }) : '';
  // ① 팀장 계획 (도구 없음)
  const planMsg = [
    '[검토 계획 — 도구 없이 이 글만 보고 한 번에 답한다]',
    `사용자 요청: ${request}`,
    '',
    `[첨부 — 서버가 풀어 둠: ${z.dir}/${z.mini ? ' (테스트 모드: 파일마다 앞부분만)' : ''}]`,
    outline,
    ...(useMap && globalMap ? ['', '[코드 지도 — 많이 쓰이는 함수 순서, 파일:줄 · 참조 수. 키워드는 여기 있는 실제 이름으로 고른다]', globalMap] : []),
    '',
    `[공용 자료] ${digests.map((d) => d.kind).join(', ') || '없음'}`,
    '',
    '[팀원 — 팀별]',
    ...pipelineRoster(staff),
    '',
    `[할 일] 이 요청에 꼭 필요한 분야만 골라 팀원 ${Math.min(2, maxPick)}~${maxPick}명에게 나눈다. 분야가 겹치지 않게 한다.${userTeams.length ? ` 사용자가 ${userTeams.map((t) => t.name).join('·')}을(를) 지목했다.` : ''}`,
    ...(scope.design
      ? [`- 이 요청은 디자인·UI·편의성 요청이다. 디자인팀과 프론트엔드에서 고르고, ${scope.extra.length ? `사용자가 말한 분야(${scope.extra.join('·')})만 더한다` : '다른 분야(음악·결제·법률·기획)는 넣지 않는다'}. 같은 디자이너 두 명에게 같은 관점을 주지 않는다.`]
      : ['- 이 제품의 핵심 가치(사용자가 돈을 내는 이유, 예: 음악 앱의 음악 품질)를 보는 사람을 반드시 한 명 넣는다. 팀 밖의 개별 전문가여도 된다.']),
    '- 코드를 볼 때는 데이터팀 안에서 각도를 나눈다 (보안·결제 정합성·화면 성능·실사용 흐름). 같은 각도를 두 명에게 주지 않는다.',
    '각 줄 형식 (이 형식만 쓴다):',
    '@팀원id | 관점: 볼 것1; 볼 것2; 볼 것3 | 키워드: 원본에서 찾을 말 4~10개 (함수·변수·화면 문구·영어 식별자, 쉼표로) | 자료: 화면문구,약관,요금 중 필요한 것',
    '마지막 줄: 공통: 모두에게 줄 한두 문장',
  ].join('\n');
  const pj = pipeJob(room, leader, chain, '검토 계획 세우는 중');
  const plan = await ask({ tag: 'review_plan', cwd: base, systemPrompt: buildSystemPrompt(leader, { stageNote: '' }), message: planMsg, model: leaderChatModel(), effort: 'medium', tools: [], signal: undefined, memberId: leader.id, memberName: leader.name });
  pj.done();
  if (chain.stopped) return;
  const lines = String(plan.text || '').split('\n').map((l) => l.trim());
  const common = (lines.find((l) => /^공통\s*[:：]/.test(l)) || '').replace(/^공통\s*[:：]\s*/, '');
  const picks = [];
  for (const l of lines) {
    const m = l.match(/^@([\w-]+)(?:\[[^\]]*\])?\s*\|(.+)$/);
    if (!m) continue;
    const who = staff.find((s) => s.id === m[1]) || staff.find((s) => callName(s) === m[1] || s.name === m[1]);
    if (!who || picks.some((p) => p.m.id === who.id)) continue;
    const field = (k) => ((m[2].match(new RegExp(`${k}\\s*[:：]\\s*([^|]+)`)) || [])[1] || '').trim();
    picks.push({ m: who, view: field('관점'), keywords: field('키워드').split(/[,，、]/).map((x) => x.trim()).filter(Boolean), mats: field('자료') });
    if (picks.length >= maxPick) break;
  }
  if (scope.design) {
    const dropped = picks.filter((p) => !scope.allows(p.m));
    if (dropped.length && dropped.length < picks.length) {
      for (const d of dropped) picks.splice(picks.indexOf(d), 1);
      note(`디자인 요청이라 ${dropped.map((d) => callName(d.m)).join(', ')}은(는) 이번 검토에서 뺐습니다 (필요하면 그 분야를 말씀해 주세요).`);
    }
  }
  if (!picks.length) {
    say(leader, `${String(plan.text || '').trim() || '계획을 세우지 못했습니다.'}`, [], {}, false);
    return;
  }
  const outsiders = picks.map((p) => p.m).filter((m) => !room.memberIds.includes(m.id));
  if (outsiders.length) {
    room.memberIds = [...room.memberIds, ...outsiders.map((m) => m.id)];
    db.setRoomMembers(room.id, room.memberIds);
    broadcast('rooms', db.listRooms());
    note(`${outsiders.map(callName).join(', ')} 님이 검토를 위해 방에 들어왔습니다.`);
  }
  say(leader, [`검토를 이렇게 나눕니다.`, ...picks.map((p) => `@${callName(p.m)} — ${p.view}`), common ? `공통: ${common}` : ''].filter(Boolean).join('\n'));

  // ①-2 v1.4 현재 화면 캡처 (서버, AI 0) — 디자인 요청이면 홈·앱을 PC·모바일로 찍고 대비·넘침·잘린 글자를 잰다
  const willMake = makeMode;
  let nowShots = [];
  let visualText = '';
  if (scope.design && getPrefs().visualCheck !== false) {
    const pages = findPages(base, z.dir);
    if (pages.length) {
      note(`서버가 지금 화면 ${pages.length}개(${pages.map((pg) => pg.rel.slice(z.dir.length + 1)).join(', ')})를 PC·모바일로 찍어 잽니다.`);
      const parts = [];
      for (const pg of pages) {
        const res = await inspectHtml(base, pg.rel, { outDir: `${WORK_DIR}/shots`, tag: `현재_${pg.key}` }).catch((err) => ({ ok: false, shots: [], error: err.message }));
        if (!res.shots?.length) { parts.push(`### ${pg.rel}
캡처 실패${res.error ? `: ${res.error}` : ''}`); continue; }
        nowShots.push(...res.shots.flatMap((sh) => [{ ...sh, page: pg.rel }, ...(sh.slices || []).map((r, i) => ({ ...sh, rel: r, key: `${sh.key} ${i + 2}장`, page: pg.rel }))]));
        { const pal = paletteOf(res); if (pal) (chain.nowPalettes = chain.nowPalettes || []).push({ page: pg.rel, ...pal }); } // v1.5.1 새 스킨이 지금 화면과 얼마나 다른지 잴 기준
        (chain.nowRes = chain.nowRes || []).push({ page: pg.rel, key: pg.key, res }); // v1.6 원본과의 변화량·스킨 입히기에 쓴다
        const iss = visualIssues(res);
        parts.push(`### ${pg.rel}
캡처: ${res.shots.map((sh) => `${sh.key} ${sh.rel}`).join(' / ')}
${iss.length ? iss.map((x) => `- ${x}`).join('\n') : '- 서버가 잰 수치(대비·넘침·잘린 글자·작은 단추)에는 문제가 없다'}`);
      }
      if (parts.length) visualText = `서버가 압축을 푼 파일을 브라우저로 직접 열어 찍었다 (서버 API가 필요한 화면은 로딩 상태로 보일 수 있다).\n${parts.join('\n\n')}`;
    }
  }
  const seesShots = (m) => nowShots.length > 0 && (m.capabilities || []).includes('shot');

  // ② 자료 묶음 (서버, AI 0) → ③ 분야별 전문가 한 번에
  const principles = reviewPrinciples();
  const results = await Promise.all(picks.map(async (p) => {
    const job = pipeJob(room, p.m, chain, '자료 묶음을 받아 검토하는 중');
    try {
    const mats = digests.filter((d) => d.kind === '규칙' || !p.mats || p.mats.includes(d.kind)).map((d) => `## 공용 자료: ${d.kind} (${d.rel})\n${readRel(base, d.rel, d.kind === '약관' ? 16000 : d.kind === '화면문구' ? 10000 : 7000)}`);
    const excerpts = grepExcerpts(base, z.dir, p.keywords, { maxChars: 20000 });
    const configs = wantsConfig(p.m) ? configPack(base, z.dir) : '';
    const memberMap = useMap ? codeMap(base, z.dir, { keywords: p.keywords, maxDefs: 30, maxChars: 3000 }) : '';
    const pack = [`## 파일 목록\n${capText(outline, 2500)}`, visualText && scope.allows(p.m) ? `## 현재 화면 (서버가 PC·모바일로 찍고 잰 값)\n${visualText}` : '', memberMap ? `## 코드 지도 (내 관점의 함수 먼저, 파일:줄 · 참조 수)\n${memberMap}` : '', ...mats, configs ? `## 배포·보안 설정 파일 (서버가 통째로 넣음)\n${configs}` : '', excerpts ? `## 원본 발췌 (키워드로 찾음 — 줄 번호는 원본 그대로)\n${excerpts}` : ''].filter(Boolean).join('\n\n');
    const brief = `사용자 요청: ${request}\n맡은 관점: ${p.view}${common ? `\n공통: ${common}` : ''}`;
    const sys = buildSystemPrompt(p.m, { stageNote: `[검토 원칙]\n${principles}` });
    const model = 'sonnet'; // 한 번에 쓰는 일이라 Sonnet으로 충분하다 (반복이 없어 모델보다 자료 묶음의 질이 중요)
    // v1.4 화면을 보는 팀원(디자이너·프론트)은 첫 판단 때만 서버 캡처를 Read로 연다 — 다른 파일은 열지 않는다
    const look = seesShots(p.m) && scope.allows(p.m);
    const write = (extra, draft) => ask({
      tag: draft ? 'review_fix' : 'review',
      cwd: base, // v1.4.1 캡처 경로(work/shots/…)가 방 폴더 기준이라 방 폴더에서 돌린다 (예전엔 엉뚱한 폴더에서 찾아 못 열었다)
      systemPrompt: sys,
      model,
      tools: look && !extra && !draft ? ['Read'] : [],
      ...(look && !extra && !draft ? { maxTurns: 4, readBudget: 20_000 } : {}),
      memberId: p.m.id,
      memberName: p.m.name,
      message: [
        look && !extra && !draft
          ? `[검토 — 아래 자료와 서버가 찍은 현재 화면으로 한 번에 쓴다. 먼저 캡처 그림만 Read로 한 번에(동시에) 연다: ${nowShots.filter((sh) => sh.key.startsWith('PC') || sh.key === '모바일').map((sh) => sh.rel).join(', ')} — 다른 파일은 열지 않는다]`
          : '[검토 — 도구 없이, 아래 자료만으로 한 번에 쓴다]',
        brief,
        '',
        '[자료 묶음]',
        pack,
        ...(extra ? ['', '[추가로 꺼내 온 원본]', extra] : []),
        ...(draft ? ['', '[네가 쓴 초안]', draft] : []),
        '',
        '[쓰는 법]',
        ...(makeMode ? ['- 이 검토 바로 뒤에 디자이너가 시안을 만든다. 보고서는 2500자 이내로: 시안이 꼭 지킬 조건(대비·터치 크기·구조·남길 장점)과 고칠 곳만. 긴 설명·코드 예시·표는 쓰지 않는다.'] : []),
        '- 맨 앞에 "출시 전 꼭 할 일(P0)" 목록. 본문은 항목마다: 근거 위치(자료에 나온 파일:줄·화면·문구만) / 문제 / 개선안 / 우선순위 P0·P1·P2 / 공수 S·M·L.',
        '- 자료에서 확인한 것만 사실로 쓴다. 자료에 없는 것은 "추정" 또는 "확인 못 함"으로 적는다. 줄 번호를 지어내지 않는다.',
        '- P0는 "확인된, 출시를 막는 결함"만. 운영 설정을 확인하라는 항목은 P0에 넣지 말고 "출시 전 점검" 목록에 따로 적는다. 항목마다 [확인됨] 또는 [확인 필요]를 붙인다.',
        '- 구멍·우회·누락을 지적하기 전에 그것을 막는 코드(검사·캐시 삭제·예외 처리)가 자료에 있는지 먼저 찾는다. 막는 코드가 있으면 실제로 남는 구멍만 크기를 줄여 쓴다.',
        '- 한 줄이 매우 긴(빌드·압축된) 파일을 근거로 들 때는 줄 번호와 함께 원본에서 검색할 수 있는 코드 조각을 백틱으로 적는다 (예: app/index.html:181 `function who(`).',
        '- 끝에 "확인 못 한 것" 목록. 항목마다 원본에서 찾아볼 이름(함수·변수·파일)을 백틱으로 적는다.',
        draft
          ? '- 초안과 추가 원본을 합쳐 보고서를 완성해 처음부터 다시 쓴다. [추가 확인]은 쓰지 않는다.'
          : '- 판단에 꼭 필요한데 자료에 없는 원본이 있으면 맨 끝에 "[추가 확인]" 아래 최대 5줄로 적는다 (파일:시작줄-끝줄 또는 찾을 키워드). 서버가 꺼내 와 한 번 더 준다. 없으면 쓰지 않는다.',
      ].join('\n'),
    });
    let r1 = await write();
    let report = String(r1.text || '');
    const more = report.split(/\[추가 확인\]/)[1] || '';
    // "확인 못 함"으로 남긴 이름을 서버가 찾아 본다: 이미 처리하는 코드가 있으면 그 원본을 반대 증거로 준다
    const unknownNames = unseenNames(base, z.dir, counterNames(report), pack);
    // v1.1 두 번째 호출은 필요할 때만: 더 볼 원본을 2곳 이상 청했거나, "확인 못 함" 이름 중 원본에 실제로 있는 것이 2개 이상일 때
    const askN = more.split('\n').filter((x) => x.replace(/^[-*\s]+/, '').trim()).length;
    if (!makeMode && (askN >= 2 || unknownNames.length >= 2) && !chain.stopped) {
      const asks = more.split('\n').map((x) => x.replace(/^[-*\s]+/, '').trim()).filter(Boolean).slice(0, 5);
      const ranges = asks.filter((x) => /(\.[A-Za-z]{1,5}|(^|\/)_[\w.-]+)\s*[:#L ]\s*\d/.test(x));
      const kws = asks.filter((x) => !ranges.includes(x)).map((x) => x.replace(/[`"']/g, ''));
      const counter = unknownNames.length ? grepExcerpts(base, z.dir, unknownNames, { maxChars: 6000, perKw: 2, around: 4, skipText: pack }) : '';
      const extra = [fetchRanges(base, z.dir, ranges), grepExcerpts(base, z.dir, kws, { maxChars: 8000, perKw: 3 }), counter ? `## "확인 못 함" 항목의 이름을 서버가 찾은 결과 (이미 처리하는 코드가 있는지 보고, 있으면 그 항목을 고치거나 뺀다)\n${counter}` : ''].filter(Boolean).join('\n\n');
      if (extra) {
        const n = asks.length + (counter ? unknownNames.length : 0);
        note(`${callName(p.m)}: 더 볼 원본과 '확인 못 함' 항목의 근거 ${n}곳을 서버가 꺼내 다시 줍니다.`);
        job.act(`추가 원본 ${n}곳을 받아 보고서 완성 중`);
        report = String((await write(extra, report.split(/\[추가 확인\]/)[0])).text || report);
      } else report = report.split(/\[추가 확인\]/)[0];
    }
    // ④ 근거 대조(AI 0) + 품질 검사(가벼운 모델) → 필요하면 한 번 보완 (역시 도구 없이)
    job.act('근거 대조·품질 검사 중');
    let refs = verifyRefs(base, report);
    let qc = makeMode ? { pass: true, issues: [], score: '' } : await qualityCheck({ member: p.m, brief, content: report, numbers: refLine(refs), field: reviewField(p.m) }); // v1.5 시안 모드는 품질 검사 생략 (보고서는 디자이너용 조건 목록)
    let revised = false;
    if (!makeMode && needsRevision(qc, needsRefFix(refs)) && !chain.stopped) {
      job.act('품질 검사 결과로 한 번 보완 중');
      const fb = ['[품질 검사 결과 — 한 번만 고친다]', ...(qc.issues || []).map((x) => `- ${x}`), ...refFeedback(refs), '지적된 것만 고쳐 보고서 전체를 다시 쓴다. 맨 끝에 "보완한 점:" 1~3줄.'].join('\n');
      report = String((await write(fb, report)).text || report);
      revised = true;
      refs = verifyRefs(base, report);
      qc = await qualityCheck({ member: p.m, brief, content: report, numbers: refLine(refs), field: reviewField(p.m) });
    }
    const rel = `${WORK_DIR}/검토_${p.m.id}.md`;
    fs.mkdirSync(path.join(base, WORK_DIR), { recursive: true });
    fs.writeFileSync(path.join(base, rel), `# ${callName(p.m)} 검토 — ${p.view}\n\n${report.trim()}\n`, 'utf8');
    const quality = { field: 'review', score: qc.score || '', pass: qc.pass, revised, refs: { total: refs.total, ok: refs.ok.length, missing: refs.missing.length } };
    // 자기 채점(점검표 점수)은 보여 주지 않는다. 서버가 실제로 확인한 것만 적는다.
    const foot = [refLine(refs) ? `서버 대조: ${refLine(refs)}` : '', statusLine(report), revised ? '품질 검사 지적으로 1회 보완' : ''].filter(Boolean);
    say(p.m, `${capText(report.trim(), 2500)}\n\n전문: ${rel}\n\n> ${foot.join('\n> ')}`, [fileInfo(base, rel)].filter(Boolean), { quality });
    job.done();
    return { p, rel, report };
    } catch (err) {
      job.done('error');
      throw err;
    }
  }));
  if (chain.stopped) return;

  // ⑤ 팀장 정리 (도구 없음) + 서버가 원문을 부록으로
  const fj = pipeJob(room, leader, chain, '팀원 보고서를 모아 최종 정리 중');
  const digest = results.map((r) => `## ${callName(r.p.m)} — ${r.p.view}\n${capText(r.report, 5000)}`).join('\n\n');
  const fin = await ask({
    tag: 'review_final',
    cwd: base,
    systemPrompt: buildSystemPrompt(leader, { stageNote: '' }),
    model: leaderChatModel(),
    effort: 'medium',
    tools: [],
    memberId: leader.id,
    memberName: leader.name,
    message: [
      '[최종 정리 — 도구 없이 한 번에]',
      `사용자 요청: ${request}`,
      '',
      '[팀원 검토 보고서]',
      digest,
      '',
      '[쓰는 법] 팀원 보고서를 옮겨 쓰지 않는다. 다음만, 짧게 쓴다:',
      '1. 한 줄 결론',
      '2. P0 — 출시를 막는 결함. 표: 번호(P0-1…) | 항목 | 근거 위치 | 상태 | 담당 분야 | 공수. 상태는 팀원이 [확인됨]으로 쓴 것만 "확인됨", 나머지는 "확인 필요". 확인 필요는 표 아래쪽에 둔다. 운영 설정 확인·측정 도구처럼 출시를 막지 않는 것은 넣지 않는다.',
      '3. 출시 전 점검 — 코드가 아니라 운영 설정·계정·등록을 확인할 것 (체크 목록)',
      '4. 다음 단계(P1) 5개 이내',
      '5. 팀원끼리 엇갈린 판단과 사용자가 결정해야 할 것',
      '- 같은 항목은 한 번만 쓴다. 3~5에서 다시 나오면 번호(P0-3)로만 가리킨다.',
      ...(willMake ? ['- 이어서 디자이너가 이 검토를 바탕으로 시안을 바로 만든다. 그래서 5번에서 사용자에게 질문하지 않는다: 결정할 것은 팀 기본안을 "가정:"으로 적고, 시안을 본 뒤 바꿀 수 있다고만 쓴다.'] : []),
      '- 점검표 점수나 "통과" 같은 자기 평가는 쓰지 않는다.',
      '팀원 원문은 서버가 문서 끝에 부록으로 붙인다.',
    ].join('\n'),
  });
  const d0 = new Date();
  const stamp = `${String(d0.getFullYear()).slice(2)}${String(d0.getMonth() + 1).padStart(2, '0')}${String(d0.getDate()).padStart(2, '0')}_${String(d0.getHours()).padStart(2, '0')}${String(d0.getMinutes()).padStart(2, '0')}`;
  const outRel = `${OUTPUTS_DIR}/분야별_검토_${stamp}.md`;
  fs.mkdirSync(path.join(base, OUTPUTS_DIR), { recursive: true });
  fs.writeFileSync(path.join(base, outRel), `# 분야별 검토 — ${request.slice(0, 60)}\n\n${String(fin.text || '').trim()}\n\n## 부록\n${results.map((r) => `- ${r.rel}`).join('\n')}\n`, 'utf8');
  appendAppendix(base, outRel);
  fj.done();
  const nowPc = nowShots.filter((sh) => sh.key.startsWith('PC')).map((sh) => fileInfo(base, sh.rel)).filter(Boolean);
  say(leader, `${String(fin.text || '').trim()}\n\n통합 문서: ${outRel} (팀원 원문 부록 포함)${nowPc.length ? `\n지금 화면 캡처: ${nowShots.filter((sh) => sh.key.startsWith('PC')).map((sh) => sh.rel).join(', ')}` : ''}${willMake ? '\n\n이어서 이 검토를 바탕으로 시안을 만듭니다.' : ''}`, [fileInfo(base, outRel), ...nowPc].filter(Boolean), {}, false);

  // ⑥ v1.4 디자인 개선 요청이면 검토 → 시안: 만드는 1명(Opus) + 점검(Haiku) + 서버 화면 점검
  if (willMake && !chain.stopped) {
    const isDesigner = (m) => m && (m.capabilities || []).includes('shot') && /designer/.test(`${m.id} ${m.base || ''}`);
    const maker = [people.designer, ...picks.map((x) => x.m)].find(isDesigner);
    if (maker) {
      const critics = picks.map((x) => x.m).filter((m) => m.id !== maker.id && (isDesigner(m) || /frontend/.test(`${m.id} ${m.base || ''}`))).slice(0, 2);
      const join = [maker, ...critics].filter((m) => !room.memberIds.includes(m.id));
      if (join.length) { room.memberIds = [...room.memberIds, ...join.map((m) => m.id)]; db.setRoomMembers(room.id, room.memberIds); broadcast('rooms', db.listRooms()); }
      chain.kind = 'review_design';
      chain.budgetPp = Math.round((chain.budgetPp || requestBudgetPp()) * 1.5); // v1.4.1 검토 + 시안은 일이 두 개라 예산 1.5배
      note(`검토 결론을 바탕으로 디자인 스튜디오가 시안을 만듭니다 (대표: ${callName(maker)}).`);
      const brief = [
        `사용자 요청: ${request}`,
        '',
        `[팀 검토 결론 — 이걸 바탕으로 만든다. 전문: ${outRel}]`,
        capText(String(fin.text || '').trim(), 5000),
        '',
        `[원본] 사용자가 올린 자료는 ${z.dir}/ 에 풀려 있다. 기존 색·글꼴 변수와 화면 구조는 필요한 부분만 읽는다 (큰 파일은 검색해서 해당 부분만).`,
        ...(nowShots.length ? ['[지금 화면 — 서버 캡처]', ...nowShots.map((sh) => `- ${sh.page} ${sh.key}: ${sh.rel}`), visualText ? capText(visualText, 2000) : ''] : []),
        '',
        '[정할 것이 남아 있으면] 사용자에게 되묻지 않는다. 팀 기본안을 따르고, 시안 맨 위 주석과 답변에 "가정:"으로 적는다.',
      ].filter((x) => x !== '').join('\n');
      // v1.6 스킨 요청 + 원본 페이지가 있으면: 다시 그리지 않고 실제 화면에 스킨을 입혀 본다
      const skinOnReal = wantsSkins(`사용자 요청: ${request}`) && getPrefs().skinStudio !== false && (chain.nowRes || []).length > 0;
      const made = await (skinOnReal
        ? runSkinStudio(room.id, { request, review: String(fin.text || ''), reviewFile: outRel, chain })
        : runDesignMaker(room.id, { designers: [maker, ...critics], brief, chain, kind: 'ui' })).catch((err) => {
        postSystem(room.id, `시안 만들기 중 문제가 생겼습니다. ${friendly(String(err.message || err))}`, { error: true });
        return { ok: false };
      });
      if (made?.ok && chain.reported) return; // 시안 답이 채널에 올라가면서 사용량 보고도 붙었다
    } else note('시안을 만들 디자이너가 방에도 팀에도 없어 검토로 마칩니다.');
  }
  if (chain.reported) return;
  chain.reported = true;
  setTimeout(() => {
    const text = usageReport(chain.id, { fiveStart: chain.fiveStart ?? null, fiveEnd: fiveHourPercent(), budgetPp: null, detail: true });
    if (text) postSystem(room.id, text, { usageReport: true });
    { const u = chainUsage(chain.id); recordRequest({ kind: chain.kind || 'review', pp: u.pp, members: u.byMember?.size || 0, calls: u.calls || 0 }); } // v1.4 검토도 예상 사용량 기록에 남긴다
  }, 1500);
}

// 프로젝트 진행용: 팀원 한 명에게 정해진 지시를 주고 끝날 때까지 기다린다.
// opts: { model, noTools, tools, maxTurns, internal, phase, noTranscript, fresh, noDelegate, noSession, extraFiles }
// 결과: { ok, text, message, status }
export function runTask(roomId, memberId, instruction, opts = {}) {
  const room = db.getRoom(roomId);
  const member = membersById()[memberId];
  if (!room || !member) return Promise.resolve({ ok: false, status: 'error', text: '' });
  const { chain: given, ...jobOpts } = opts;
  const chain = given || newChain(roomId);
  chain.maxRuns = Math.max(chain.maxRuns || settings.maxAgentRunsPerRequest, chain.runs + 1);
  return new Promise((resolve) => {
    const triggerId = db.latestMessageId(roomId);
    const job = schedule(chain, member, { reason: jobOpts.phase || 'task', triggerId, instruction, opts: { noDelegate: true, ...jobOpts } });
    if (!job) return resolve({ ok: false, status: 'cancelled', text: '' });
    job.done = (j) => resolve({ ok: j.status === 'done', status: j.status, text: j.resultText || '', message: j.resultMessage || null, visual: j.visual || null });
  });
}

// ---------- 디자인 잼: 디자이너 여러 명이 함께 시안을 만든다 ----------
// 1) 각자 다른 방향의 시안 1개 (동시에, 서로 다른 무작위 시드) → 2) 서로의 캡처를 보고 짧게 비평 (가볍게)
// → 3) 대표 디자이너가 가장 강한 시안을 뼈대로 좋은 점을 모아 최종_ 시안 1개로 통합. 다른 시안은 대안으로 남는다.
function stampNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}
// 같은 분에 잼이 또 돌면 파일이 겹치지 않게 번호를 붙인다
export function reserveJamStamp(roomId, base) {
  let stamp = stampNow();
  const taken = (st) =>
    jamStamps.has(`${roomId}:${st}`) ||
    fs.existsSync(path.join(base, OUTPUTS_DIR, `최종_디자인_${st}.html`)) ||
    fs.existsSync(path.join(base, WORK_DIR, 'jam', st));
  for (let i = 2; taken(stamp); i += 1) stamp = `${stampNow()}_${i}`;
  jamStamps.add(`${roomId}:${stamp}`);
  return stamp;
}
const jamStamps = new Set(); // 진행 중이거나 끝난 잼의 파일 이름 표시 (같은 분에 두 번 돌 때 겹침 방지)
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\s·]+/g, '').slice(0, 20) || 'designer';

// designers 중 몇 명을 고르고 대표를 정한다. 기본 디자이너가 있으면 대표, 없으면 처음 불린 사람.
export function pickJamDesigners(designers, leadId = null) {
  const size = jamSize();
  if (size < 2) return null;
  const uniq = [...new Map(designers.filter(isDesigner).map((m) => [m.id, m])).values()];
  if (uniq.length < 2) return null;
  const lead = uniq.find((m) => m.id === leadId) || uniq.find((m) => m.id === 'designer') || uniq[0];
  const rest = uniq.filter((m) => m.id !== lead.id).slice(0, size - 1);
  return [lead, ...rest];
}

const UI_JAM_NOTE = [
  '[이번 작업은 제품 UI다 — 매일 쓰는 화면이라 쓰기 편해야 하지만, 밋밋한 관리 화면이 되면 실패다]',
  '- 개성은 한 곳에 몰아 준다: 성격 있는 제목 글꼴, 화면을 대표하는 큰 그림·캐릭터·질감 하나, 또렷한 강조색 하나. 나머지 조작부는 조용하게.',
  '- 모든 것을 같은 모양 상자(테두리·같은 모서리·같은 그림자)로 나누지 않는다. 색면·여백·선·크기 차이로 묶는다 (서버가 상자 비율을 잰다).',
  `- 먼저 ${path.join(LIBRARY_DIR, 'design', '제품UI_원칙.md')} 를 읽는다. 브리프에 제품 목표 문서가 있으면 그것도 읽는다.`,
  '- 다른 디자이너와 "정보 구조·레이아웃 원형"이 달라야 한다. 색만 다른 시안은 실패다.',
  '- 편리함: 목적을 이루는 흐름을 짧게, 지금 상태(누가 무엇을 하는 중인지)가 보이게, 실제 콘텐츠가 주인공.',
  '- 예쁨: 강조색 1개 + 상태색, 중립색 단계, 글자 크기 4~5단계, 8px 간격 체계, 일관된 모서리·그림자, 아바타·빈 상태·작은 움직임 같은 디테일.',
].join('\n');

export function jamThreadNote(roomId, threadId, text) {
  const msg = db.addMessage({ roomId, authorKind: 'system', text, threadId, meta: threadId ? { internal: true, jam: true } : { jam: true } });
  broadcast('message', msg);
  if (threadId) broadcast('thread', db.threadSummary(roomId, threadId));
}

// brief: 무엇을 디자인할지 (사용자 요청·팀장 지시·과제 설명). finalInternal: 통합 결과를 스레드에 둘지 (팀장이 이어서 보고할 때)
export async function runDesignJam(roomId, { designers, brief, chain, finalInternal = false, finalPhase = null, kind = designKind(brief) }) {
  const isUI = kind === 'ui';
  const room = db.getRoom(roomId);
  if (!room || !designers?.length) return { ok: false, text: '', files: [] };
  const base = ensureRoomDir(room);
  const stamp = reserveJamStamp(roomId, base);
  const before = { calls: chain.calls || 0, tokens: chain.tokens || 0 };
  const [lead] = designers;
  const exists = (rel) => fs.existsSync(path.join(base, rel));
  jamThreadNote(
    roomId,
    chain.threadId,
    `디자인 잼 시작: ${designers.map(callName).join(', ')} — 각자 다른 방향의 시안 1개 → 서로 비평 → 최종 통합은 ${callName(lead)} 담당입니다.`,
  );
  const common = { internal: true, noTranscript: true, fresh: true, noSession: true, chain };

  // 1) 각자 시안
  const plans = designers.map((m) => ({
    m,
    html: `${OUTPUTS_DIR}/대안_${safeName(m.name)}_${stamp}.html`,
    shot: `${WORK_DIR}/jam/${stamp}_${m.id}_PC.png`,
  }));
  const directionText = (x) =>
    [
      '[디자인 잼 1단계 — 너의 시안 1개]',
      `함께하는 디자이너: ${designers.map((m) => `${callName(m)}${m.id === x.m.id ? ' — 나' : ''} — ${m.perspective || m.role}`).join(' / ')}`,
      '모두 같은 브리프로 동시에 작업한다. 너는 네 관점과 무작위 디자인 시드를 따라, 다른 사람과 확실히 다른 방향(레이아웃 원형·색·글꼴 분위기)으로 간다.',
      '',
      '[브리프]',
      brief,
      '',
      ...(isUI ? [UI_JAM_NOTE, ''] : []),
      '[할 일 — 이번에는 시안 1개만. 주 시안+대안 3개를 만들지 않는다]',
      `1. 필요하면 브리프에 나온 기존 화면·첨부만 빠르게 본다 (캡처는 최대 1장).`,
      isUI
        ? `2. 시안 HTML 1개를 ${x.html} 에 만든다. 실제처럼 동작하는 핵심 화면 2~3개(예: 메인 + 상세/목록 + 빈 상태)를 실제 데이터로 채운다. 맨 위 주석에 방향 이름·정보 구조(무엇을 어디에 왜)·강조색·글꼴을 적는다.`
        : `2. 시안 HTML 1개를 ${x.html} 에 만든다. 웹이면 첫 화면 + 핵심 섹션 2~3개, PPT·카드뉴스면 대표 장면 3~4장. 맨 위 주석에 방향 이름·팔레트(HEX)·글꼴·참고한 트렌드를 적는다.`,
      '3. 캡처는 하지 않는다 — 저장하면 서버가 PC·모바일로 찍고 수치를 재서 돌려준다. 그걸 보고 한 번 고친다.',
      '4. 답변 5줄 이내: 방향 이름, 핵심 의도, 다른 시안과 다른 점, 스스로 아쉬운 점 1개.',
    ].join('\n');
  const made = await Promise.all(
    plans.map((x) =>
      runTask(roomId, x.m.id, directionText(x), { ...common, phase: 'jam', jam: 'direction', effort: 'medium', maxTurns: 25, expectFiles: [x.html] }),
    ),
  );
  if (chain.stopped) return { ok: false, text: '', files: [] };
  const ok = plans.map((x, i) => ({ ...x, reply: made[i].text || '' })).filter((x) => exists(x.html));
  if (!ok.length) return { ok: false, text: '디자인 잼에서 시안이 만들어지지 않았습니다.', files: [] };
  const look = (x, i) => { const v = made[plans.findIndex((q) => q.m.id === x.m.id)]?.visual; const pc = v?.shots?.find((r) => /_PC\.png$/.test(r)); return pc || (exists(x.shot) ? x.shot : x.html); };

  // 2) 서로 비평 (가볍게: Sonnet, 낮은 노력, 읽기 도구만)
  let critiques = [];
  if (ok.length >= 2) {
    const crit = await Promise.all(
      ok.map((me) => {
        const others = ok.filter((o) => o.m.id !== me.m.id);
        const text = [
          '[디자인 잼 2단계 — 서로의 시안 비평]',
          '브리프:',
          brief.length > 1500 ? `${brief.slice(0, 1500)}…` : brief,
          '',
          '아래 시안들의 캡처(PNG, 없으면 HTML)를 Read로 직접 열어 보고 비평한다. 네 시안은 평가하지 않는다.',
          ...others.map((o) => `- ${callName(o.m)}: ${look(o)} (설명: ${o.reply.replace(/\s+/g, ' ').slice(0, 300)})`),
          '',
          isUI
            ? '시안마다 두 관점으로 본다. [편리한가] 목적을 이루는 흐름이 짧은가, 정보가 찾기 쉬운가, 상태가 보이는가 (1~5) / [예쁜가] 정돈·위계·리듬·디테일이 "쓰고 싶다"는 느낌을 주는가 (1~5). 그리고 브리프 적합(1~5), 가져갈 점 1개, 고칠 점 1개. 기존 화면과 색만 다르면 "색만 바뀜"이라고 분명히 적는다.'
            : '시안마다: 점수 5개(첫인상·위계 / 가독성·대비 / 브리프 적합 / 개성(AI 티가 안 나는가) / 완성도, 각 1~5), 가져갈 점 1개, 고칠 점 1개.',
          '마지막 줄: "[추천] 이름 — 이유 한 줄" (최종 뼈대로 쓸 시안. 네 시안이 더 낫다고 생각하면 네 이름을 써도 된다).',
          '전체 15줄 이내. 칭찬만 하지 말고 구체적으로.',
        ].join('\n');
        return runTask(roomId, me.m.id, text, { ...common, phase: 'jam', jam: 'critique', model: 'sonnet', effort: 'low', tools: ['Read'], maxTurns: 8 });
      }),
    );
    if (chain.stopped) return { ok: false, text: '', files: [] };
    critiques = ok.map((me, i) => ({ name: me.m.name, text: crit[i].text || '' })).filter((c) => c.text.trim());
  }

  // 3) 대표 디자이너가 통합
  const finalHtml = `${OUTPUTS_DIR}/최종_디자인_${stamp}.html`;
  const finalShot = `${WORK_DIR}/jam/${stamp}_최종_PC.png`;
  const mergeLead = ok.find((x) => x.m.id === lead.id)?.m || lead;
  const mergeText = [
    '[디자인 잼 3단계 — 최종 시안으로 통합]',
    '브리프:',
    brief,
    '',
    '만들어진 시안:',
    ...ok.map((x) => `- ${callName(x.m)}: ${x.html} / 캡처 ${look(x)}\n  설명: ${x.reply.replace(/\s+/g, ' ').slice(0, 400)}`),
    '',
    critiques.length ? '서로의 비평:' : '(비평 없음)',
    ...critiques.map((c) => `--- ${c.name}\n${c.text.slice(0, 1500)}`),
    '',
    '[할 일]',
    `0. ${path.join(LIBRARY_DIR, 'design', '사용자_취향.md')} 를 먼저 읽는다. 사용자가 고른 요소가 시안에 있으면 최종안에서 빼지 않는다. 다른 시안에 있던 화면(프로필·빈 화면 등)을 빼면 뺀 화면과 이유를 답변에 적는다.`,
    '1. 점수와 [추천]을 보고 가장 강한 시안 하나를 뼈대로 고른다 (내 시안이 아니어도 된다). 다수결이 아니라 브리프 적합과 완성도로 판단한다.',
    '2. 다른 시안에서 확실히 좋은 점 1~2개만 옮긴다. 이것저것 섞어 평균값 디자인을 만들지 않는다. 비평에서 나온 고칠 점은 반영한다.',
    ...(isUI ? ['   제품 UI다: [편리한가]와 [예쁜가]를 둘 다 지킨다. 기존 화면 대비 구조·흐름·정보 표현에서 바뀐 점 3개 이상을 답변에 적는다.'] : []),
    `3. ${finalHtml} 1개로 완성한다 (웹이면 전체 페이지, PPT·카드뉴스면 전 장면). 다른 시안 파일은 고치지 말고 대안으로 둔다.`,
    '4. 캡처는 하지 않는다 — 저장하면 서버가 PC·모바일로 찍고 수치를 재서 돌려준다. 그걸 보고 한 번 고친다.',
    '5. 답변 8줄 이내: 무엇을 뼈대로 골랐고 왜, 다른 시안에서 무엇을 가져왔는지, 반영한 비평, 대안 파일 이름.',
  ].join('\n');
  const altFiles = ok.map((x) => fileInfo(base, x.html)).filter(Boolean);
  const merged = await runTask(roomId, mergeLead.id, mergeText, {
    ...common,
    internal: finalInternal,
    phase: finalPhase || (finalInternal ? 'jam' : undefined),
    jam: 'merge',
    effort: 'high',
    maxTurns: 30,
    expectFiles: [finalHtml],
    extraFiles: altFiles,
  });
  const files = [fileInfo(base, finalHtml), ...altFiles].filter(Boolean);
  return {
    ok: merged.ok,
    text: merged.text,
    message: merged.message,
    files,
    finalHtml: exists(finalHtml) ? finalHtml : null,
    usage: { calls: (chain.calls || 0) - before.calls, tokens: (chain.tokens || 0) - before.tokens },
  };
}

// ── v1.1 만드는 1명 + 점검 여럿 (기본 방식) ──
// 디자이너 여럿이 Sonnet으로 각자 만들고 통합하던 방식은 예산이 통합 전에 끝나고, 섞인 평균값 디자인이 나왔다.
// 이제: 대표 디자이너 1명이 Opus로 끝까지 만든다 → 서버가 화면을 찍고 재서 돌려준다(고치기 1회, runJob) →
//       나머지 디자이너는 싼 모델로 캡처를 보고 점검표 비평만 → 대표가 마지막 1회 다듬는다(서버가 다시 잰다).
const MAKER_MODEL = 'opus';
const CRITIC_MODEL = 'haiku';
const FINAL_GUARANTEE_PP = 5; // 마지막 다듬기 몫 (Pro %p)
// ═══════════════════════════════════════════════════════════════════════════
// v1.5 디자인 스튜디오 — "만드는 1명"을 다시 짰다 (12/10 진단: 시드 없음·예산 3%p·보고 고치기 0 → 평균적인 AI 화면)
//   ① 컨셉 카드: 디자이너 2~3명이 무작위 시드로 서로 다른 컨셉을 글+와이어로 싸게(Sonnet, 도구 없음)
//   ② 고르기: 팀장이 브리프에 가장 맞는 카드를 고른다 (사용자에게 묻지 않는다)
//   ③ 만들기: 대표 디자이너(Opus)가 고른 컨셉 + 서버가 넣어 준 재료(취향·AI티 피하기·원칙·재료함)로 충분한 예산을 받아 끝까지 만든다
//   ④ 보고 고치기: 서버가 찍은 캡처를 보고 같은 대화에서 최대 2번 고친다 (한 번마다 몫을 보장)
//   ⑤ 점검 1명(Haiku) → ⑥ 마지막 다듬기 (몫 보장)
// ═══════════════════════════════════════════════════════════════════════════
// v1.6 참고 그림: 대표님이 좋아한 시안 캡처 (PC의 data/design_refs/ — 공개 저장소에 올리지 않는다, 또는 library/design/refs/)
// 방 폴더 work/refs/ 로 복사해 팀원이 Read로 열 수 있게 한다
export function designRefs(base, max = 2) {
  const dirs = [path.join(PATHS.data, 'design_refs'), path.join(LIBRARY_DIR, 'design', 'refs')];
  const out = [];
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d).filter((n) => /\.(png|jpe?g|webp)$/i.test(n)).sort(); } catch { continue; }
    for (const n of names) {
      if (out.length >= max) break;
      const rel = `${WORK_DIR}/refs/${n}`;
      try { fs.mkdirSync(path.join(base, WORK_DIR, 'refs'), { recursive: true }); if (!fs.existsSync(path.join(base, rel))) fs.copyFileSync(path.join(d, n), path.join(base, rel)); out.push(rel); } catch { /* 건너뜀 */ }
    }
  }
  return out;
}
const refsNote = (refs) => (refs.length ? `[참고 그림 — 대표님이 좋아한 시안. 이 수준의 완성도·개성이 기준이다(내용을 베끼지는 않는다). 먼저 Read로 연다]\n${refs.map((r) => `- ${r}`).join('\n')}\n` : '');

// v1.6.2 CanAG(디자인 뼈대·분위기 카드 창고, https://github.com/shingum08/CanAG) — 패키지로 불러 쓰기만 한다(카드 JSON을 복사하지 않는다).
// 뼈대 3장 × 분위기 3장을 짝지어 컨셉 카드 A·B·C에 하나씩 쥐여 준다. 결과물에는 creditLines()로 출처를 꼭 붙인다. AI 사용 0.
let canagMod;
export async function loadCanag() {
  if (canagMod !== undefined) return canagMod;
  try {
    const [sk, mo, cr] = await Promise.all([import('canag/src/skeleton.mjs'), import('canag/src/mood.mjs'), import('canag/src/credits.mjs')]);
    canagMod = { ...sk, ...mo, ...cr };
  } catch (err) { console.warn('[CanAG] 불러오지 못함 — 뼈대·분위기 카드 없이 진행:', err.message); canagMod = null; }
  return canagMod;
}
const canagKind = (brief, isUI) => (isUI ? 'app' : /PPT|슬라이드|발표\s*자료|프레젠테이션/i.test(brief) ? 'slide' : /포스터|카드\s*뉴스|배너|전단|썸네일|초대장/.test(brief) ? 'poster' : 'home');
// n장의 출발점(뼈대+분위기 짝). 실패하면 빈 배열
export async function canagStarters({ brief, isUI, n, seed, skeleton = true }) {
  if (getPrefs().canag === false) return [];
  const C = await loadCanag();
  if (!C) return [];
  try {
    const skeletons = skeleton ? C.pickSkeletons({ kind: canagKind(brief, isUI), n, seed }) : [];
    // 분위기: 요청 글의 낱말(네온·힙합·카페…)에 맞는 카테고리는 한 장만, 나머지는 카테고리를 섞는다
    // (검토 글·팀원 이름에 섞인 낱말로 세 장이 모두 한 카테고리가 되던 것을 막는다 — 사용자 요청 줄만 본다)
    const req = String(brief || '').match(/^사용자 요청:\s*(.+)$/m)?.[1] || String(brief || '').slice(0, 600);
    const hit = C.categoriesForBrief(req).length ? C.pickMoods({ n: 1, seed, brief: req }) : [];
    const mixed = C.pickMoods({ n: n + 3, seed: `${seed}-mix` });
    const moods = [];
    for (const m of [...hit, ...mixed]) { if (moods.length >= n) break; if (!moods.some((o) => o.fonts?.display?.family === m.fonts?.display?.family || (o.category || 'classic') === (m.category || 'classic'))) moods.push(m); }
    for (const m of mixed) if (moods.length < n && !moods.includes(m)) moods.push(m);
    return Array.from({ length: n }, (_, i) => {
      const L = 'ABCDEFG'[i];
      const sk = skeletons[i] || null, mo = moods[i] || null;
      const text = [sk ? C.skeletonToPrompt(sk, L) : '', mo ? C.moodToPrompt(mo, L) : ''].filter(Boolean).join('\n\n');
      return text ? { label: L, skeleton: sk, mood: mo, text, credits: C.creditLines({ skeletons: sk ? [sk] : [], moods: mo ? [mo] : [] }) } : null;
    }).filter(Boolean);
  } catch (err) { console.warn('[CanAG] 카드 고르기 실패:', err.message); return []; }
}
const CANAG_NOTE = '뼈대의 배치·비율에서 출발하고, 분위기 카드의 색·글꼴·효과를 입힌다. 원본 템플릿의 글·그림·로고는 쓰지 않는다. 흔한 글꼴(Poppins·Inter 등) 대신 카드의 글꼴을 쓴다.';
function writeCredits(base, rel, lines, what) {
  if (!lines?.length) return null;
  try {
    fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    fs.writeFileSync(path.join(base, rel), [`# 출처 표기 — ${what}`, '', '이 결과물은 CanAG 디자인 카드(뼈대·분위기)에서 출발했습니다. 아래 표기를 결과물의 바닥글이나 함께 주는 문서에 남겨 주세요 (CC BY는 표기가 의무입니다).', '', ...lines.map((l) => `- ${l}`), ''].join('\n'), 'utf8');
    return rel;
  } catch { return null; }
}
// HTML 시안 맨 끝에 출처 주석을 붙인다 (보이는 바닥글은 디자이너가 넣고, 서버는 빠지지 않게 주석으로 한 번 더)
function stampCreditsInHtml(base, rel, lines) {
  if (!lines?.length) return;
  try {
    const abs = path.join(base, rel);
    let html = fs.readFileSync(abs, 'utf8');
    const block = `\n<!-- 출처 (CanAG)\n${lines.map((l) => `  ${l.replace(/--/g, '—')}`).join('\n')}\n-->\n`;
    if (html.includes('<!-- 출처 (CanAG)')) { fs.writeFileSync(abs, html.replace(/\n?<!-- 출처 \(CanAG\)[\s\S]*?-->\n?/, block), 'utf8'); return; } // v1.6.6 있으면 새 표기로 바꿈
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${block}</body>`) : html + block;
    fs.writeFileSync(abs, html, 'utf8');
  } catch { /* 건너뜀 */ }
}

// v1.6.6 출처의 글꼴 줄을 "실제로 쓴 글꼴"에 맞춘다 — 분위기 카드가 제안한 글꼴을 디자이너가 안 쓰고 바꾸는 일이 있다
// (12/10 15:38 악보대: 카드 Orbitron·Rajdhani → 실제 Fraunces·Noto Sans KR). 서버가 HTML을 읽어 확인 (AI 0)
const GENERIC_FONTS = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|inherit|initial|unset|-apple-system|blinkmacsystemfont|var\(.*)$/i;
export function fontsInHtml(html) {
  const found = new Set();
  for (const m of String(html).matchAll(/family=([^&"'>\s]+)/g)) for (const f of decodeURIComponent(m[1]).split('|')) { const n = f.split(':')[0].replace(/\+/g, ' ').trim(); if (n) found.add(n); }
  for (const m of String(html).matchAll(/font-family\s*:\s*([^;}{]+)/gi)) for (const f of m[1].split(',')) { const n = f.replace(/!important/i, '').replace(/["']/g, '').trim(); if (n && !GENERIC_FONTS.test(n) && n.length < 40) found.add(n); }
  for (const m of String(html).matchAll(/--[\w-]*font[\w-]*\s*:\s*([^;}{]+)/gi)) for (const f of m[1].split(',')) { const n = f.replace(/["']/g, '').trim(); if (n && !GENERIC_FONTS.test(n) && n.length < 40) found.add(n); }
  return [...found];
}
function fitCreditFonts(base, creditRel, htmlRel, lines) {
  if (!creditRel || !lines?.length) return lines;
  try {
    const used = fontsInHtml(fs.readFileSync(path.join(base, htmlRel), 'utf8'));
    const low = used.map((f) => f.toLowerCase());
    const fontName = (l) => (l.match(/^Font:\s*(.+?)\s*\(/) || [])[1];
    const kept = lines.filter((l) => !fontName(l) || low.includes(fontName(l).toLowerCase()));
    const dropped = lines.filter((l) => fontName(l) && !low.includes(fontName(l).toLowerCase())).map(fontName);
    const credited = kept.map(fontName).filter(Boolean).map((f) => f.toLowerCase());
    const extra = used.filter((f) => !credited.includes(f.toLowerCase()));
    const out = [...kept, ...extra.map((f) => `Font: ${f} (카드 밖에서 디자이너가 고른 글꼴 — 라이선스 확인 필요, Google Fonts면 대개 OFL-1.1)`)];
    const abs = path.join(base, creditRel);
    const body = fs.readFileSync(abs, 'utf8').split('\n- ')[0];
    fs.writeFileSync(abs, [body.trimEnd(), '', ...out.map((l) => `- ${l}`), '', ...(dropped.length ? [`(분위기 카드가 제안했지만 최종 시안에 쓰지 않은 글꼴: ${dropped.join(', ')} — 표기에서 뺌)`, ''] : [])].join('\n'), 'utf8');
    return out;
  } catch { return lines; }
}

const STUDIO = { cards: 3, buildShare: 0.35, buildMin: 10, buildMax: 22, fixPp: 4, fixRounds: 2, shotLimit: 2, skins: 4 }; // 만들기 몫 상한 22%p: 1:1 추정(약 30%p 전체)의 1.3배 안에 들도록
function designMaterials(kind, { full = true } = {}) { // full=false: 컨셉 카드용 (짧게)
  const rd = (f, n) => { try { return capText(fs.readFileSync(path.join(LIBRARY_DIR, 'design', f), 'utf8').trim(), n); } catch { return ''; } };
  const heads = (f, n) => { try { return capText(fs.readFileSync(path.join(LIBRARY_DIR, 'design', f), 'utf8').split('\n').filter((l) => /^#{1,3} /.test(l)).join('\n'), n); } catch { return ''; } };
  return [
    ['[대표님 취향 — 고른 요소는 빼지 않는다]', rd('사용자_취향.md', 2500)],
    ['[AI티 피하기 — 이런 기본값을 쓰지 않는다]', rd('AI티_피하기.md', 3500)],
    kind === 'ui' ? ['[제품 UI 원칙]', rd('제품UI_원칙.md', 3000)] : ['[표현 레시피 목차 — 필요한 절만 Read로 연다]', heads('표현_레시피.md', 1500)],
    ['[재료함 — CSS 밖의 재료(그림·사진·아이콘·움직임)]', rd('재료함.md', 2500)],
    ['[Frontend Design 원칙 — Anthropic frontend-design 스킬 원문(Apache-2.0, library/design/frontend-design). 이 원칙대로 계획 → 브리프와 대조 → 만들기 → 스스로 비평]', full ? rd('frontend-design/SKILL.md', 9500).replace(/^---[\s\S]*?---\s*/, '') : ''],
  ].filter(([, t]) => t).map(([h, t]) => `${h}\n${t}`).join('\n\n');
}
function cardBrief(brief) { return brief.length > 4000 ? `${brief.slice(0, 4000)}…` : brief; }
// v1.5.1 스킨 요청: 사용자 말에 '스킨·테마'가 있으면 카드 3장을 하나만 고르지 않고 스킨 3벌로 모두 만든다
// (검토 결론 글에는 data-theme 같은 코드 이름이 섞이므로 사용자 요청 줄만 본다)
export function wantsSkins(brief) {
  const req = String(brief || '').match(/^사용자 요청:\s*(.+)$/m)?.[1] || String(brief || '').slice(0, 800);
  return /스킨|테마(?!_)|\bskins?\b/i.test(req.replace(/data-theme|theme-color/gi, ''));
}
// 카드 글에서 '바탕 #…'과 '포인트 #…'을 읽는다
export function cardPalette(text) {
  const t = String(text || '');
  const pick = (re) => (t.match(re)?.[1] || '').toLowerCase();
  const bg = pick(/바탕\s*[:：]?\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/i);
  const accent = pick(/포인트\s*[:：]?\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/i);
  return bg ? { bg, accent: accent || null } : null;
}
export function cardName(text, i) {
  return (String(text || '').match(/(?:스킨|방향)\s*이름\s*[:：]\s*\**\s*([^\n*]{1,40})/)?.[1] || `스킨 ${i + 1}`).trim();
}
// 가장 가까운 팔레트와의 거리 (지금 화면·앞선 카드 중)
function nearest(pal, others) {
  let best = null;
  for (const o of others) { const d = paletteDiff(pal, o); if (d && (!best || d.max < best.d.max)) best = { o, d }; }
  return best;
}
export function parsePick(text, n) {
  const m = String(text || '').match(/선택\s*[:：]?\s*(?:카드\s*)?([1-9])/) || String(text || '').match(/카드\s*([1-9])/);
  const k = m ? Number(m[1]) : 1;
  return Math.min(Math.max(1, k), Math.max(1, n));
}
export async function runDesignMaker(roomId, { designers, brief, chain, finalInternal = false, finalPhase = null, kind = designKind(brief) }) {
  const isUI = kind === 'ui';
  const room = db.getRoom(roomId);
  if (!room || !designers?.length) return { ok: false, text: '', files: [] };
  const base = ensureRoomDir(room);
  const stamp = reserveJamStamp(roomId, base);
  const before = { calls: chain.calls || 0, tokens: chain.tokens || 0 };
  const [maker, ...others] = designers;
  const people = membersById();
  const leader = people[LEADER_ID];
  const exists = (rel) => fs.existsSync(path.join(base, rel));
  const finalHtml = `${OUTPUTS_DIR}/최종_디자인_${stamp}.html`;
  const common = { internal: true, noTranscript: true, fresh: true, noSession: true, chain };
  const total = () => chain.budgetPp || requestBudgetPp();
  const left = () => total() - chainUsage(chain.id).pp;
  const materials = designMaterials(kind);
  const cardMaterials = `[피해야 할 AI 디자인 기본값 — frontend-design 스킬 요약]\n${(() => { try { const t = fs.readFileSync(path.join(LIBRARY_DIR, 'design', 'frontend-design', 'SKILL.md'), 'utf8'); const a = t.indexOf('For calibration'); const b = t.indexOf('All traits are legitimate'); return a > 0 && b > a ? t.slice(a, b).trim() : ''; } catch { return ''; } })()}\n\n${designMaterials(kind, { full: false })}`;

  // ① 컨셉 카드 (싸게, 서로 다르게)
  // 카드는 디자이너들이 만든다 (프론트엔드 등은 점검만). 방에 없는 디자이너도 불러온다.
  const isDesigner = (m) => m && (m.capabilities || []).includes('shot') && /designer/.test(`${m.id} ${m.base || ''}`) && !m.hidden;
  const cardMakers = [...new Map([maker, ...others.filter(isDesigner), ...Object.values(people).filter(isDesigner)].map((m) => [m.id, m])).values()].slice(0, STUDIO.cards);
  while (cardMakers.length < 2) cardMakers.push(maker); // 디자이너가 1명뿐이면 같은 사람이 다른 시드로 2장
  const joinIds = cardMakers.map((m) => m.id).filter((id) => !room.memberIds.includes(id));
  if (joinIds.length) { room.memberIds = [...room.memberIds, ...new Set(joinIds)]; db.setRoomMembers(room.id, room.memberIds); broadcast('rooms', db.listRooms()); }
  jamThreadNote(roomId, chain.threadId, wantsSkins(brief) && getPrefs().skinStudio !== false
    ? `디자인 스튜디오(스킨 시안): ① ${cardMakers.map(callName).join(', ')}이(가) 서로 다른 스킨 한 벌씩 제안 → 서버가 색 차이를 재서 너무 비슷하면 다시 → ② ${callName(maker)}이(가) 화면 하나에 스킨 ${cardMakers.length}벌을 모두 만들고 → ③ 서버가 스킨마다 PC·모바일을 찍어 재고 → ④ 고치기 → ⑤ 점검 → ⑥ 마지막 다듬기. 고르는 건 대표님이 합니다.`
    : `디자인 스튜디오: ① ${cardMakers.map(callName).join(', ')}이(가) 서로 다른 시드로 컨셉 카드를 만들고 → ② 팀장이 고르고 → ③ ${callName(maker)}이(가) 끝까지 만든 뒤 → ④ 서버 캡처를 보고 최대 ${STUDIO.fixRounds}번 고치고 → ⑤ 점검 → ⑥ 마지막 다듬기.`);
  const cardText = (seed, starter = null) => [
    '[컨셉 카드 — 도구 없이, 글과 와이어로만. 시안은 아직 만들지 않는다]',
    '[브리프]', cardBrief(brief), '',
    seed, '',
    starter ? `[출발점 — CanAG 디자인 카드 ${starter.label}: 실제 템플릿에서 잰 뼈대 + 분위기. ${CANAG_NOTE}]\n${starter.text}\n` : '',
    cardMaterials ? `[참고 재료]\n${capText(cardMaterials, 6500)}\n` : '',
    '[쓸 것 — 이 형식 그대로, 25줄 이내]',
    '방향 이름:',
    '한 줄 컨셉: (이 제품·이 사용자에게 왜 이 방향인가)',
    '은유·주인공: (화면에서 가장 먼저 보일 것 하나)',
    '팔레트: 바탕 #… / 면 #… / 글자 #… / 포인트 #… / 보조 #… (글자와 바탕 대비 4.5:1 이상)',
    '글꼴: 제목 … / 본문 … (Google Fonts)',
    '레이아웃: 한 문장 + ASCII 와이어 12줄 이내',
    '기억에 남을 한 가지: (서명 디테일)',
    '피하는 기본값: (AI티 피하기 목록 중 이 컨셉이 피하는 것 2개)',
  ].filter((x) => x !== '').join('\n');
  const skinMode = wantsSkins(brief) && getPrefs().skinStudio !== false;
  const nowPals = (chain.nowPalettes || []).map((p) => ({ bg: p.bg, accent: p.accent, name: `지금 화면(${path.basename(p.page)})` }));
  const skinCardText = (seed, extra = '') => [
    '[스킨 카드 — 도구 없이, 글로만. 같은 화면 구조 위에 얹을 "스킨 한 벌"을 제안한다]',
    '[브리프]', cardBrief(brief), '',
    seed, '',
    cardMaterials ? `[참고 재료]\n${capText(cardMaterials, 6000)}\n` : '',
    nowPals.length ? `[지금 화면의 색 — 이것과 분명히 다른 계열로 (서버가 색 차이를 잰다)]\n${nowPals.map((p) => `- ${p.name}: 바탕 ${p.bg} / 포인트 ${p.accent || '?'}`).join('\n')}\n` : '',
    extra,
    '[쓸 것 — 이 형식 그대로, 22줄 이내]',
    '스킨 이름: (한국어 2~4글자 + 영어 이름)',
    '한 줄 컨셉: (어떤 연주 장면·공간·물건에서 왔나 — 이 사용자가 고를 이유)',
    '팔레트: 바탕 #… / 면 #… / 글자 #… / 포인트 #… / 보조 #… / 재생 버튼 바탕 #… + 글자 #… (글자·바탕 대비 4.5:1 이상)',
    '글꼴: 제목 … / 본문 … (Google Fonts, 한글 지원)',
    '모양: 모서리 … px / 그림자·선 … / 질감(종이·금속·천·네온 등) …',
    '서명 디테일 1곳: (이 스킨에서만 달라지는 것 — 예: 재생 버튼 모양, 재생 중 마디 표시, 악보 종이)',
    '피하는 기본값: (AI티 피하기 목록 중 2개)',
  ].filter((x) => x !== '').join('\n');
  // v1.6.2 CanAG 뼈대×분위기 짝을 카드 A·B·C에 하나씩 (스킨 카드에는 분위기만 — 배치는 그대로라서)
  const starters = await canagStarters({ brief, isUI, n: cardMakers.length, seed: chain.id, skeleton: !skinMode });
  if (starters.length) jamThreadNote(roomId, chain.threadId, `CanAG 디자인 카드 ${starters.length}쌍을 카드마다 출발점으로 줍니다: ${starters.map((st) => `${st.label} = ${st.skeleton ? `뼈대 ${st.skeleton.source.site} "${st.skeleton.source.name}"` : ''}${st.skeleton && st.mood ? ' × ' : ''}${st.mood ? `분위기 "${st.mood.name}"` : ''}`).join(' / ')}`);
  const cardJob = (d, extra, st) => runTask(roomId, d.id, skinMode ? skinCardText(conceptSeedNote(isUI ? 'ui' : 'promo'), `${st ? `[출발점 — CanAG 분위기 카드 ${st.label}. 색·글꼴·효과를 여기서 출발한다]\n${st.text}\n` : ''}${extra}`) : cardText(conceptSeedNote(isUI ? 'ui' : 'promo'), st || null), { ...common, phase: 'jam', jam: 'card', model: 'sonnet', effort: 'medium', noTools: true, maxTurns: 2, noVisual: true });
  const cards = await Promise.all(cardMakers.map((d, i) => cardJob(d, '', starters[i] || null)));
  if (chain.stopped) return { ok: false, text: '', files: [] };
  let good = cards.map((c, i) => ({ who: cardMakers[i], text: String(c.text || '').trim(), starter: starters[i] || null })).filter((c) => c.text.length > 80);
  // v1.5.1 스킨 다양성 (서버, AI 0): 지금 화면이나 앞선 카드와 바탕·포인트가 거의 같으면 그 카드만 한 번 다시 받는다
  if (skinMode && good.length > 1) {
    const check = () => {
      const taken = [...nowPals];
      return good.map((c, i) => {
        const pal = cardPalette(c.text);
        const near = pal ? nearest(pal, taken) : null;
        if (pal) taken.push({ ...pal, name: cardName(c.text, i) });
        return { i, pal, near, close: !pal || (near && near.d.max < SKIN_MIN_DIFF) };
      });
    };
    const first = check();
    const redo = first.filter((x) => x.close);
    if (redo.length) {
      jamThreadNote(roomId, chain.threadId, `스킨 색 점검(서버): ${redo.map((x) => `${cardName(good[x.i].text, x.i)} — ${x.pal ? `${x.near.o.name}와 색 차이 ${x.near.d.max} (기준 ${SKIN_MIN_DIFF} 이상)` : '팔레트 HEX를 읽지 못함'}`).join(' / ')} → 그 카드만 다시 받습니다.`);
      const used = first.filter((x) => !x.close && x.pal).map((x) => `${cardName(good[x.i].text, x.i)}: 바탕 ${x.pal.bg} / 포인트 ${x.pal.accent || '?'}`);
      const again = await Promise.all(redo.map((x) => cardJob(good[x.i].who, `[다시 — 서버가 잰 결과 앞의 안과 너무 비슷하다. 이미 쓰인 색과 다른 계열(밝기·색상 모두)로]\n${[...nowPals.map((p) => `${p.name}: 바탕 ${p.bg} / 포인트 ${p.accent || '?'}`), ...used].map((l) => `- ${l}`).join('\n')}\n`, good[x.i].starter)));
      redo.forEach((x, k) => { const t = String(again[k]?.text || '').trim(); if (t.length > 80) good[x.i] = { ...good[x.i], text: t }; });
      if (chain.stopped) return { ok: false, text: '', files: [] };
    }
    const fin2 = check();
    jamThreadNote(roomId, chain.threadId, `스킨 카드 ${good.length}벌 색 차이(서버, OKLab×100 — ${SKIN_MIN_DIFF} 이상이면 분명히 다른 색): ${fin2.map((x) => `${cardName(good[x.i].text, x.i)} ${x.pal ? `바탕 ${x.pal.bg}·포인트 ${x.pal.accent || '?'}${x.near ? ` (가장 가까운 ${x.near.o.name}와 ${x.near.d.max})` : ''}` : '(HEX 없음)'}`).join(' / ')}`);
  }
  const skins = skinMode ? good.slice(0, STUDIO.cards).map((c, i) => ({ id: `skin${i + 1}`, name: cardName(c.text, i), who: c.who, text: c.text, pal: cardPalette(c.text) })) : [];
  let chosen = skinMode ? null : good[0] || null;
  let pickWhy = '';
  let pickedByEye = false;
  const refs = designRefs(base);
  // v1.6 ②' 제품 UI는 카드마다 첫 화면 한 장을 실제로 그려(Sonnet) 서버가 찍고, 팀장(Opus)이 그림을 보고 고른다 — 예쁜지는 글로 고를 수 없다
  if (!skinMode && isUI && getPrefs().visualDrafts !== false && good.length > 1 && left() > STUDIO.buildMin + 8) {
    jamThreadNote(roomId, chain.threadId, `카드 ${good.length}장마다 첫 화면 한 장을 실제로 그려 서버가 찍고, 팀장이 그림을 보고 고릅니다.`);
    const files = good.map((c, i) => `${WORK_DIR}/drafts/시안_${stamp}_${i + 1}.html`);
    const draftText = (c, rel) => [
      '[첫 화면 시안 — 한 장만. 눈으로 비교하려고 그린다]',
      '[브리프]', cardBrief(brief), '',
      `[네 컨셉 카드 — 이대로 그린다]\n${c.text}`, '',
      refsNote(refs),
      '[할 일]',
      `1. ${rel} 하나에 이 컨셉의 첫 화면 한 장(PC 1440 기준, 모바일에서 깨지지 않게)을 그린다. 설정창·빈 화면·오류 화면은 그리지 않는다.`,
      '2. 실제 문구·실제 내용으로. 큰 제목·그림·질감 중 하나에 힘을 몰아 준다. 같은 모양 상자로 화면을 채우지 않는다.',
      '3. 원본 큰 파일은 읽지 않는다. 지금 화면이 궁금하면 브리프의 캡처만 Read로 본다.',
      '4. 답변 2줄: 무엇을 주인공으로 했는지.',
    ].filter((x) => x !== '').join('\n');
    await Promise.all(good.map((c, i) => runTask(roomId, c.who.id, draftText(c, files[i]), { ...common, phase: 'jam', jam: 'draft', model: 'sonnet', effort: 'high', maxTurns: 12, expectFiles: [files[i]], noVisual: true, noCheckpoint: true, shotLimit: 0 })));
    if (chain.stopped) return { ok: false, text: '', files: [] };
    const drafts = [];
    for (let i = 0; i < good.length; i++) {
      if (!exists(files[i])) continue;
      const res = await inspectHtml(base, files[i], { mobile: false }).catch(() => null);
      const pc = res?.shots?.find((x) => x.key === 'PC');
      if (pc) drafts.push({ ...good[i], file: files[i], shot: pc.rel, sty: styleIssues(res) });
    }
    if (drafts.length > 1 && leader) {
      const r = await ask({
        tag: 'pick', cwd: base,
        systemPrompt: buildSystemPrompt(leader, { stageNote: '' }),
        model: leaderChatModel(), effort: 'medium', tools: ['Read'], maxTurns: 4, readBudget: 20_000,
        memberId: leader.id, memberName: leader.name,
        message: [
          '[시안 고르기 — 편집장으로서 그림을 보고 한 장을 고른다. 사용자에게 묻지 않는다]',
          `먼저 아래 캡처${refs.length ? '와 참고 그림' : ''}을 Read로 한 번에 연다:`,
          ...drafts.map((d, i) => `- 시안 ${i + 1} (${callName(d.who)}): ${d.shot}`),
          ...refs.map((r2) => `- 참고(대표님이 좋아한 시안): ${r2}`), '',
          '[브리프]', cardBrief(brief), '',
          ...drafts.map((d, i) => `시안 ${i + 1} 서버 측정: ${d.sty.length ? d.sty.join(' / ') : '흔한 모양 경고 없음'}`), '',
          '기준: 대표님이 "흔한 AI 디자인"이라고 느끼지 않을까 / 이 제품다운 개성 / 매일 써도 편할까 / 참고 그림 수준인가.',
          '답 형식(5줄 이내): 첫 줄 "선택: 시안 N" → 이유 2줄 → 만들 때 꼭 고칠 것 1줄 → 다른 시안에서 가져올 것 1줄(있으면).',
        ].join('\n'),
      }).catch(() => null);
      const k = parsePick(String(r?.text || '').replace(/시안\s*(\d)/g, '카드 $1'), drafts.length);
      chosen = drafts[k - 1];
      pickWhy = String(r?.text || '').trim().split('\n').slice(0, 5).join('\n');
      pickedByEye = true;
    } else if (drafts.length === 1) { chosen = drafts[0]; pickedByEye = true; }
    if (pickedByEye && chosen) jamThreadNote(roomId, chain.threadId, `첫 화면 시안 ${drafts.length}장 중 고른 것 — ${callName(chosen.who)}: ${chosen.shot}${pickWhy ? `\n\n팀장: ${capText(pickWhy, 500)}` : ''}`);
  }
  // ② 팀장이 고른다 (도구 없이 한 번) — 스킨 요청이면 고르지 않고 모두 만든다
  if (!skinMode && !pickedByEye && good.length > 1 && leader) {
    const r = await ask({
      tag: 'pick',
      cwd: base,
      systemPrompt: buildSystemPrompt(leader, { stageNote: '' }),
      model: leaderChatModel(),
      effort: 'low',
      tools: [],
      memberId: leader.id,
      memberName: leader.name,
      message: [
        '[컨셉 고르기 — 편집장으로서 한 장을 고른다. 사용자에게 묻지 않는다]',
        '[브리프]', cardBrief(brief), '',
        ...good.map((c, i) => `--- 카드 ${i + 1} (${callName(c.who)})\n${capText(c.text, 2500)}`), '',
        '기준: 브리프의 목적에 맞는가 / 흔한 AI 디자인과 다른가(개성) / 이 제품의 사용자가 매일 써도 편한가 / 만들 수 있는가.',
        '답 형식(5줄 이내): 첫 줄 "선택: 카드 N" → 이유 2줄 → 다른 카드에서 가져올 좋은 점 1줄(있으면).',
      ].join('\n'),
    }).catch(() => null);
    const k = parsePick(r?.text, good.length);
    chosen = good[k - 1];
    pickWhy = String(r?.text || '').trim().split('\n').slice(0, 5).join('\n');
  }
  if (chosen) jamThreadNote(roomId, chain.threadId, `컨셉 카드 ${good.length}장 중 고른 것 — ${callName(chosen.who)}:\n${capText(chosen.text, 1500)}${pickWhy ? `\n\n팀장: ${capText(pickWhy, 500)}` : ''}`);

  // ③ 만들기 (충분한 예산 + 재료를 처음부터 쥐여 준다)
  const buildPp = Math.min(STUDIO.buildMax, Math.max(STUDIO.buildMin, Math.round(total() * STUDIO.buildShare)));
  if (chosen?.file && exists(chosen.file)) { try { fs.mkdirSync(path.join(base, OUTPUTS_DIR), { recursive: true }); fs.copyFileSync(path.join(base, chosen.file), path.join(base, finalHtml)); } catch { /* 처음부터 */ } }
  const makeText = [
    '[디자인 — 너 혼자 끝까지 만든다]',
    '[브리프]', brief, '',
    ...(isUI ? [UI_JAM_NOTE, ''] : []),
    chosen ? `[고른 컨셉 — 이 방향으로 만든다. 팀장 의견이 있으면 반영]\n${chosen.text}${pickWhy ? `\n팀장: ${pickWhy}` : ''}\n` : '',
    chosen?.file && exists(finalHtml) ? `[출발점 — 팀장이 그림을 보고 고른 첫 화면 시안(${chosen.shot})을 ${finalHtml}로 복사해 두었다. 새로 쓰지 말고 이 파일을 열어 키운다: 같은 분위기·주인공을 지키며 완성도·모바일·디테일을 올린다]\n` : '',
    refsNote(refs),
    ...(skins.length ? [
      `[스킨 시안 — 화면 하나에 스킨 ${skins.length}벌을 모두 만든다. 대표님이 비교해서 고른다]`,
      '- 화면 구조(레이아웃·흐름)는 팀 검토 결론대로 하나로 만든다. 스킨은 그 위에 얹는다.',
      '- 스킨마다 바꾸는 것: 색 변수 전부, 글꼴, 모서리·그림자·질감, 서명 디테일 1곳. 색만 바꾼 스킨은 실패다.',
      '- 새 스킨은 지금 화면(기존 미드나잇 등)과 색 계열이 분명히 달라야 한다. 서버가 스킨마다 찍어 색 차이를 잰다.',
      '- 지켜야 할 규칙(서버가 이 규칙으로 스킨마다 찍는다):',
      `  1) <html data-theme="${skins[0].id}"> 가 기본. 스킨은 html[data-theme="skinN"] { --… } 블록 + 필요하면 html[data-theme="skinN"] .요소 { … }.`,
      "  2) <head> 맨 앞 스크립트: const q=new URLSearchParams(location.search).get('skin'); if(q) document.documentElement.dataset.theme=q;",
      '  3) 화면에 스킨 고르기 단추(스킨 이름 표시)를 둔다.',
      ...skins.map((k) => `\n[스킨 ${k.id} — ${k.name} · 제안: ${callName(k.who)}]\n${k.text}`),
      '',
    ] : []),
    materials ? `[서버가 넣어 준 재료 — 따로 찾아 읽지 않아도 된다]\n${materials}\n` : '',
    chosen?.starter ? `[고른 카드의 출발점 — CanAG 뼈대·분위기 카드 ${chosen.starter.label}. ${CANAG_NOTE}]\n${chosen.starter.text}\n` : '',
    ...(() => { const cl = [...new Set([...(chosen?.starter?.credits || []), ...skins.flatMap((k) => k.starter?.credits || [])])]; return cl.length ? [`[출처 표기 — CanAG 카드에서 출발했으므로 바닥글에 작은 글씨로 꼭 넣는다 (CC BY는 의무)]\n${cl.map((l) => `- ${l}`).join('\n')}\n`] : []; })(),
    '[할 일]',
    '1. 브리프에 나온 기존 화면·원본이 있으면 필요한 부분만 본다(큰 파일은 Grep으로 찾아 그 부분만). 기존 브랜드(로고·주색)는 지킨다.',
    `2. 먼저 ${finalHtml} 맨 위 주석에 설계를 적는다: 방향 이름 · 팔레트(HEX) · 글꼴 · 글자 크기 단계 · 간격 단위 · 레이아웃(무엇을 어디에 왜). 그 설계가 "누가 만들어도 나올 평균값"이면 고른 컨셉 쪽으로 다시 고친다.`,
    skins.length ? `3. ${finalHtml} 하나로 완성한다. 화면 구조는 하나, 스킨 ${skins.length}벌은 위 규칙대로. 실제 내용(실제 곡 이름·실제 문구)으로 채우고, 스킨마다 서명 디테일 하나에 힘을 몰아 준다.` : `3. ${finalHtml} 하나로 완성한다. 방향은 고른 컨셉 하나. 실제 내용(실제 곡 이름·실제 문구)으로 채우고, 서명 디테일 하나에 힘을 몰아 준다. 나머지는 조용하게.`,
    isUI ? '   제품 UI: 핵심 화면 1개를 깊게(설정창·빈 화면·오류 화면 같은 상태 화면은 만들지 않는다 — 기능 결함 목록은 검토 보고서로 개발에 넘어간다). 모바일 390px에서 넘치지 않게, 누르는 곳 44px 이상.' : '   웹이면 첫 화면 + 핵심 섹션, PPT·카드뉴스면 전 장면.',
    '   그림·사진·아이콘이 필요하면 재료함의 재료(Canva 이미지 생성·사진 도구·아이콘 세트)를 실제로 쓴다. 이모지를 아이콘 대신 쓰지 않는다.',
    `4. 만든 시안은 캡처하지 않는다 — 저장하면 서버가 PC·모바일로${skins.length ? ' 스킨마다' : ''} 찍고 대비·넘침·잘린 글자를 재서 돌려준다. 직접 캡처는 기존 화면을 볼 때만 ${STUDIO.shotLimit}번까지(그 이상은 막힌다). 원본 큰 파일은 통째로 읽지 않고 Grep으로 필요한 곳만.`,
    '5. 답변 6줄 이내: 방향 이름, 핵심 의도, 브리프의 성공 기준을 어떻게 채웠는지, 스스로 아쉬운 점 1개.',
  ].filter((x) => x !== '').join('\n');
  // v1.5.1 구간 나누기(체크포인트) 끔: 시안 파일이 기준(5만 토큰)보다 커서 새 대화마다 파일을 다시 읽고 곧바로 또 끊겼다 (12/10: 2·3구간 8.1%p)
  const made = await runTask(roomId, maker.id, makeText, { ...common, phase: 'jam', jam: 'make', model: MAKER_MODEL, effort: 'high', maxTurns: 40, expectFiles: [finalHtml], guaranteePp: buildPp, minPp: buildPp, fixPp: STUDIO.fixPp, visualRounds: STUDIO.fixRounds, noCheckpoint: true, shotLimit: STUDIO.shotLimit });
  if (chain.stopped) return { ok: false, text: '', files: [] };
  if (!exists(finalHtml)) {
    const why = `${callName(maker)}이(가) 디자인 파일(${finalHtml})을 만들지 못했습니다.${made.text ? ` 답: ${String(made.text).slice(0, 300)}` : ''}`;
    if (!finalInternal) postSystem(roomId, `⚠ ${why}`, { error: true });
    return { ok: false, text: why, files: [], failed: true };
  }
  let shots = made.visual?.shots || [];
  let issues = made.visual?.issues || [];
  // v1.5.1 스킨마다 서버가 찍고(?skin=…) 색을 잰다 — AI 0
  const lookSkins = async (tag) => {
    const out = [];
    for (const k of skins) {
      const res = await inspectHtml(base, finalHtml, { tag: `${tag}_${k.id}`, query: `skin=${k.id}` }).catch(() => null);
      out.push({ ...k, res, got: paletteOf(res) });
    }
    const lines = [], probs = [];
    out.forEach((k, i) => {
      if (!k.got) { lines.push(`- ${k.name}(${k.id}): 캡처·측정 실패`); return; }
      const applied = k.got.theme === k.id;
      const near = nearest(k.got, [...nowPals, ...out.slice(0, i).filter((x) => x.got).map((x) => ({ ...x.got, name: x.name }))]);
      lines.push(`- ${k.name}(${k.id}): 바탕 ${k.got.bg} · 포인트 ${k.got.accent || '?'}${k.pal ? ` (카드: ${k.pal.bg} · ${k.pal.accent || '?'})` : ''}${near ? ` · 가장 가까운 ${near.o.name}와 색 차이 ${near.d.max}` : ''}${applied ? '' : ' · ⚠ 스킨이 적용되지 않음'}`);
      if (!applied) probs.push(`${k.name}: ?skin=${k.id} 로 열어도 data-theme가 "${k.got.theme || '없음'}"이다 — <head> 맨 앞 스크립트와 html[data-theme="${k.id}"] 블록을 확인`);
      else if (near && near.d.max < SKIN_MIN_DIFF) probs.push(`${k.name}: ${near.o.name}와 색 차이 ${near.d.max} (기준 ${SKIN_MIN_DIFF} 이상) — 카드의 팔레트대로 바탕·포인트를 바꾼다`);
      for (const x of visualIssues(k.res).slice(0, 3)) probs.push(`${k.name} ${x}`);
    });
    return { out, lines, probs };
  };
  let skinLook = null;
  if (skins.length && getPrefs().visualCheck !== false && !chain.stopped) {
    skinLook = await lookSkins('스킨');
    jamThreadNote(roomId, chain.threadId, `스킨 ${skins.length}벌을 서버가 찍어 쟀습니다:\n${skinLook.lines.join('\n')}`);
    shots = [...shots.filter((r2) => !/_2\.png$|_3\.png$/.test(r2)), ...skinLook.out.flatMap((k) => (k.res?.shots || []).filter((x) => x.key === 'PC').map((x) => x.rel))];
    issues = [...issues, ...skinLook.probs];
  }

  // ⑤ 점검 1명 (싸게) — 남은 예산이 마지막 다듬기 몫보다 적으면 건너뛴다
  const critic = [...others, ...cardMakers].find((m) => m.id !== maker.id && isDesigner(m)) || others[0];
  let critiques = [];
  if (critic && left() >= FINAL_GUARANTEE_PP + 2) {
    const r = await runTask(roomId, critic.id, [
      '[디자인 점검 — 만든 사람이 아니라 보는 사람으로, 짧게]',
      '브리프:', cardBrief(brief), '',
      chosen ? `고른 컨셉(이대로 만들었는지 본다):\n${capText(chosen.text, 1200)}` : '',
      skins.length ? `스킨 ${skins.length}벌(${skins.map((k) => `${k.id} ${k.name}`).join(', ')}) — 스킨끼리 충분히 다른가, 색만 바뀐 건 아닌가도 본다.` : '',
      `${callName(maker)}이(가) 만든 시안의 서버 캡처를 Read로 직접 연다:`,
      ...(shots.length ? shots.map((r2) => `- ${r2}`) : [`- ${finalHtml} (캡처 없음 — HTML을 읽는다)`]),
      issues.length ? `서버가 잰 남은 문제: ${issues.slice(0, 6).join(' / ')}` : '서버가 잰 수치에는 남은 문제가 없다.',
      '',
      isUI ? '점검표: [편리한가] 흐름·찾기 쉬움·상태 표시 (1~5) / [예쁜가] 정돈·위계·리듬·디테일 (1~5) / [컨셉] 고른 컨셉이 살아 있나 (1~5) / [AI티] 흔한 AI 화면 같은가(번호 매긴 제목·같은 카드 반복·이모지 아이콘 등) (1~5, 낮을수록 AI티).'
        : '점검표: 첫인상·위계 / 가독성 / 브리프 적합 / 개성(흔한 AI 디자인 같지 않은가) (각 1~5).',
      '그다음 "꼭 고칠 것" 최대 3개: 화면의 어디를, 어떻게(구체적 값·방향). 취향 차이는 쓰지 않는다. 마지막에 "지킬 것" 1개. 전체 10줄 이내.',
    ].filter(Boolean).join('\n'), { ...common, phase: 'jam', jam: 'critique', model: CRITIC_MODEL, effort: 'low', tools: ['Read'], maxTurns: 6 });
    if (chain.stopped) return { ok: false, text: '', files: [] };
    if (String(r.text || '').trim()) critiques = [{ name: critic.name, text: String(r.text) }];
  } else if (critic) jamThreadNote(roomId, chain.threadId, `남은 사용량(약 ${Math.max(0, left()).toFixed(1)}%p)을 마지막 다듬기에 남기려고 점검을 건너뜁니다.`);

  // ⑥ 마지막 다듬기 (몫 보장, 서버가 다시 재지만 고치기 반복은 하지 않는다)
  const finalText = [
    '[디자인 — 마지막 다듬기 1회]',
    `네 시안: ${finalHtml} (새 대화라서 고치기 전에 고칠 부분을 먼저 Read로 연다)`,
    ...(shots.length ? ['서버 캡처:', ...shots.map((r2) => `- ${r2}`)] : []),
    issues.length ? `서버가 잰 남은 문제: ${issues.slice(0, 8).join(' / ')}` : '서버가 잰 수치에는 남은 문제가 없다.',
    '',
    critiques.length ? '점검 의견:' : '(점검 의견 없음 — 캡처를 보고 스스로 가장 어색한 곳 1~2개를 고친다)',
    ...critiques.map((c) => `--- ${c.name}\n${c.text.slice(0, 1200)}`),
    '',
    ...(skinLook ? ['스킨 점검(서버):', ...skinLook.lines] : []),
    '[할 일] "꼭 고칠 것" 중 맞는 지적과 서버가 잰 남은 문제만 Edit로 고친다. 방향을 바꾸거나 새로 만들지 않는다. 동의하지 않는 지적은 이유를 한 줄로 적는다. 파일 전체를 읽지 않고 고칠 곳만 Grep으로 찾는다.',
    skins.length ? `답변 10줄 이내: 스킨 ${skins.length}벌 각각 한 줄(이름·컨셉·누구에게 맞나), 반영한 지적, 반영하지 않은 지적과 이유, 파일 이름. 고르는 건 대표님이 한다 — 추천은 한 줄로만.` : '답변 8줄 이내: 이 디자인의 방향과 의도, 반영한 지적, 반영하지 않은 지적과 이유, 파일 이름.',
  ].join('\n');
  let releaseReport = () => {};
  // v1.6.3 Penpot 탭이 연결돼 있으면 마지막에 시안을 Penpot에도 옮긴다 (서버가 먼저 확인, AI 0)
  const penSt = getPrefs().penpotHandoff !== false && getPrefs().penpot !== false && penpotUrl() && !freeMode() ? await penpotStatus({ force: true }).catch(() => null) : null;
  const willPenpot = Boolean(penSt?.connected && !penSt.multi);
  if (penSt && !willPenpot) jamThreadNote(roomId, chain.threadId, `Penpot에는 옮기지 않습니다: ${penSt.reason || '연결된 탭 없음'}`);
  if (skins.length || willPenpot) chain.reportWait = new Promise((r) => { releaseReport = r; });
  // v1.6.2 CanAG 출처: 함께 주는 문서 + 시안 HTML 주석 (보이는 바닥글은 디자이너가 넣는다)
  const credits = [...new Set([...(chosen?.starter?.credits || []), ...skins.flatMap((k) => k.starter?.credits || [])])];
  const creditRel = writeCredits(base, `${OUTPUTS_DIR}/출처_${stamp}.md`, credits, `최종_디자인_${stamp}.html`);
  if (credits.length) stampCreditsInHtml(base, finalHtml, credits);
  const fin = await runTask(roomId, maker.id, finalText, {
    ...common,
    internal: finalInternal,
    phase: finalPhase || (finalInternal ? 'jam' : undefined),
    jam: 'merge',
    model: MAKER_MODEL,
    effort: 'medium',
    maxTurns: 14,
    expectFiles: [finalHtml, ...(creditRel ? [creditRel] : [])],
    noVisualFix: true,
    noCheckpoint: true, // v1.5.1 CSS 몇 줄 고치는 데 3구간으로 쪼개져 매번 다시 읽던 문제 (11.1%p)
    shotLimit: 0,
    guaranteePp: FINAL_GUARANTEE_PP,
    minPp: FINAL_GUARANTEE_PP,
  });
  const credits2 = fitCreditFonts(base, creditRel, finalHtml, credits); // v1.6.6 실제로 쓴 글꼴로 맞춤
  if (credits2.length) stampCreditsInHtml(base, finalHtml, credits2); // 다듬기에서 지워졌을 때를 대비해 한 번 더
  if (willPenpot && exists(finalHtml) && !chain.stopped) {
    // v1.6.6 서버가 시안 HTML을 읽어 Penpot 레이어로 바로 옮긴다 (AI 0). 예전 AI 옮기기는 빈 이름·"/" 이름 오류(:name)와 탐색 시간 초과로 실패했다
    const pageName = `Team AG ${stamp}`;
    jamThreadNote(roomId, chain.threadId, `Penpot 탭이 연결돼 있어(${penSt.file ? `파일 "${penSt.file}"` : '열린 파일'}) 서버가 시안 첫 화면을 Penpot 레이어로 옮깁니다 (AI 사용량 0).`);
    const t0 = Date.now();
    const pr = await exportToPenpot(base, finalHtml, { pageName }).catch((e) => ({ ok: false, reason: String(e?.message || e).slice(0, 200) }));
    const sec = Math.round((Date.now() - t0) / 1000);
    postSystem(roomId, pr.ok
      ? `Penpot에 옮겼습니다 — ${penSt.file ? `파일 "${penSt.file}"의 ` : ''}새 페이지 "${pageName}" · 레이어 ${pr.made}개${pr.skipped ? ` (못 옮김 ${pr.skipped})` : ''} · ${pr.size} · ${sec}초 · AI 사용량 0`
      : `Penpot에 옮기지 못했습니다 (${pr.reason || '응답 없음'}). 시안 HTML은 그대로 있습니다.`, { penpot: true });
  }
  const files = [fileInfo(base, finalHtml), ...(creditRel ? [fileInfo(base, creditRel)] : [])].filter(Boolean);
  if (skins.length && getPrefs().visualCheck !== false && !chain.stopped && exists(finalHtml)) {
    const last = await lookSkins('최종').catch(() => null);
    if (last) {
      const pcs = last.out.flatMap((k) => (k.res?.shots || []).filter((x) => x.key === 'PC' || x.key === '모바일').map((x) => fileInfo(base, x.rel))).filter(Boolean);
      const msg = db.addMessage({ roomId, authorKind: 'system', text: `스킨 시안 ${skins.length}벌 — 서버가 스킨마다 PC·모바일로 찍었습니다. 파일 하나(${finalHtml})에서 스킨 단추로 바꿔 볼 수 있습니다. 마음에 드는 스킨을 말씀해 주세요.\n${last.lines.join('\n')}\n(색 차이: OKLab×100, ${SKIN_MIN_DIFF} 이상이면 분명히 다른 색)`, files: pcs, meta: { skins: true } });
      broadcast('message', msg);
      files.push(...pcs);
    }
  }
  releaseReport();
  return {
    ok: fin.ok,
    text: fin.text,
    message: fin.message,
    files,
    finalHtml: exists(finalHtml) ? finalHtml : null,
    concept: chosen?.text || '',
    usage: { calls: (chain.calls || 0) - before.calls, tokens: (chain.tokens || 0) - before.tokens },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// v1.6 스킨 입히기 — 스킨 요청 + 원본 페이지가 있을 때. 다시 그리지 않고(흔한 모양이 나온다), 그대로 두지도 않는다(바뀐 게 없다).
// ① 서버: 원본 홈·앱의 색·글꼴 변수 표를 뽑는다 (AI 0)
// ② 디자이너 4명(Opus, 짧게): 서로 다른 표현 방향으로 스킨 한 벌씩 = 변수 새 값 + 글꼴·질감·서명 디테일 몇 줄 (CSS)
// ③ 서버: 원본 페이지 복사본에 입혀 실제 홈·앱을 PC·모바일로 찍고, 원본과의 변화량·스킨끼리 차이·대비를 잰다 (AI 0)
// ④ 한결(Opus): 캡처를 눈으로 보고 스킨마다 판정·고칠 것 → ⑤ 디자이너가 자기 캡처를 보고 한 번 고친다 → ⑥ 서버가 다시 찍어 대표님께
// 결과: 스킨 CSS 파일(원본 저장소에 바로 넣을 수 있는 data-theme 블록) + 스킨별 캡처 + 안내 문서
// ═══════════════════════════════════════════════════════════════════════════
export async function runSkinStudio(roomId, { request, review = '', reviewFile = '', chain }) {
  const room = db.getRoom(roomId);
  if (!room) return { ok: false, text: '', files: [] };
  const base = ensureRoomDir(room);
  const people = membersById();
  const leader = people[LEADER_ID];
  const stamp = reserveJamStamp(roomId, base);
  const common = { internal: true, noTranscript: true, fresh: true, noSession: true, chain };
  const total = () => chain.budgetPp || requestBudgetPp();
  const left = () => total() - chainUsage(chain.id).pp;
  const originals = (chain.nowRes || []).filter((o) => o.res?.shots?.length);
  if (!originals.length) return { ok: false, text: '원본 화면이 없어 스킨을 입힐 수 없습니다.', files: [] };

  // ① 변수 표
  const pages = originals.map((o) => {
    let tok = { vars: [], all: 0, themes: [], themedVars: [], fonts: [] };
    try { tok = extractTokens(fs.readFileSync(path.join(base, o.page), 'utf8')); } catch { /* 읽기 실패 */ }
    const pc = o.res.shots.find((x) => x.key === 'PC');
    return { ...o, rel: o.page, label: o.key === 'home' ? '홈' : o.key, tok, shot: pc?.rel };
  });
  const table = tokenTable(pages);
  const designersAll = ['designer', 'designer_graphic', 'designer_minimal'].map((id) => people[id]).filter(Boolean);
  if (!designersAll.length) return { ok: false, text: '스킨을 만들 디자이너가 없습니다.', files: [] };
  const n = STUDIO.skins;
  const dirs = pickDirections(n);
  const skins = dirs.map((d, i) => ({ id: `skin${i + 1}`, dir: d, who: designersAll[i % designersAll.length] }));
  // v1.6.2 CanAG 분위기 카드: 방향의 밝기에 맞는 분위기 한 장씩 (실제 작품·스타일에서 뽑은 색·글꼴 짝) — 배치는 원본 그대로라 뼈대 카드는 쓰지 않는다
  const C = getPrefs().canag === false ? null : await loadCanag();
  if (C) {
    for (const k of skins) {
      try {
        const tone = /dark|neon/.test(k.dir.key) ? 'dark' : /light|vintage/.test(k.dir.key) ? 'light' : undefined;
        const taken = skins.map((x) => x.mood).filter(Boolean);
        const cands = C.pickMoods({ n: 6, seed: `${chain.id}-${k.id}`, tone }); // 카테고리를 섞어서 (요청 글의 '네온' 같은 낱말에 모두 끌려가지 않게)
        k.mood = cands.find((m) => !taken.some((t) => t.fonts?.display?.family === m.fonts?.display?.family || (t.category || 'classic') === (m.category || 'classic'))) || cands.find((m) => !taken.includes(m)) || null;
        if (k.mood) { k.moodText = C.moodToPrompt(k.mood, k.id.replace('skin', '')); k.credits = C.creditLines({ moods: [k.mood] }); }
      } catch { /* 분위기 카드 없이 */ }
    }
  }
  const joinIds = [...new Set(skins.map((k) => k.who.id))].filter((id) => !room.memberIds.includes(id));
  if (joinIds.length) { room.memberIds = [...room.memberIds, ...joinIds]; db.setRoomMembers(room.id, room.memberIds); broadcast('rooms', db.listRooms()); }
  const refs = designRefs(base);
  jamThreadNote(roomId, chain.threadId, `스킨 입히기: 다시 그리지 않고 실제 화면(${pages.map((p) => p.label).join('·')})에 스킨 ${n}벌을 입혀 봅니다. ① 서버가 색·글꼴 변수 ${pages.reduce((a, p) => a + p.tok.vars.length, 0)}개를 뽑았고 → ② ${skins.map((k) => `${callName(k.who)}(${k.dir.key})`).join(', ')}이(가) 서로 다른 방향으로 한 벌씩 → ③ 서버가 입혀서 찍고 재고 → ④ 한결이 캡처를 보고 판정 → ⑤ 한 번 고치고 → ⑥ 대표님께.`);
  const taste = (() => { try { return capText(fs.readFileSync(path.join(LIBRARY_DIR, 'design', '사용자_취향.md'), 'utf8'), 1800); } catch { return ''; } })();
  const calib = (() => { try { const t = fs.readFileSync(path.join(LIBRARY_DIR, 'design', 'frontend-design', 'SKILL.md'), 'utf8'); const a = t.indexOf('For calibration'); const b = t.indexOf('All traits are legitimate'); return a > 0 && b > a ? t.slice(a, b).trim() : ''; } catch { return ''; } })();
  const looks = pages.filter((p) => p.shot).map((p) => `- 지금 ${p.label}: ${p.shot}`);
  const rules = (id) => [
    '[규칙 — 서버가 이 규칙대로 원본에 입혀 찍는다]',
    `1. 결과는 \`\`\`css 코드 블록 하나. 모든 규칙은 html[data-theme="${id}"] 로 시작한다 (그 밖의 규칙은 서버가 지운다).`,
    `2. 변수 묶음 html[data-theme="${id}"] { --이름: 값; … } — 위 표에 있는 이름만 쓴다. 페이지마다 이름이 다르면 두 페이지 것을 모두 쓴다. 이미 있는 스킨들이 바꾸는 변수는 빠짐없이.`,
    '3. 색만 바꾸지 않는다: 맨 위에 Google Fonts @import 한 줄(한글 되는 글꼴, 제목용 성격 있는 것), 바탕 질감(그라디언트·data: SVG 노이즈), 서명 디테일 1~2곳(주 버튼 모양·악보나 대표 그림의 테두리·큰 제목 글자)을 덧씌운다.',
    '4. 배치는 바꾸지 않는다 (display·position·width·grid를 건드리지 않는다). 숨겨진 것을 보이게 하지 않는다.',
    '5. 대비: 본문 글자·주 버튼 글자 모두 바탕과 4.5:1 이상. 그림 주소는 data: 또는 Google Fonts만.',
  ].join('\n');
  const skinText = (k) => [
    '[스킨 한 벌 — 지금 화면에 입힐 스킨. 다시 그리지 않는다]',
    `[사용자 요청]\n${request}`, '',
    review ? `[팀 검토 결론 — 대비·버튼 문제는 스킨에서도 지킨다]\n${capText(review, 1500)}\n` : '',
    `[맡은 방향 — 다른 디자이너는 다른 방향이다. 이 방향을 끝까지 밀어붙인다(어중간하면 실패)]\n${k.dir.text}\n`,
    k.moodText ? `[출발점 — CanAG 분위기 카드: 실제 작품·스타일에서 뽑은 색·글꼴 짝. 방향에 맞게 이 색·글꼴·효과에서 출발한다(그대로 베끼지 않아도 된다). 흔한 글꼴 대신 카드의 글꼴을 쓴다]\n${k.moodText}\n` : '',
    `[먼저 Read로 한 번에 연다]\n${[...looks, ...refs.map((r) => `- 참고(대표님이 좋아한 시안의 완성도): ${r}`)].join('\n')}\n`,
    taste ? `[대표님 취향]\n${taste}\n` : '',
    calib ? `[피할 AI 기본값]\n${calib}\n` : '',
    '[지금 페이지의 색·글꼴 변수 — 서버가 뽑은 것]', table, '',
    rules(k.id), '',
    '[답 형식]', '스킨 이름: 한글 이름 (English)', '한 줄 컨셉: (어떤 장면·공간·물건에서 왔나)', '이유: 색·글꼴을 이렇게 고른 이유 2줄', '```css', '…', '```',
  ].filter((x) => x !== '').join('\n');
  const parse = (k, text) => {
    const t = String(text || '');
    const name = (t.match(/스킨\s*이름\s*[:：]\s*\**\s*([^\n*]{1,40})/)?.[1] || k.dir.key).trim();
    const concept = (t.match(/한 줄 컨셉\s*[:：]\s*([^\n]{1,160})/)?.[1] || '').trim();
    const sc = sanitizeSkinCss(cssFromReply(t), k.id);
    return { name, concept, ...sc };
  };
  const firstJobs = await Promise.all(skins.map((k) => runTask(roomId, k.who.id, skinText(k), { ...common, phase: 'jam', jam: 'skin', model: MAKER_MODEL, effort: 'medium', tools: ['Read'], maxTurns: 4, readBudget: 30_000, noVisual: true, noCheckpoint: true })));
  if (chain.stopped) return { ok: false, text: '', files: [] };
  skins.forEach((k, i) => Object.assign(k, parse(k, firstJobs[i]?.text)));

  // ③ 입혀서 찍고 재기
  const look = async (tag) => {
    for (const k of skins) {
      k.shots = []; k.res = {}; k.flags = [];
      if (!k.css || k.vars < 3) { k.flags.push('CSS를 받지 못함'); continue; }
      for (const p of pages) {
        let rel;
        try { rel = injectSkin(base, p.rel, k.id, k.css); } catch (err) { k.flags.push(`${p.label}에 입히지 못함: ${err.message}`); continue; }
        const res = await inspectHtml(base, rel, { tag: `${p.key}_${tag}`, outDir: `${WORK_DIR}/shots` }).catch(() => null);
        if (!res?.shots?.length) { k.flags.push(`${p.label} 캡처 실패`); continue; }
        k.res[p.key] = res;
        k.page = k.page || {}; k.page[p.key] = rel;
        k.shots.push(...res.shots.filter((x) => x.key === 'PC' || x.key === '모바일').map((x) => ({ page: p.label, key: x.key, rel: x.rel })));
        const ch = changeFromOriginal(p.res, res);
        const m = res.shots.find((x) => x.key === 'PC')?.metrics;
        if (m && m.theme !== k.id) k.flags.push(`${p.label}: 스킨이 적용되지 않음(data-theme=${m.theme || '없음'})`);
        if (ch?.same) k.flags.push(`${p.label}: 원본과 거의 같음(색 차이 ${ch.color}, 글꼴 그대로)`);
        k.change = k.change || {}; k.change[p.key] = ch;
        const origLow = p.res.shots.reduce((a, x) => a + (x.metrics?.lowCount || 0), 0);
        const low = res.shots.reduce((a, x) => a + (x.metrics?.lowCount || 0), 0);
        if (low > origLow + 2) k.flags.push(`${p.label}: 글자 대비 부족 ${low}곳(원본 ${origLow}곳) — ${visualIssues(res).filter((x) => x.includes('대비')).slice(0, 3).join(' / ')}`);
      }
    }
    // 스킨끼리 차이 (첫 페이지 PC 기준)
    const key0 = pages[0].key;
    for (let i = 0; i < skins.length; i++) for (let j = 0; j < i; j++) {
      const a = paletteOf(skins[i].res?.[key0]), b = paletteOf(skins[j].res?.[key0]);
      const d = paletteDiff(a, b);
      if (d && d.max < SKIN_MIN_DIFF) skins[i].flags.push(`${skins[j].name}와 색이 거의 같음(차이 ${d.max})`);
    }
  };
  await look('1차');
  const lineOf = (k) => `${k.name} (${k.id}, ${k.dir.key}, ${callName(k.who)})${k.concept ? ` — ${k.concept}` : ''}\n  변화량: ${pages.map((p) => `${p.label} ${k.change?.[p.key] ? `색 ${k.change[p.key].color}${k.change[p.key].fontsChanged ? '·글꼴 바뀜' : ''}` : '?'}`).join(' / ')}${k.flags.length ? `\n  ⚠ ${k.flags.join(' / ')}` : ''}`;
  jamThreadNote(roomId, chain.threadId, `스킨 ${skins.length}벌을 원본에 입혀 찍었습니다 (서버):\n${skins.map(lineOf).join('\n')}`);
  if (chain.stopped) return { ok: false, text: '', files: [] };

  // ④ 한결이 캡처를 보고 판정
  let ad = '';
  const pcShots = (k) => k.shots.filter((x) => x.key === 'PC').map((x) => x.rel).filter((r) => !/_\d\.png$/.test(r));
  if (leader && left() > 6) {
    const r = await ask({
      tag: 'skin_ad', cwd: base,
      systemPrompt: buildSystemPrompt(leader, { stageNote: '' }),
      model: leaderChatModel(), effort: 'medium', tools: ['Read'], maxTurns: 4, readBudget: 20_000,
      memberId: leader.id, memberName: leader.name,
      message: [
        '[스킨 판정 — 아트 디렉터로서 캡처를 눈으로 보고 판정한다. 사용자에게 묻지 않는다]',
        '먼저 아래 그림을 Read로 한 번에 연다:',
        ...pages.filter((p) => p.shot).map((p) => `- 원본 ${p.label}: ${p.shot}`),
        ...refs.map((r2) => `- 참고(대표님이 좋아한 시안): ${r2}`),
        ...skins.flatMap((k) => pcShots(k).map((r2) => `- ${k.id} ${k.name}: ${r2}`)), '',
        `[사용자 요청]\n${request}\n`,
        '[서버 측정]', ...skins.map(lineOf), '',
        calib ? `[흔한 AI 디자인 기본값 — 이렇게 보이면 감점]\n${calib}\n` : '',
        '기준: 원본보다 분명히 새롭고 예쁜가 / 대표님이 "흔하다·칙칙하다"고 느끼지 않을까 / 스킨마다 개성이 다른가 / 글자가 잘 읽히나.',
        '답 형식 (스킨마다):',
        '## skinN — 판정: 좋음|고침|약함',
        '- 좋은 점 1줄',
        '- 고칠 것 최대 3개: 어느 변수·요소를 어떤 값·방향으로 (구체적으로)',
        '마지막 줄: 순위: skinA > skinB > …',
      ].join('\n'),
    }).catch(() => null);
    ad = String(r?.text || '').trim();
  }
  const adFor = (id) => { const m = ad.match(new RegExp(`##\\s*${id}\\b[\\s\\S]*?(?=\\n##\\s*skin\\d|\\n순위|$)`)); return m ? m[0].trim() : ''; };
  const rank = (ad.match(/순위\s*[:：]\s*([^\n]+)/)?.[1] || '').trim();

  // ⑤ 디자이너가 자기 캡처를 보고 한 번 고친다
  if (left() > 4 && !chain.stopped) {
    const fixText = (k) => [
      `[스킨 고치기 — ${k.name} (${k.id}). 서버가 원본에 입혀 찍은 캡처를 Read로 한 번에 연다]`,
      ...k.shots.filter((x) => !/_\d\.png$/.test(x.rel)).map((x) => `- ${x.page} ${x.key}: ${x.rel}`),
      ...pages.filter((p) => p.shot).map((p) => `- 비교용 원본 ${p.label}: ${p.shot}`), '',
      `[맡은 방향]\n${k.dir.text}\n`,
      k.flags.length ? `[서버가 잰 문제]\n${k.flags.map((x) => `- ${x}`).join('\n')}\n` : '[서버가 잰 문제] 없음\n',
      adFor(k.id) ? `[한결(아트 디렉터) 판정]\n${adFor(k.id)}\n` : '',
      `[지금 네 CSS]\n\`\`\`css\n${k.css}\n\`\`\`\n`,
      '[지금 페이지의 변수 표]', capText(table, 6000), '',
      rules(k.id), '',
      '[할 일] 캡처를 보고 판정·문제를 반영해 고친 CSS 전체를 다시 낸다. "약함"이면 방향은 지키되 더 과감하게. 답: 고친 것 2줄 + ```css 전체```.',
    ].filter((x) => x !== '').join('\n');
    const fixes = await Promise.all(skins.map((k) => (k.css ? runTask(roomId, k.who.id, fixText(k), { ...common, phase: 'jam', jam: 'skin_fix', model: MAKER_MODEL, effort: 'medium', tools: ['Read'], maxTurns: 4, readBudget: 30_000, noVisual: true, noCheckpoint: true }) : Promise.resolve(null))));
    skins.forEach((k, i) => {
      const p2 = parse(k, fixes[i]?.text);
      if (p2.css && p2.vars >= 3) { k.css = p2.css; k.vars = p2.vars; k.fixNote = String(fixes[i]?.text || '').split('```')[0].split('\n').map((l) => l.trim()).filter((l) => l && !/^(스킨\s*이름|한 줄 컨셉|이유)\s*[:：]/.test(l)).slice(0, 2).join(' '); }
    });
    if (chain.stopped) return { ok: false, text: '', files: [] };
    await look('최종');
  }

  // ⑥ 결과 파일과 대표님께 보고
  const safe = (t) => String(t).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 30);
  const files = [];
  const guide = [
    `# 스킨 시안 ${skins.length}벌 — ${new Date().toLocaleDateString('ko-KR')}`, '',
    `요청: ${request}`, '',
    '실제 홈·앱 화면에 스킨을 입혀 서버가 찍었습니다. 스킨마다 CSS 파일 하나이고, 모든 규칙이 `html[data-theme="스킨 이름"]`으로 시작해 원본을 건드리지 않습니다.', '',
    '## 원본 저장소에 넣는 법',
    '1. 마음에 드는 스킨의 CSS에서 `skinN`을 원하는 영어 이름으로 바꿉니다(예: `smoky`).',
    '2. 변수 묶음과 덧씌운 규칙을 원본의 스킨 정의가 있는 곳(앱·홈 각각)에 붙입니다. 원본에 스킨 추가 규칙(스킨 목록·주소창 색 등)이 문서로 있으면 그 순서를 따릅니다.',
    '3. 맨 위 Google Fonts @import는 원본의 글꼴 불러오기 줄에 합칩니다.',
    reviewFile ? `\n팀 검토 보고서: ${reviewFile}` : null, '',
    rank ? `한결 순위: ${rank}\n` : null,
    ...skins.flatMap((k) => {
      const css = `${OUTPUTS_DIR}/스킨_${stamp}_${k.id}_${safe(k.name)}.css`;
      if (k.css) { try { fs.mkdirSync(path.join(base, OUTPUTS_DIR), { recursive: true }); fs.writeFileSync(path.join(base, css), `/* ${k.name} — ${k.concept || k.dir.key} (Team AG 스킨 시안, ${callName(k.who)}) */\n${k.credits?.length ? `/* 출처 (CanAG 분위기 카드):\n${k.credits.map((l) => ` * ${l.replace(/\*\//g, '* /')}`).join('\n')}\n */\n` : ''}${k.css}\n`, 'utf8'); const fi = fileInfo(base, css); if (fi) files.push(fi); } catch { /* 건너뜀 */ } }
      return [`## ${k.name} (${k.id})`, k.concept ? `- 컨셉: ${k.concept}` : null, `- 방향: ${k.dir.text}`, k.mood ? `- 출발한 분위기 카드(CanAG): "${k.mood.name}"` : null, k.credits?.length ? `- 출처 표기: ${k.credits.join(' / ')}` : null, `- 만든 사람: ${callName(k.who)}`, `- 서버 측정: ${lineOf(k).split('\n').slice(1).map((l) => l.trim()).join(' ')}`, adFor(k.id) ? `- 한결 판정:\n${adFor(k.id).split('\n').slice(1).map((l) => `  ${l}`).join('\n')}` : null, k.fixNote ? `- 고친 것: ${k.fixNote}` : null, `- CSS: ${css}`, `- 캡처: ${k.shots.filter((x) => !/_\d\.png$/.test(x.rel)).map((x) => `${x.page} ${x.key} ${x.rel}`).join(' / ')}`, ''];
    }),
  ].filter((x) => x != null).join('\n');
  const guideRel = `${OUTPUTS_DIR}/스킨_시안_${stamp}.md`;
  try { fs.writeFileSync(path.join(base, guideRel), guide, 'utf8'); } catch { /* 건너뜀 */ }
  const shotFiles = skins.flatMap((k) => pcShots(k).map((r2) => fileInfo(base, r2))).filter(Boolean);
  const out = [fileInfo(base, guideRel), ...shotFiles, ...files].filter(Boolean);
  const text = [
    `스킨 시안 ${skins.length}벌을 **실제 홈·앱 화면에 입혀** 찍었습니다. 다시 그린 시안이 아니라 지금 화면 그대로에 색·글꼴·질감만 바꾼 것이라, 마음에 드는 스킨은 CSS 파일을 원본에 바로 넣을 수 있습니다.`,
    '',
    ...skins.map((k) => `- **${k.name}** (${k.id}): ${k.concept || k.dir.key}${k.flags.length ? ` — ⚠ ${k.flags.slice(0, 2).join(' / ')}` : ''}`),
    rank ? `\n한결 순위: ${rank}` : '',
    '',
    '마음에 드는 스킨 이름을 말씀해 주시면 그 스킨을 다듬거나, 두 스킨을 섞어 한 벌 더 만들겠습니다. 화면 구조(배치) 개선은 따로 말씀해 주세요 — 첫 화면 시안 3장을 그려 눈으로 고르는 방식으로 진행합니다.',
    `안내 문서: ${guideRel}`,
  ].filter((x) => x !== '').join('\n');
  const msg = db.addMessage({ roomId, authorKind: 'agent', authorId: LEADER_ID, text, files: out, meta: { skins: true } });
  broadcast('message', msg);
  return { ok: true, text, files: out };
}

// 디자인 방식 고르기 (v1.1): 기본은 만드는 1명 + 점검(maker). prefs.designMode='team'이면 예전 방식(함께 만들기 → 실패 시 각자 시안).
export async function runDesignTeam(roomId, opts) {
  if (opts.chain) {
    opts.chain.kind = 'design';
    const est = estimateLine('design');
    if (est) jamThreadNote(roomId, opts.chain.threadId || null, est);
  }
  if (getPrefs().designMode !== 'team') {
    console.log(`[디자인] ${roomId} 만드는 1명 + 점검 방식`);
    return runDesignMaker(roomId, opts);
  }
  // 제품 UI는 '각자 시안 → 편리/예쁨 비평 → 통합'으로 간다 (함께 만들기는 랜딩·홍보물 구역에 맞춰져 있다)
  if (designKind(opts.brief) === 'ui') {
    console.log(`[디자인 잼] ${roomId} 제품 UI → 각자 시안 방식`);
    return runDesignJam(roomId, { ...opts, kind: 'ui' });
  }
  const mode = getPrefs().designJamMode === 'bakeoff' ? 'bakeoff' : 'relay';
  if (mode === 'bakeoff') {
    console.log(`[디자인 잼] ${roomId} 각자 시안 방식`);
    return runDesignJam(roomId, opts);
  }
  try {
    console.log(`[디자인 잼] ${roomId} 함께 만들기 방식`);
    return await runDesignRelay(roomId, opts);
  } catch (err) {
    if (opts.chain?.stopped) return { ok: false, text: '', files: [] };
    console.error(`RELAY 실패 → bake-off로 폴백: ${err?.stack || err}`);
    jamThreadNote(roomId, opts.chain?.threadId || null, '함께 만들기 방식에서 문제가 생겨 기존 방식(각자 시안 → 비평 → 통합)으로 다시 진행합니다.');
    return runDesignJam(roomId, opts);
  }
}

export function newTaskChain(roomId, threadId = null) {
  const chain = newChain(roomId);
  chain.threadId = threadId;
  return chain;
}

// 팀장에게 정해진 지시로 일을 시작시킨다 (프로젝트 시작, 최종 검수).
export function startLeaderTask(roomId, { reason, instruction, maxRuns, threadId = null } = {}) {
  const room = db.getRoom(roomId);
  const leader = membersById()[LEADER_ID];
  if (!room || !leader || !room.memberIds.includes(LEADER_ID)) return null;
  const chain = newChain(roomId);
  chain.threadId = threadId;
  if (maxRuns) chain.maxRuns = maxRuns;
  const triggerId = db.latestMessageId(roomId);
  const job = schedule(chain, leader, { reason, triggerId, instruction });
  return job ? publicJob(job) : null;
}

export function stopRoom(roomId) {
  let n = 0;
  for (const chain of chains.values()) if (chain.roomId === roomId && !chain.stopped) chain.stopped = true;
  for (const job of jobs.values()) {
    if (job.roomId === roomId && ['queued', 'running'].includes(job.status)) {
      job.controller.abort();
      if (job.status === 'queued') {
        job.status = 'cancelled';
        emitJob(job);
      }
      n += 1;
    }
  }
  if (n) postSystem(roomId, `진행 중이던 작업 ${n}건을 중단했습니다.`);
  return n;
}

export function activeJobs() {
  return [...jobs.values()].filter((j) => ['queued', 'running'].includes(j.status)).map(publicJob);
}

export function resetMemberSession(roomId, memberId) {
  db.clearSession(roomId, memberId);
}
