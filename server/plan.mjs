// 구독 플랜 기록: 5시간 사용량(%)은 플랜마다 크기가 달라서, 같은 일이라도 Pro와 Max에서 %가 다르게 나온다.
//   Pro = 1, Max 5x = 5, Max 20x = 20 (Pro 대비 사용량 배수)
// TEAMAG 안의 사용량·예산(%p)은 모두 "Pro 기준"으로 계산하고, 화면에는 지금 플랜 기준을 함께 보여 준다.
// data/plan_history.json에 바뀐 시각을 남겨, 지난 기록도 그때 플랜으로 환산한다 (보정·발표 자료용).
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureFolders } from './paths.mjs';

export const PLANS = { pro: { label: 'Pro', mult: 1 }, max5: { label: 'Max 5x', mult: 5 }, max20: { label: 'Max 20x', mult: 20 } };
const FILE = path.join(PATHS.data, 'plan_history.json');

export function planHistory() {
  try {
    const h = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (Array.isArray(h) && h.length) return h.filter((e) => PLANS[e.plan]).sort((a, b) => String(a.from).localeCompare(String(b.from)));
  } catch {}
  return [{ plan: 'pro', from: '2000-01-01T00:00:00Z' }];
}
export function planAt(ts = new Date().toISOString()) {
  let cur = 'pro';
  for (const e of planHistory()) if (String(e.from) <= String(ts)) cur = e.plan;
  return cur;
}
export const planMult = (ts) => PLANS[planAt(ts)].mult;
export const planLabel = (ts) => PLANS[planAt(ts)].label;

// 플랜이 바뀌었을 때 (설정 화면). from을 주면 그 시각부터.
export function setPlan(plan, from = new Date().toISOString()) {
  if (!PLANS[plan]) throw Object.assign(new Error('알 수 없는 플랜입니다.'), { status: 400 });
  if (planAt(from) === plan) return planHistory();
  const h = planHistory().filter((e) => String(e.from) < String(from));
  h.push({ plan, from });
  ensureFolders();
  fs.writeFileSync(FILE, JSON.stringify(h, null, 2), 'utf8');
  return h;
}
