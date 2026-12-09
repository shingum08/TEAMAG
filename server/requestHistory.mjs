// 요청 기록 (v1.1) — 요청 하나가 끝날 때 종류·사용량을 남겨, 다음 비슷한 요청의 "예상 사용량"을 실측 숫자로 알린다.
// 팀장이 "보통 수준"처럼 말하던 것을 서버의 숫자로 바꾼다. data/request_history.jsonl (Pro 기준 %p)
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureFolders } from './paths.mjs';

const FILE = path.join(PATHS.data, 'request_history.jsonl');
const KEEP = 400;

export function recordRequest({ kind = 'delegate', pp = 0, members = 0, calls = 0 } = {}) {
  if (!(pp > 0)) return;
  try {
    ensureFolders();
    fs.appendFileSync(FILE, `${JSON.stringify({ ts: new Date().toISOString(), kind, pp: Math.round(pp * 10) / 10, members, calls })}\n`, 'utf8');
  } catch (err) {
    console.warn('[요청 기록] 남기지 못함:', err.message);
  }
}

function rows() {
  try {
    return fs.readFileSync(FILE, 'utf8').trim().split('\n').slice(-KEEP).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

// kind: 'review' | 'design' | 'delegate'. delegate는 팀원 수(n)에 비례해 잡는다.
export function estimateRequest(kind, n = 1) {
  const same = rows().filter((r) => r.kind === kind).slice(-8);
  if (same.length < 2) return null;
  const keep = (pp) => (pp >= 1 ? { pp, n: same.length } : null); // 1%p 미만이면 알릴 만한 숫자가 아니다
  if (kind === 'delegate') {
    const per = median(same.map((r) => r.pp / Math.max(1, r.members)));
    return keep(Math.round(per * Math.max(1, n)));
  }
  return keep(Math.round(median(same.map((r) => r.pp))));
}
