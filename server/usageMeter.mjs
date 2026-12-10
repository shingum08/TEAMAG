// 요청(체인) 단위 사용량 계량과 예산
// 2026-12-09 실측(5시간 창 10개, 호출 261구간)으로 바꾼 방식: 토큰 종류별 무게 × 보정 배율 K (아래 calibrate).
// 예전 방식(처리 토큰 × 모델 계수)은 새 입력·출력이 많은 검토에서 실제의 1/10로 낮게 나왔다.
import { AsyncLocalStorage } from 'node:async_hooks';

import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './paths.mjs';
import { planMult, planLabel, planAt } from './plan.mjs';

// ── 사용량 계산 (실측 보정) ──
// 구독 사용량은 토큰 수가 아니라 토큰 종류에 따라 무게가 다르다 (실측: 새 입력·출력은 무겁고, 다시 읽기(캐시)는 가볍다).
// 그래서 API 요금표 비율(입력 2 · 출력 10 · 캐시 읽기 0.2 · 캐시 쓰기 2.5, Opus는 2배)로 "무게"를 계산하고,
// data/usage.jsonl에 쌓인 실제 5시간 사용량 변화와 견줘 배율 K를 맞춘다 (서버 시작 때와 6시간마다 자동 보정).
// 모든 %p는 'Pro 기준'이다. Max에서 잰 변화는 그때 플랜 배수(Max 5x = 5)를 곱해 Pro 기준으로 바꿔 맞춘다 (plan.mjs).
const PRICE = { in: 2, out: 10, cr: 0.2, cc: 2.5 };
const MODEL_MULT = { opus: 2, fable: 2, sonnet: 1, haiku: 1 }; // 실측에서 Haiku도 Sonnet만큼 무거웠다
const CALIB_FILE = path.join(PATHS.data, 'usage_calib.json');
const DEFAULT = { k: 7, perMtok: { opus: 4.8, fable: 4.8, sonnet: 3.7, haiku: 3.0 }, windows: 0, at: null };
let calib = (() => { try { return { ...DEFAULT, ...JSON.parse(fs.readFileSync(CALIB_FILE, 'utf8')) }; } catch { return { ...DEFAULT }; } })();
export const getCalib = () => calib;

const modelKey = (model) => (/opus/.test(model) ? 'opus' : /fable/.test(model) ? 'fable' : /haiku/.test(model) ? 'haiku' : 'sonnet');
const unitsOf = (model, u = {}) => (((u.inputTokens || 0) * PRICE.in + (u.outputTokens || 0) * PRICE.out + (u.cacheReadTokens || 0) * PRICE.cr + (u.cacheCreationTokens || 0) * PRICE.cc) / 1e6) * (MODEL_MULT[modelKey(String(model || ''))] || 1);
// 호출 하나가 끝난 뒤: 토큰 종류별 무게로 계산 (보고·예산 누적에 쓴다)
export const ppOfUsage = (model, usage) => calib.k * unitsOf(model, usage);
// 작업 중(종류를 아직 모를 때): 처리 토큰 1M당 %p — 실측 보정값
export const PP_PER_MTOK = new Proxy({}, { get: (_, key) => calib.perMtok[key] ?? DEFAULT.perMtok[key] });
export const ppOf = (model, tokens) => (tokens / 1e6) * (calib.perMtok[modelKey(String(model || ''))] || 3.7);
export const tokensFor = (model, pp) => Math.max(20_000, Math.round((pp / (calib.perMtok[modelKey(String(model || ''))] || 3.7)) * 1e6));

// 실측 보정: 5시간 창마다 (실제 사용량 변화) ÷ (무게 합)의 중앙값 = K. 다른 곳(이 PC의 다른 Claude 사용)이 섞인 창이 있어 평균 대신 중앙값을 쓴다.
export function calibrate() {
  let rows = [];
  try { rows = fs.readFileSync(PATHS.usageLog, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return calib; }
  rows = rows.filter((r) => r.ok && r.provider !== 'gemini').sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  const win = new Map(); // resetsAt → { units, du }
  let prev = null;
  let acc = 0;
  const fam = {}; // 모델별 무게·처리 토큰 (작업 중 계산용 환산)
  for (const r of rows) {
    const units = unitsOf(r.model, r);
    acc += units;
    const f = modelKey(String(r.model || ''));
    if (r.processed > 0) { // 처리 토큰을 기록하기 시작한 뒤의 호출만 환산에 쓴다
      fam[f] = fam[f] || { units: 0, processed: 0 };
      fam[f].units += units;
      fam[f].processed += r.processed;
    }
    const w = r.rateLimit?.unifiedWindows?.five_hour;
    if (typeof w?.utilization !== 'number') continue;
    if (prev && prev.resetsAt === w.resetsAt && w.utilization >= prev.u) {
      const e = win.get(w.resetsAt) || { units: 0, du: 0 };
      e.units += acc;
      e.du += (w.utilization - prev.u) * 100 * planMult(r.ts); // Pro 기준으로 환산
      win.set(w.resetsAt, e);
    }
    acc = 0;
    prev = { u: w.utilization, resetsAt: w.resetsAt };
  }
  const ratios = [...win.values()].filter((e) => e.units >= 1 && e.du >= 3).map((e) => e.du / e.units).sort((a, b) => a - b);
  if (ratios.length < 3) return calib;
  const k = ratios[Math.floor(ratios.length / 2)];
  // 작업 중 예산 환산(perMtok)은 예전 값을 그대로 쓴다: 도구를 쓰는 작업은 다시 읽기(가벼움)가 대부분이라
  // 전체 평균으로 바꾸면 작업이 너무 일찍 멈춘다. 측정값은 참고로만 남긴다. 호출이 끝난 뒤 누적은 종류별 무게(정확)로 한다.
  const measured = {};
  for (const [f, v] of Object.entries(fam)) if (v.processed > 200_000) measured[f] = Math.round(((k * v.units) / (v.processed / 1e6)) * 100) / 100;
  calib = { k: Math.round(k * 100) / 100, perMtok: { ...DEFAULT.perMtok }, measuredPerMtok: measured, windows: ratios.length, at: new Date().toISOString() };
  try { fs.writeFileSync(CALIB_FILE, JSON.stringify(calib, null, 2), 'utf8'); } catch {}
  return calib;
}

// 지금 실행 중인 작업이 어느 요청(체인)에 속하는지: ask가 이걸 보고 사용량을 붙인다
export const meterCtx = new AsyncLocalStorage();

const chains = new Map(); // chainId → { pp, tokens, calls, byMember: Map }
export function addUsage(chainId, { member = '?', model = '', processed = 0, usage = null, turns = 0, maxCtx = 0, firstCtx = 0, checkpoints = 0, five = null } = {}) {
  if (!chainId) return;
  if (!chains.has(chainId)) chains.set(chainId, { pp: 0, tokens: 0, calls: 0, byMember: new Map() });
  if (chains.size > 300) chains.delete(chains.keys().next().value);
  const c = chains.get(chainId);
  const pp = usage ? ppOfUsage(model, usage) : ppOf(model, processed);
  // v1.6 실제 5시간 사용량의 시작: 서버가 마지막으로 받은 값은 오래됐을 수 있다(그 사이 다른 Claude 사용이 섞임) → 이 요청 첫 호출이 받은 값에서 그 호출 몫을 빼서 쓴다
  if (five != null && c.firstFive == null) { c.firstFive = five; c.firstPp = pp; }
  if (five != null) c.lastFive = five;
  c.pp += pp;
  c.tokens += processed;
  c.calls += 1;
  const k = member;
  const m = c.byMember.get(k) || { member: k, models: new Set(), pp: 0, tokens: 0, calls: 0, turns: 0, maxCtx: 0, firstCtx: 0, checkpoints: 0 };
  if (model) m.models.add(String(model).replace(/^claude-/, '').replace(/-\d.*$/, ''));
  m.pp += pp;
  m.tokens += processed;
  m.calls += 1;
  m.turns += turns;
  m.maxCtx = Math.max(m.maxCtx, maxCtx);
  if (firstCtx && (!m.firstCtx || firstCtx < m.firstCtx)) m.firstCtx = firstCtx;
  m.checkpoints += checkpoints;
  c.byMember.set(k, m);
}
export const chainUsage = (chainId) => chains.get(chainId) || { pp: 0, tokens: 0, calls: 0, byMember: new Map() };

// 채널에 붙일 사용량 보고 (팀원별)
export function usageReport(chainId, { fiveStart = null, fiveEnd = null, budgetPp = null, detail = false } = {}) {
  const c = chainUsage(chainId);
  if (!c.calls) return '';
  const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
  const mult = planMult();
  if (c.firstFive != null) {
    const start = Math.max(0, Math.round(c.firstFive - (c.firstPp || 0) / (mult || 1)));
    if (fiveStart == null || start > fiveStart) fiveStart = start; // 서버가 갖고 있던 값이 오래됐으면(낮으면) 첫 호출 기준으로
  }
  if (c.lastFive != null && (fiveEnd == null || c.lastFive > fiveEnd)) fiveEnd = Math.round(c.lastFive);
  const real = fiveStart != null && fiveEnd != null && fiveEnd >= fiveStart ? ` · 실제 5시간 사용량 ${fiveStart}% → ${fiveEnd}% (${planLabel()}${mult > 1 ? `, Pro 환산 +${((fiveEnd - fiveStart) * mult).toFixed(0)}%p` : ''})` : '';
  const head = `이번 요청 사용량: 약 ${c.pp.toFixed(1)}%p (Pro 기준 추정${mult > 1 ? ` = ${planLabel()} 기준 약 ${(c.pp / mult).toFixed(1)}%p` : ''}${calib.windows ? `, 실측 ${calib.windows}구간으로 보정` : ''})${budgetPp ? ` / 예산 ${budgetPp}%p` : ''}${real} · 처리 토큰 ${k(c.tokens)}`;
  if (!detail) return head;
  const rows = [...c.byMember.values()].filter((m) => m.tokens > 0).sort((a, b) => b.pp - a.pp);
  const big = rows.filter((m) => m.pp >= 0.1);
  const small = rows.filter((m) => m.pp < 0.1);
  const lines = big.map((m) => `- ${m.member} (${[...m.models].join('+')}): ${m.pp.toFixed(1)}%p · 처리 ${k(m.tokens)} · 단계 ${m.turns} · 호출 ${m.calls} · 시작 기록 ${k(m.firstCtx)} · 최대 기록 ${k(m.maxCtx)}${m.checkpoints ? ` · 이어 쓰기 ${m.checkpoints}번` : ''}`);
  if (small.length) lines.push(`- 그 밖에 ${small.length}명 (토픽 판단·검사 등): ${small.reduce((a, m) => a + m.pp, 0).toFixed(1)}%p · 처리 ${k(small.reduce((a, m) => a + m.tokens, 0))}`);
  return [head, ...lines].join('\n');
}
