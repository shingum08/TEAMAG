// 사용량 측정표 만들기 (발표·비교용). AI를 부르지 않는다.
//   node scripts/usage-history.mjs            → data/사용량_측정표.md
// 요청(체인)마다: 시각, 호출 수, 토큰(종류별), 추정 %p, 실제 5시간 사용량 변화.
// 실제 변화는 그때 플랜 기준 %로 기록돼 있어서, Pro 기준과 지금 플랜 기준으로 함께 바꿔 적는다 (data/plan_history.json).
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from '../server/paths.mjs';
import { PLANS, planAt, planHistory } from '../server/plan.mjs';
import { calibrate, ppOfUsage } from '../server/usageMeter.mjs';

const rows = fs.readFileSync(PATHS.usageLog, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((r) => r && r.ok && r.provider !== 'gemini').sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
const cal = calibrate();
const now = planAt();
const nowMult = PLANS[now].mult;
const kst = (ts) => new Date(new Date(ts).getTime() + 9 * 3600e3).toISOString().replace('T', ' ').slice(5, 16);
const M = (n) => `${(n / 1e6).toFixed(2)}M`;

const groups = new Map();
for (const r of rows) {
  const key = r.chainId || `시간-${String(r.ts).slice(0, 13)}`;
  const g = groups.get(key) || { start: r.ts, end: r.ts, calls: 0, tok: { in: 0, out: 0, cr: 0, cc: 0 }, pp: 0, utils: [], members: new Set() };
  g.end = r.ts;
  g.calls += 1;
  g.tok.in += r.inputTokens || 0; g.tok.out += r.outputTokens || 0; g.tok.cr += r.cacheReadTokens || 0; g.tok.cc += r.cacheCreationTokens || 0;
  g.pp += ppOfUsage(r.model, r);
  const w = r.rateLimit?.unifiedWindows?.five_hour;
  if (typeof w?.utilization === 'number') g.utils.push({ u: w.utilization, resetsAt: w.resetsAt, ts: r.ts });
  g.members.add(r.memberName || r.memberId || '?');
  groups.set(key, g);
}

const lines = [];
lines.push('# TEAMAG 사용량 측정표', '');
lines.push(`만든 시각: ${kst(new Date().toISOString())} (한국 시간) · 지금 플랜: ${PLANS[now].label} · 추정 보정 배율 K=${cal.k} (실측 ${cal.windows}구간)`, '');
lines.push('플랜 기록: ' + planHistory().map((e) => `${PLANS[e.plan].label} (${e.from.startsWith('2000') ? '처음부터' : `${kst(e.from)}부터`})`).join(' → '), '');
lines.push('- **Pro 기준 %p**: Pro 플랜의 5시간 한도를 100으로 본 값. 플랜이 달라도 같은 일이면 같은 숫자 → 전후 비교는 이 열로 한다.');
lines.push(`- **${PLANS[now].label} 기준 %**: 같은 사용량을 지금 플랜의 5시간 한도로 본 값 (= Pro 기준 ÷ ${nowMult}).`);
lines.push('- **실제**: 요청 전후에 Claude가 알려 준 5시간 사용량 변화(그때 플랜 기준)를 Pro 기준으로 바꾼 값. 같은 시간에 쓴 다른 Claude 사용이 섞일 수 있다.', '');
lines.push(`| 시작 (KST) | 호출 | 팀원 | 토큰 합계 | 새 입력·캐시 쓰기 | 출력 | 다시 읽기 | 그때 플랜 | 실제 (그때 플랜 %) | 실제 Pro 기준 %p | 실제 ${PLANS[now].label} 기준 % | 추정 Pro 기준 %p |`);
lines.push('|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|');
for (const g of groups.values()) {
  if (g.calls < 4) continue;
  const total = g.tok.in + g.tok.out + g.tok.cr + g.tok.cc;
  const plan = planAt(g.start);
  const mult = PLANS[plan].mult;
  const a = g.utils[0];
  const b = g.utils[g.utils.length - 1];
  const du = a && b && a.resetsAt === b.resetsAt && b.u >= a.u ? (b.u - a.u) * 100 : null;
  const duPro = du == null ? null : du * mult;
  lines.push(`| ${kst(g.start)} | ${g.calls} | ${g.members.size} | ${M(total)} | ${M(g.tok.in + g.tok.cc)} | ${M(g.tok.out)} | ${M(g.tok.cr)} | ${PLANS[plan].label} | ${du == null ? '—' : `${Math.round(du)}%`} | ${duPro == null ? '—' : duPro.toFixed(0)} | ${duPro == null ? '—' : (duPro / nowMult).toFixed(1)} | ${g.pp.toFixed(1)} |`);
}
lines.push('', '※ 실제 값은 요청 안의 첫 기록과 마지막 기록 사이의 변화라, 첫 호출이 쓴 몫이 조금 빠질 수 있다. 호출 4개 미만 요청은 뺐다.');
const out = path.join(PATHS.data, '사용량_측정표.md');
fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
console.log(`저장했습니다: ${out}`);
