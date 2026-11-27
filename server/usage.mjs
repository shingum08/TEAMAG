// data/usage.jsonl을 읽어 사용량을 요약한다.
// 구독 사용률(5시간·주간)은 Agent SDK의 rate_limit_event에서 받은 값을 그대로 보여준다.
// 이 값의 형식은 공식 문서에 아직 명시되어 있지 않아, 1단계에서 실제 값으로 보정한다.
import fs from 'node:fs';
import { PATHS } from './paths.mjs';

function readEntries() {
  if (!fs.existsSync(PATHS.usageLog)) return [];
  return fs
    .readFileSync(PATHS.usageLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

// 0~1 사이 값이면 비율로 보고 %로 바꾼다. 그보다 크면 이미 %로 본다.
export function toPercent(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  const pct = value <= 1 ? value * 100 : value;
  return Math.round(pct * 10) / 10;
}

// rate_limit_info에서 5시간·주간 사용률을 꺼낸다. 없으면 null.
export function extractWindows(info) {
  if (!info) return { fiveHour: null, weekly: null, fiveHourResetsAt: null, weeklyResetsAt: null };
  const w = info.unifiedWindows || {};
  let fiveHour = toPercent(w.five_hour?.utilization);
  let weekly = toPercent(w.seven_day?.utilization);
  if (typeof info.utilization === 'number') {
    if (info.rateLimitType === 'five_hour' && fiveHour === null) fiveHour = toPercent(info.utilization);
    if (info.rateLimitType === 'seven_day' && weekly === null) weekly = toPercent(info.utilization);
  }
  return {
    fiveHour,
    weekly,
    fiveHourResetsAt: w.five_hour?.resetsAt ?? (info.rateLimitType === 'five_hour' ? info.resetsAt : null) ?? null,
    weeklyResetsAt: w.seven_day?.resetsAt ?? (info.rateLimitType === 'seven_day' ? info.resetsAt : null) ?? null,
  };
}

function localDateKey(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function summarizeUsage(lastRateLimit) {
  const entries = readEntries();
  const today = localDateKey(new Date().toISOString());
  const todays = entries.filter((e) => e.ts && localDateKey(e.ts) === today);
  const ok = todays.filter((e) => e.ok);

  const byMember = {};
  for (const e of ok) {
    const key = e.memberName || e.memberId || '기타';
    byMember[key] = (byMember[key] || 0) + (e.inputTokens || 0) + (e.outputTokens || 0);
  }

  const latest = lastRateLimit || [...entries].reverse().find((e) => e.rateLimit)?.rateLimit || null;
  return {
    today: {
      calls: todays.length,
      failed: todays.length - ok.length,
      inputTokens: ok.reduce((s, e) => s + (e.inputTokens || 0), 0),
      outputTokens: ok.reduce((s, e) => s + (e.outputTokens || 0), 0),
      apiEquivalentUsd: Math.round(ok.reduce((s, e) => s + (e.costUsd || 0), 0) * 10000) / 10000,
      byMember,
    },
    subscription: {
      ...extractWindows(latest),
      status: latest?.status ?? null,
      resetsAt: latest?.resetsAt ?? null,
      raw: latest,
    },
  };
}
