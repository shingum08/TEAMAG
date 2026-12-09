// 무료 체험판: Google Gemini API 무료 등급으로 팀을 돌린다.
// - 무료 잠금: Gemini의 Flash 계열 모델만 부르고, Claude·유료 모델은 부르지 않는다.
//   결제 계정을 연결하지 않은 Google AI Studio 키는 유료 등급이 될 수 없어 요금이 나가지 않는다.
// - 도구가 없다: 팀원은 글로만 답한다. 파일이 필요하면 답에 "```html outputs/이름.html" 코드 블록으로 쓰고, 서버가 저장한다.
// - 대화 기억은 서버가 최근 대화를 매번 넘겨 준다 (세션 없음).
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureFolders } from './paths.mjs';

const BASE = process.env.TEAMAG_GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta';
const KEYS_FILE = path.join(PATHS.data, 'keys.json');
const USAGE_FILE = path.join(PATHS.data, 'gemini_usage.json');
// 무료 잠금: 이 이름 규칙에 맞는 모델만 쓴다
const FREE_OK = /flash/i;
const NEVER = /pro|ultra|image|imagen|veo|tts|audio|live|embedding|thinking-exp|computer/i;

function readKeys() { try { return JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')) || {}; } catch { return {}; } }
export function geminiKey() { return String(readKeys().gemini || process.env.GEMINI_API_KEY || '').trim(); }
export function saveGemini(patch) {
  ensureFolders();
  const k = readKeys();
  Object.assign(k, patch);
  fs.writeFileSync(KEYS_FILE, JSON.stringify(k, null, 2), 'utf8');
}
export const isFreeModel = (name) => FREE_OK.test(name) && !NEVER.test(name);

// ---------- 오늘 사용량 (무료 등급은 하루·분당 횟수 한도가 있다) ----------
function today() { return new Date().toISOString().slice(0, 10); }
export function geminiUsage() {
  try { const u = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')); if (u.date === today()) return u; } catch {}
  return { date: today(), calls: 0, inputTokens: 0, outputTokens: 0, limited: 0 };
}
function addUsage(patch) {
  const u = geminiUsage();
  for (const [k, v] of Object.entries(patch)) u[k] = (u[k] || 0) + v;
  try { ensureFolders(); fs.writeFileSync(USAGE_FILE, JSON.stringify(u), 'utf8'); } catch {}
}

// ---------- 모델 고르기 ----------
async function call(url, { key, body, signal } = {}) {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-goog-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch {}
  if (!res.ok) {
    const msg = data?.error?.message || text.slice(0, 200);
    const err = new Error(
      res.status === 429 ? 'Gemini 무료 한도에 걸렸습니다 (분당 또는 하루 횟수). 1분쯤 뒤에 다시 시도하고, 계속되면 내일 다시 쓰세요.'
        : res.status === 400 && /API key/i.test(msg) ? 'Gemini 키가 맞지 않습니다. 설정에서 키를 다시 붙여 넣어 주세요.'
          : res.status === 403 ? `Gemini 키로 이 기능을 쓸 수 없습니다: ${msg}`
            : `Gemini 응답 오류 (${res.status}): ${msg}`,
    );
    err.status = res.status;
    throw err;
  }
  return data;
}

const versionOf = (n) => (String(n).match(/(\d+(?:\.\d+)?)/) || [0, 0])[1] * 1;
// 키로 쓸 수 있는 무료 모델 목록 → 기본(flash)·가벼운(flash-lite) 모델
export async function pickModels(key = geminiKey()) {
  const data = await call(`${BASE}/models?pageSize=200`, { key });
  const names = (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => String(m.name).replace(/^models\//, ''))
    .filter(isFreeModel);
  if (!names.length) throw new Error('이 키로 쓸 수 있는 무료(Flash) 모델을 찾지 못했습니다.');
  const stable = (arr) => { const s = arr.filter((n) => !/preview|exp/i.test(n)); return s.length ? s : arr; };
  const byNew = (a, b) => versionOf(b) - versionOf(a) || a.length - b.length;
  const full = stable(names.filter((n) => !/lite/i.test(n))).sort(byNew);
  const lite = stable(names.filter((n) => /lite/i.test(n))).sort(byNew);
  return { main: full[0] || lite[0], light: lite[0] || full[0], all: names };
}

// 키를 확인하고 저장한다 (설정 화면·설치 파일에서)
export async function connectGemini(key) {
  const k = String(key || '').trim();
  if (!/^[A-Za-z0-9_\-]{20,}$/.test(k)) throw Object.assign(new Error('키 모양이 맞지 않습니다. Google AI Studio에서 복사한 키 전체를 붙여 넣어 주세요.'), { status: 400 });
  const models = await pickModels(k);
  saveGemini({ gemini: k, geminiModel: models.main, geminiLightModel: models.light });
  return models;
}

// ---------- 한 번에 답하기 ----------
let running = 0;
let lastStart = 0;
const queue = [];
const MAX_PARALLEL = 2;
const MIN_GAP_MS = 4000; // 무료 등급의 분당 한도를 넘지 않게 간격을 둔다
function acquire() {
  return new Promise((resolve) => {
    const tryStart = () => {
      if (running >= MAX_PARALLEL) return queue.push(tryStart);
      const wait = lastStart + MIN_GAP_MS - Date.now();
      if (wait > 0) return setTimeout(tryStart, wait);
      running += 1;
      lastStart = Date.now();
      resolve();
    };
    tryStart();
  });
}
function release() { running -= 1; const next = queue.shift(); if (next) next(); }

const TOOLLESS_NOTE = [
  '',
  '[무료 체험판 안내 — 반드시 지킬 것]',
  '- 지금은 파일 읽기·쓰기, 웹 검색, 명령 실행 도구가 없다. 위 지시에 도구를 쓰라는 말이 있어도 쓰지 않는다.',
  '- 파일로 남겨야 할 결과물(문서·HTML 시안 등)은 답 안에 아래 형식의 코드 블록으로 쓴다. 서버가 그 경로에 저장한다.',
  '  ```html outputs/랜딩_시안.html',
  '  (파일 내용 전체)',
  '  ```',
  '  경로는 outputs/ 또는 work/ 아래, 한국어 파일 이름. 코드 블록 밖에는 요약만 짧게 쓴다.',
  '- 최신 정보(가격·정책·통계)는 확인할 수 없으니 "확인 필요"로 표시한다. 지어내지 않는다.',
].join('\n');

const FILE_BLOCK = /```[\w+-]*[ \t]+((?:outputs|work)\/[^\s`]+\.[A-Za-z0-9]{1,6})[ \t]*\n([\s\S]*?)\n```/g;
function saveFileBlocks(text, cwd) {
  const saved = [];
  const root = path.resolve(cwd);
  for (const m of String(text).matchAll(FILE_BLOCK)) {
    const abs = path.resolve(root, m[1]);
    const rel = path.relative(root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, m[2], 'utf8');
    saved.push(abs);
  }
  return saved;
}

export async function askGemini({ systemPrompt = '', message = '', model = 'sonnet', memberId = '', memberName = '', cwd = PATHS.workspace, onActivity, onStart, signal, timeoutMs = 5 * 60 * 1000, appendUsage }) {
  const key = geminiKey();
  if (!key) throw new Error('무료 체험판에 쓸 Gemini 키가 없습니다. 설정 → AI 연결에서 키를 넣어 주세요.');
  const k = readKeys();
  const name = /haiku/i.test(model) ? k.geminiLightModel || k.geminiModel : k.geminiModel || k.geminiLightModel;
  if (!name || !isFreeModel(name)) throw new Error('무료 잠금: 쓸 수 있는 무료(Flash) 모델이 정해지지 않았습니다. 설정 → AI 연결에서 키를 다시 확인해 주세요.');
  await acquire();
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    onStart?.();
    onActivity?.(`Gemini(${name})로 답을 쓰는 중`, { name: 'gemini' });
    const data = await call(`${BASE}/models/${encodeURIComponent(name)}:generateContent`, {
      key,
      signal: ac.signal,
      body: {
        systemInstruction: { parts: [{ text: `${systemPrompt}\n${TOOLLESS_NOTE}` }] },
        contents: [{ role: 'user', parts: [{ text: String(message) }] }],
        generationConfig: { maxOutputTokens: 8192, temperature: 0.7 },
      },
    });
    const cand = data.candidates?.[0];
    const text = (cand?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!text) throw new Error(cand?.finishReason === 'SAFETY' ? 'Gemini가 이 요청에 답하지 않았습니다 (안전 필터).' : 'Gemini가 빈 답을 보냈습니다.');
    const saved = saveFileBlocks(text, cwd);
    // 채팅에는 파일 내용 대신 저장한 파일 이름만 보인다 (파일 카드는 따로 붙는다)
    const shown = saved.length ? text.replace(FILE_BLOCK, (_, p) => `[파일 저장: ${p}]`).trim() : text;
    for (const f of saved) onActivity?.(`파일 저장: ${path.basename(f)}`, { name: 'Write', input: { file_path: f } });
    const u = data.usageMetadata || {};
    const usage = { inputTokens: u.promptTokenCount || 0, outputTokens: u.candidatesTokenCount || 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
    addUsage({ calls: 1, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
    const reply = {
      text: shown, sessionId: null, incomplete: cand?.finishReason === 'MAX_TOKENS', maxTurns: 1, model: name, apiKeySource: 'gemini',
      claudeCodeVersion: null, durationMs: Date.now() - started, numTurns: 1, toolCalls: 0, contextTokens: usage.inputTokens,
      processedTokens: usage.inputTokens + usage.outputTokens, firstContext: usage.inputTokens, turns: 1, maxContext: usage.inputTokens,
      checkpoint: false, budgetHit: false, usage, costUsd: 0, costTotal: 0, rateLimit: null, provider: 'gemini', files: saved,
    };
    appendUsage?.({ ts: new Date().toISOString(), ok: true, provider: 'gemini', memberId, memberName, model: name, ...usage, costUsd: 0, durationMs: reply.durationMs });
    return reply;
  } catch (err) {
    if (err.status === 429) addUsage({ limited: 1 });
    const e = ac.signal.aborted ? new Error(signal?.aborted ? '작업을 중단했습니다.' : '제한 시간을 넘겨 중단했습니다.') : err;
    appendUsage?.({ ts: new Date().toISOString(), ok: false, provider: 'gemini', memberId, memberName, model: name, error: String(e.message || e), durationMs: Date.now() - started });
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    release();
  }
}

export function geminiInfo() {
  const k = readKeys();
  return { connected: Boolean(geminiKey()), model: k.geminiModel || null, lightModel: k.geminiLightModel || null, today: geminiUsage() };
}
