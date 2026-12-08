// 요청(체인) 단위 사용량 계량과 예산
// 구독 사용량은 모델 가격이 아니라 "처리한 토큰 양"에 거의 비례한다 (2026-12-07 실측 3회로 맞춘 값).
//   처리한 토큰 = 단계마다 모델이 읽은 기록(입력+캐시 읽기+캐시 쓰기) + 출력
//   5시간 사용량 %p ≈ 처리한 토큰(백만) × 모델별 계수
// 그래서 모델을 바꾸는 것보다 "읽는 총량"을 줄여야 하고, 예산도 이 단위로 잡는다.
import { AsyncLocalStorage } from 'node:async_hooks';

export const PP_PER_MTOK = { opus: 4.8, fable: 4.8, sonnet: 3.7, haiku: 3.0 };
const modelKey = (model) => (/opus/.test(model) ? 'opus' : /fable/.test(model) ? 'fable' : /haiku/.test(model) ? 'haiku' : 'sonnet');
export const ppOf = (model, tokens) => (tokens / 1e6) * (PP_PER_MTOK[modelKey(String(model || ''))] || 3.7);
export const tokensFor = (model, pp) => Math.max(20_000, Math.round((pp / (PP_PER_MTOK[modelKey(String(model || ''))] || 3.7)) * 1e6));

// 지금 실행 중인 작업이 어느 요청(체인)에 속하는지: ask가 이걸 보고 사용량을 붙인다
export const meterCtx = new AsyncLocalStorage();

const chains = new Map(); // chainId → { pp, tokens, calls, byMember: Map }
export function addUsage(chainId, { member = '?', model = '', processed = 0, turns = 0, maxCtx = 0, firstCtx = 0, checkpoints = 0 } = {}) {
  if (!chainId) return;
  if (!chains.has(chainId)) chains.set(chainId, { pp: 0, tokens: 0, calls: 0, byMember: new Map() });
  if (chains.size > 300) chains.delete(chains.keys().next().value);
  const c = chains.get(chainId);
  const pp = ppOf(model, processed);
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
  const real = fiveStart != null && fiveEnd != null && fiveEnd >= fiveStart ? ` · 5시간 사용량 ${fiveStart}% → ${fiveEnd}%` : '';
  const head = `이번 요청 사용량: 약 ${c.pp.toFixed(1)}%p (추정)${budgetPp ? ` / 예산 ${budgetPp}%p` : ''}${real} · 처리 토큰 ${k(c.tokens)}`;
  if (!detail) return head;
  const rows = [...c.byMember.values()].filter((m) => m.tokens > 0).sort((a, b) => b.pp - a.pp);
  const big = rows.filter((m) => m.pp >= 0.1);
  const small = rows.filter((m) => m.pp < 0.1);
  const lines = big.map((m) => `- ${m.member} (${[...m.models].join('+')}): ${m.pp.toFixed(1)}%p · 처리 ${k(m.tokens)} · 단계 ${m.turns} · 호출 ${m.calls} · 시작 기록 ${k(m.firstCtx)} · 최대 기록 ${k(m.maxCtx)}${m.checkpoints ? ` · 이어 쓰기 ${m.checkpoints}번` : ''}`);
  if (small.length) lines.push(`- 그 밖에 ${small.length}명 (토픽 판단·검사 등): ${small.reduce((a, m) => a + m.pp, 0).toFixed(1)}%p · 처리 ${k(small.reduce((a, m) => a + m.tokens, 0))}`);
  return [head, ...lines].join('\n');
}
