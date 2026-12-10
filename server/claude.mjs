// Claude Agent SDK로 팀원 한 명에게 일을 맡기고 결과를 받는다.
// 로그인: PC에 설치된 Claude Code 로그인(구독)을 그대로 쓴다.
import { askGemini } from './gemini.mjs';
import { freeMode } from './prefs.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { PATHS, ensureFolders } from './paths.mjs';
import { readGuardHooks } from './readGuard.mjs';
import { meterCtx, addUsage } from './usageMeter.mjs';

// 팀원 능력(capabilities) → 실제로 쓸 수 있는 Claude Code 도구
const CAPABILITY_TOOLS = {
  base: ['Read', 'Glob', 'Grep'],
  web: ['WebSearch', 'WebFetch'],
  files: ['Write', 'Edit'],
  code: ['Bash'],
  shot: ['Bash'], // 화면 캡처 스크립트만 (orchestrator가 다른 명령은 막는다)
  canva: ['Bash'], // Canva 도구는 MCP로 붙고, Bash는 Canva 내보내기 파일 내려받기 스크립트만
  figma: [], // Figma 도구는 MCP로 붙는다
  penpot: [], // v1.5 Penpot(오픈소스 디자인 도구) — MCP로 붙는다
  video: ['Bash'], // 영상 도구 스크립트(tools/video.mjs)만 (orchestrator가 다른 명령은 막는다)
};

// ---- 외부 디자인 도구 (MCP) ----
// Canva: PC의 Claude Code에서 한 번 로그인해 두면(9_Canva_연결.bat) 그 인증을 그대로 쓴다.
export const CANVA_MCP = { canva: { type: 'http', url: 'https://mcp.canva.com/mcp' } };
// Figma: 10_Figma_연결.bat으로 한 번 로그인. 캔버스에 직접 그리기는 Figma 유료 플랜(Professional 이상)의 편집 권한이 필요하다.
export const FIGMA_MCP = { figma: { type: 'http', url: 'https://mcp.figma.com/mcp' } };
export const DESIGN_MCP = { ...CANVA_MCP, ...FIGMA_MCP };
// v1.5 Penpot — 피그마를 대신하는 오픈소스 디자인 도구 (MPL 2.0). 공식 원격 MCP: https://<도메인>/mcp/stream (공식 서비스 design.penpot.app)
// 키 방식: Penpot 계정 → Integrations → MCP Server에서 만든 키가 들어간 서버 주소(userToken)를 data/keys.json의 penpot에 둔다 (18_Penpot_연결.bat).
// 직접 설치한 Penpot이면 그 도메인의 주소를 넣는다. 로컬 모드(npx @penpot/mcp, http://localhost:4401/mcp)도 같은 칸에 넣으면 된다.
export function penpotMcp() {
  const url = String(getDataKeys().penpot || '').trim();
  if (!/^https?:\/\//.test(url)) return {};
  return { penpot: { type: 'http', url } };
}

// ---- 데이터 도구 (공공·공식 원천 데이터) — 11_데이터_연결.bat에서 받은 키를 data/keys.json에 둔다 ----
//  law: 법제처 국가법령정보 (법령·판례·해석례) — korean-law-mcp
//  dart: 금융감독원 전자공시 (기업 재무·공시) — opendart-mcp
//  kosis: 국가통계포털 통계 — korean-stat-mcp 공개 호스팅 서버
const KEYS_FILE = path.join(PATHS.data, 'keys.json');
export function getDataKeys() {
  try {
    return JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}
export function saveDataKeys(keys) {
  ensureFolders();
  fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2), 'utf8');
}
const WIN = process.platform === 'win32';
const npxServer = (pkg, env) => ({
  command: WIN ? 'cmd' : 'npx',
  args: WIN ? ['/c', 'npx', '-y', pkg] : ['-y', pkg],
  env: { ...process.env, ...env },
});
export function dataMcp(names = ['law', 'dart', 'kosis']) {
  const k = getDataKeys();
  const out = {};
  // 법제처 서버마다 키 이름이 달라 흔한 이름을 모두 넣는다
  if (names.includes('law') && k.law) out.law = npxServer('korean-law-mcp', { LAW_OC: k.law, LAW_API_OC: k.law, LAW_API_KEY: k.law, OC: k.law });
  if (names.includes('dart') && k.dart) out.dart = npxServer('opendart-mcp', { DART_API_KEY: k.dart });
  if (names.includes('kosis') && k.kosis) out.kosis = { type: 'http', url: `https://korean-stat-mcp.seolcoding.com/mcp?apiKey=${encodeURIComponent(k.kosis)}` };
  return out;
}
const DATA_LABEL = { law: '법령·판례', dart: 'DART', kosis: 'KOSIS' };
const mcpStatus = {}; // 서버 이름 → { status, at, tools }
export function getMcpStatus() {
  return mcpStatus;
}
function noteMcp(init) {
  for (const s of init?.mcp_servers || []) {
    const tools = (init.tools || []).filter((t) => t.startsWith(`mcp__${s.name}__`)).length;
    // pending은 "아직 연결 중"일 수 있어 이전의 확실한 상태를 덮지 않는다
    if (s.status === 'pending' && mcpStatus[s.name] && mcpStatus[s.name].status !== 'pending') continue;
    mcpStatus[s.name] = { status: s.status, at: new Date().toISOString(), tools };
  }
}

export function toolsFor(capabilities = []) {
  const set = new Set(CAPABILITY_TOOLS.base);
  for (const cap of capabilities) for (const t of CAPABILITY_TOOLS[cap] || []) set.add(t);
  return [...set];
}

// ---- 동시 실행 제한 (Pro 모드: 기본 2명) ----
let limit = 2;
let running = 0;
const waiting = [];

export function setConcurrency(n) {
  limit = Math.max(1, Number(n) || 1);
}

async function acquire() {
  if (running < limit) {
    running += 1;
    return;
  }
  await new Promise((resolve) => waiting.push(resolve));
  running += 1;
}

function release() {
  running -= 1;
  const next = waiting.shift();
  if (next) next();
}

export function concurrencyState() {
  return { running, waiting: waiting.length, limit };
}

// ---- 사용량 기록 ----
let lastRateLimit = null;

export function getLastRateLimit() {
  return lastRateLimit;
}

function appendUsage(entry) {
  try {
    ensureFolders();
    fs.appendFileSync(PATHS.usageLog, JSON.stringify(entry) + '\n', 'utf8');
  } catch (err) {
    console.warn(`[사용량] 기록 실패: ${err.message}`);
  }
}

// 설정에서 넣은 Claude API 키 (data/keys.json의 anthropic) — 환경변수가 없을 때만 쓴다
{
  const k = String(getDataKeys().anthropic || '').trim();
  if (k && !process.env.ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = k;
}
export function setAnthropicKey(key) {
  const keys = getDataKeys();
  const k = String(key || '').trim();
  if (k) keys.anthropic = k; else delete keys.anthropic;
  saveDataKeys(keys);
  if (k) process.env.ANTHROPIC_API_KEY = k; else delete process.env.ANTHROPIC_API_KEY;
}
export function usingApiKey() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

// 도구 사용을 사람이 읽기 쉬운 한 줄로
function describeActivity(name, input = {}) {
  const short = (s, n = 90) => {
    const t = String(s ?? '');
    return t.length > n ? `${t.slice(0, n)}…` : t;
  };
  const file = (p) => (p ? path.basename(String(p)) : '');
  if (String(name).startsWith('mcp__canva__')) return `Canva: ${String(name).slice(12).replace(/[-_]/g, ' ')}`;
  if (String(name).startsWith('mcp__figma__')) return `Figma: ${String(name).slice(12).replace(/[-_]/g, ' ')}`;
  if (String(name).startsWith('mcp__penpot__')) return `Penpot: ${String(name).slice(13).replace(/[-_]/g, ' ')}`;
  const dm = String(name).match(/^mcp__(law|dart|kosis)__(.+)$/);
  if (dm) return `${DATA_LABEL[dm[1]]} 조회: ${dm[2].replace(/[-_]/g, ' ')}`;
  switch (name) {
    case 'WebSearch':
      return `웹 검색: ${short(input.query)}`;
    case 'WebFetch':
      return `웹 페이지 읽기: ${short(input.url)}`;
    case 'Read':
      return `파일 읽기: ${file(input.file_path)}`;
    case 'Write':
      return `파일 작성: ${file(input.file_path)}`;
    case 'Edit':
    case 'MultiEdit':
      return `파일 수정: ${file(input.file_path)}`;
    case 'Glob':
    case 'Grep':
      return `파일 찾기: ${short(input.pattern, 40)}`;
    case 'Bash':
      return `명령 실행: ${short(input.command, 80)}`;
    default:
      return `${name} 사용`;
  }
}

/**
 * 팀원에게 일을 맡기고 최종 답을 돌려준다.
 * @param {object} p
 * @param {string} p.systemPrompt 팀원의 시스템 프롬프트
 * @param {string} p.message 보낼 메시지
 * @param {string} [p.model] 'opus' | 'sonnet' | 'haiku' 또는 전체 모델 이름
 * @param {string[]} [p.tools] 쓸 수 있는 도구 목록. 빈 배열이면 대화만 한다.
 * @param {Function} [p.canUseTool] 승인이 필요한 도구 호출을 결정하는 함수
 * @param {Function} [p.onActivity] 진행 상황 한 줄을 받는 함수
 * @param {string} [p.memberId] 사용량 기록용
 * @param {string} [p.memberName] 사용량 기록용
 * @param {string} [p.resume] 이어서 대화할 세션 ID
 * @param {number} [p.maxTurns] 도구 사용 왕복 최대 횟수
 * @param {number} [p.timeoutMs] 제한 시간
 * @param {AbortSignal} [p.signal] 외부에서 중단할 때
 * @param {string} [p.cwd] 작업 폴더 (기본: workspace)
 * @param {Function} [p.onStart] 동시 실행 대기가 끝나고 실제로 시작할 때
 */
// 자동 압축 시점: Claude Code는 (문맥 창 20만 - 출력 여유 2만) × 비율에서 압축한다 → 원하는 토큰 수를 비율로 바꾼다
export const COMPACT_AT = 90_000; // 보조 장치: 서버 체크포인트(5만)가 먼저 동작한다
export const compactPct = (tokens) => Math.max(10, Math.min(90, Math.round((tokens / 180_000) * 100)));

// 이어간 세션은 total_cost_usd가 그 세션 전체의 누적값이라, 이번 호출분만 뺀다.
// (예: 리서처 1차 $1.63 → 보완 호출이 $1.84로 찍혀 같은 비용이 두 번 합산되던 문제)
const sessionCost = new Map(); // sessionId → 마지막 누적 비용 (이 프로세스 안에서)
function callCost(resume, sessionId, total, resumeCost) {
  const prev = resume ? (sessionCost.get(resume) ?? (Number(resumeCost) || 0)) : 0;
  if (sessionId) sessionCost.set(sessionId, total);
  if (sessionCost.size > 500) sessionCost.delete(sessionCost.keys().next().value);
  return total >= prev ? Math.round((total - prev) * 1e6) / 1e6 : total;
}

export async function ask({
  systemPrompt,
  message,
  model = 'sonnet',
  tools = [],
  canUseTool,
  onActivity,
  memberId = 'unknown',
  memberName = '',
  resume,
  resumeCost, // 이어가는 세션의 지난 누적 비용 (SDK는 이어간 세션의 비용을 누적으로 알려 준다)
  readBudget, // 이 호출에서 큰 파일을 읽을 수 있는 총 글자 수 (없으면 기본값)
  compactAt = COMPACT_AT, // 작업 기록이 이 토큰 수를 넘으면 자동 압축 (0 = 기본값 그대로)
  tokenBudget = 0, // 이 호출에서 처리할 수 있는 토큰 (80%에 마무리 안내, 100%에 조사 도구 차단, 130%에 중단)
  checkpointAt = 0, // 작업 기록이 이 크기를 넘으면 노트를 정리하고 멈추게 한다 (서버가 새 대화로 이어 감)
  notesPath = '', // 체크포인트 때 정리할 노트 파일
  maxTurns = 40,
  timeoutMs = 15 * 60 * 1000,
  signal,
  cwd = PATHS.workspace,
  onStart,
  effort, // 'low' | 'medium' | 'high' | 'xhigh' | 'max' (생각 깊이. 높을수록 품질↑ 사용량↑)
  mcpServers, // 외부 도구(MCP) 서버 — 예: CANVA_MCP
  onToolResult, // 도구 결과 원문을 받는 콜백 (비교 테스트에서 인용 검증용)
  preset = false, // v1.3 true면 Claude Code 기본 지침을 그대로 두고 인격(systemPrompt)을 뒤에 덧붙인다
  tag = '', // v1.5.1 사용량 기록에 붙는 단계 이름 (검토·카드·만들기·고치기·점검·다듬기) — 진단용
}) {
  // 무료 체험판: Gemini 무료 등급으로만 답한다 (Claude는 부르지 않는다 = 유료 호출 잠금)
  if (freeMode()) return askGemini({ systemPrompt, message, model, memberId, memberName, cwd, onActivity, onStart, signal, appendUsage });
  await acquire();
  if (signal?.aborted) {
    release();
    throw new Error('작업을 중단했습니다.');
  }
  ensureFolders();
  onStart?.();
  const started = Date.now();
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), timeoutMs);
  const onExternalAbort = () => abortController.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  let text = '';
  let result = null;
  let init = null;
  let rateLimit = null;
  let toolCalls = 0;
  const toolUse = {}; // v1.5.1 도구별 호출 수 (이름 → 횟수)
  const toolFail = {}; // 도구별 실패(오류 결과) 수
  let imgReads = 0, shotCmds = 0;

  const meter = { processed: 0, turns: 0, maxCtx: 0, lastCtx: 0, firstCtx: 0, seen: new Set(), warned: false, checkpoint: false, budgetHit: false, hardStop: false };
  try {
    // ── 계량: 단계마다 읽은 기록 + 출력 = 처리한 토큰 (구독 사용량은 이것에 비례) ──
    const ONLY_WRITE = /^(Write|Edit|MultiEdit|TodoWrite)$/;
    const hooks = (() => {
      const h = tools.includes('Read') ? readGuardHooks(cwd, readBudget ? { budget: readBudget } : {}) : { PreToolUse: [] };
      if (!tools.length || (!tokenBudget && !checkpointAt)) return tools.includes('Read') ? h : null;
      h.PreToolUse.push({
        matcher: '*',
        hooks: [async (input) => {
          const name = input?.tool_name || '';
          if (ONLY_WRITE.test(name)) return {};
          if (meter.checkpoint) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `체크포인트입니다. 더 조사하지 말고 ${notesPath || '작업 노트'}에 정리한 뒤 "[체크포인트]"라고만 답하세요.` } };
          if (tokenBudget && meter.processed >= tokenBudget) {
            meter.budgetHit = true;
            return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: '이번 작업에 배정된 사용량을 다 썼습니다. 더 조사하지 말고 지금까지 확인한 것으로 결과를 작성해 답하세요 (확인 못 한 부분은 "확인 못 함"으로 표시).' } };
          }
          return {};
        }],
      });
      h.PostToolUse = [{
        matcher: '*',
        hooks: [async () => {
          // 체크포인트는 '시작할 때보다 늘어난 양'으로 본다 (시작 기록 자체가 수만 토큰이라, 절대값으로 보면 매 단계 체크포인트가 걸려 오히려 비쌌다)
          if (checkpointAt && !meter.checkpoint && meter.turns >= 3 && meter.lastCtx - meter.firstCtx >= checkpointAt && !(tokenBudget && meter.processed >= tokenBudget * 0.7)) {
            meter.checkpoint = true;
            return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `[체크포인트] 작업 기록이 약 ${Math.round(meter.lastCtx / 1000)}k 토큰으로 커졌습니다. 지금까지 확인한 사실(위치 파일:줄·URL과 한 줄 요지)과 아직 남은 일을 ${notesPath || '작업 노트 파일'}에 정리(Write 또는 Edit)한 뒤, 답변으로 "[체크포인트]"라고만 쓰고 멈추세요. 서버가 노트를 들고 새 대화에서 이어서 일하게 합니다. 결과물을 지금 완성하려 하지 마세요.` } };
          }
          if (tokenBudget && !meter.warned && meter.processed >= tokenBudget * 0.8) {
            meter.warned = true;
            return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: '[사용량 안내] 이번 작업에 배정된 사용량의 80%를 썼습니다. 새 조사는 최소로 하고, 지금까지 확인한 것으로 결과를 마무리하세요.' } };
          }
          return {};
        }],
      }];
      return h;
    })();

    const q = query({
      prompt: message,
      options: {
        model,
        // v1.3 preset: Claude Code 기본 지침(확인하고 말하기·도구 쓰는 법) + 인격. 기본 지침 부분은 모든 호출에서 같아 캐시를 함께 쓴다
        systemPrompt: preset ? { type: 'preset', preset: 'claude_code', append: systemPrompt, excludeDynamicSections: true } : systemPrompt,
        maxTurns: tools.length ? maxTurns : 2,
        cwd,
        // 도구가 없으면 모든 도구 정의를 빼서 대화만 하게 한다.
        ...(tools.length ? { tools } : { disallowedTools: ['*'] }),
        permissionMode: tools.length ? 'default' : 'dontAsk',
        ...(canUseTool && tools.length ? { canUseTool } : {}),
        settingSources: [],
        ...(effort ? { effort } : {}),
        ...(mcpServers && tools.length ? { mcpServers } : {}),
        // 작업 기록 자동 압축: 기본(약 16만 토큰)보다 훨씬 일찍(약 6만) 예전 단계를 요약으로 바꾼다.
        // 단계마다 기록 전체를 다시 읽으므로, 기록을 작게 유지하는 것이 사용량을 가장 크게 줄인다. 필요한 내용은 작업 노트·근거 위치로 다시 꺼내 읽는다.
        env: {
          ...process.env,
          ...(tools.length && compactAt ? { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(compactPct(compactAt)) } : {}),
          ...(mcpServers && tools.length && Object.values(mcpServers).some((x) => x.command) ? { MCP_TIMEOUT: '120000' } : {}),
        },
        abortController,
        ...(resume ? { resume } : {}),
        // 큰 파일을 통째로 읽지 못하게 막는다 (Grep + 부분 읽기로 유도)
        ...(hooks ? { hooks } : {}),
      },
    });

    // 작업 단계 한도에 닿으면 SDK가 오류로 끝낼 수 있다 → 지금까지의 결과를 '미완료'로 돌려준다
    let maxHit = false;
    let lastContext = 0; // 마지막 단계에서 모델이 읽은 맥락 크기 (= 이 세션의 현재 길이)
    try {
      const toolNames = new Map(); // tool_use id → 도구 이름 (결과가 어느 도구에서 왔는지)
      for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') {
        init = m;
        if (mcpServers) noteMcp(m);
      } else if (m.type === 'assistant') {
        const u = m.message?.usage;
        if (u) lastContext = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        // 한 단계의 답이 블록마다 따로 오므로 message id로 한 번만 센다
        const mid = m.message?.id;
        if (u && mid && !meter.seen.has(mid)) {
          meter.seen.add(mid);
          meter.turns += 1;
          if (meter.turns === 1) meter.firstCtx = lastContext;
          meter.lastCtx = lastContext;
          meter.maxCtx = Math.max(meter.maxCtx, lastContext);
          meter.processed += lastContext + (u.output_tokens || 0);
          if (tokenBudget && meter.processed >= tokenBudget * 1.3 && !meter.hardStop) {
            meter.hardStop = true; // 안내·차단에도 계속 쓰면 멈춘다
            abortController.abort();
          }
        }
        for (const block of m.message?.content ?? []) {
          if (block.type === 'text') text += block.text;
          if (block.type === 'tool_use') {
            toolCalls += 1;
            toolUse[block.name] = (toolUse[block.name] || 0) + 1;
            if (block.name === 'Read' && /\.(png|jpe?g|webp|gif)$/i.test(String(block.input?.file_path || ''))) imgReads += 1;
            if (block.name === 'Bash' && /screenshot\.mjs/i.test(String(block.input?.command || ''))) shotCmds += 1;
            toolNames.set(block.id, { name: block.name, input: block.input });
            onActivity?.(describeActivity(block.name, block.input), { name: block.name, input: block.input });
          }
        }
      } else if (m.type === 'user') {
        for (const block of m.message?.content ?? []) {
          if (block.type !== 'tool_result') continue;
          if (block.is_error) { const nm = toolNames.get(block.tool_use_id)?.name || '?'; toolFail[nm] = (toolFail[nm] || 0) + 1; }
          if (!onToolResult) continue;
          const c = block.content;
          const textOut = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text || '').join('\n') : '';
          const call = toolNames.get(block.tool_use_id) || {};
          onToolResult(textOut, call.name || '', call.input || {});
        }
      } else if (m.type === 'rate_limit_event') {
        rateLimit = m.rate_limit_info ?? m;
      } else if (m.type === 'result') {
        result = m;
      }
      }
    } catch (err) {
      if (/maximum number of turns|max_turns/i.test(String(err?.message || err))) maxHit = true;
      else if (meter.hardStop) maxHit = true; // 예산 초과로 우리가 멈춘 것: 지금까지 쓴 글을 돌려준다
      else throw err;
    }
    if (result?.subtype === 'error_max_turns') maxHit = true;

    if (!result && !maxHit) throw new Error('Claude가 답을 끝내지 못했습니다.');
    if (!maxHit && (result.subtype !== 'success' || result.is_error)) {
      const detail = (result.errors && result.errors.join(' / ')) || result.result || result.subtype;
      throw new Error(`Claude 응답 오류: ${detail}`);
    }

    if (rateLimit) lastRateLimit = { ...rateLimit, receivedAt: new Date().toISOString() };

    const usage = result?.usage || {};
    const reply = {
      text: ((maxHit ? '' : result?.result) || text).trim(),
      sessionId: result?.session_id || init?.session_id || null,
      incomplete: maxHit, // 단계 한도로 끝까지 못 함
      maxTurns,
      model: init?.model || model,
      apiKeySource: init?.apiKeySource ?? null,
      claudeCodeVersion: init?.claude_code_version ?? null,
      durationMs: result?.duration_ms ?? Date.now() - started,
      numTurns: result?.num_turns ?? null,
      toolCalls,
      contextTokens: lastContext,
      processedTokens: meter.processed,
      firstContext: meter.firstCtx,
      turns: meter.turns,
      maxContext: meter.maxCtx,
      checkpoint: meter.checkpoint,
      budgetHit: meter.budgetHit || meter.hardStop,
      usage: {
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        cacheReadTokens: usage.cache_read_input_tokens ?? 0,
        cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
      },
      costUsd: callCost(resume, result?.session_id, result?.total_cost_usd ?? 0, resumeCost),
      costTotal: result?.total_cost_usd ?? 0,
      rateLimit,
    };

    appendUsage({
      ts: new Date().toISOString(),
      ok: true,
      memberId,
      memberName,
      model: reply.model,
      ...reply.usage,
      costUsd: reply.costUsd,
      durationMs: reply.durationMs,
      toolCalls,
      ...(tag ? { tag } : {}),
      ...(toolCalls ? { toolUse } : {}),
      ...(Object.keys(toolFail).length ? { toolFail } : {}),
      ...(imgReads ? { imgReads } : {}),
      ...(shotCmds ? { shotCmds } : {}),
      ...(preset ? { preset: true } : {}),
      processed: meter.processed,
      turns: meter.turns,
      maxCtx: meter.maxCtx,
      firstCtx: meter.firstCtx, // 첫 단계에서 읽은 기록 = 시스템 지시+도구 정의+대화 (진단용)
      toolDefs: (init?.tools || []).length,
      mcp: (init?.mcp_servers || []).map((x) => `${x.name}:${x.status}`),
      ...(meter.checkpoint ? { checkpoint: true } : {}),
      ...(reply.budgetHit ? { budgetHit: true } : {}),
      ...(tokenBudget ? { tokenBudget } : {}),
      chainId: meterCtx.getStore()?.chainId || null,
      rateLimit,
    });
    const fiveU = rateLimit?.unifiedWindows?.five_hour?.utilization ?? (rateLimit?.rateLimitType === 'five_hour' ? rateLimit?.utilization : null);
    addUsage(meterCtx.getStore()?.chainId, { member: memberName || memberId || '?', model: reply.model, processed: meter.processed, usage: reply.usage, turns: meter.turns, maxCtx: meter.maxCtx, firstCtx: meter.firstCtx, checkpoints: meter.checkpoint ? 1 : 0, five: typeof fiveU === 'number' ? (fiveU <= 1 ? fiveU * 100 : fiveU) : null });
    return reply;
  } catch (err) {
    const aborted = abortController.signal.aborted;
    const error = aborted
      ? new Error(signal?.aborted ? '작업을 중단했습니다.' : `제한 시간(${Math.round(timeoutMs / 60000)}분)을 넘겨 중단했습니다.`)
      : err;
    appendUsage({
      ts: new Date().toISOString(),
      ok: false,
      memberId,
      memberName,
      model,
      error: String(error.message || error),
      durationMs: Date.now() - started,
      toolCalls,
      ...(tag ? { tag } : {}),
      processed: meter?.processed || 0,
      chainId: meterCtx.getStore()?.chainId || null,
    });
    if (meter?.processed) addUsage(meterCtx.getStore()?.chainId, { member: memberName || memberId || '?', model, processed: meter.processed, turns: meter.turns, maxCtx: meter.maxCtx });
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
    release();
  }
}
