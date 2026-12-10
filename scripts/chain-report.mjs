// v1.5.1 요청 하나(체인)를 단계별로 나눠 사용량을 보여 준다 — AI 사용량 0 (기록 파일만 읽는다)
// 쓰는 법: node scripts/chain-report.mjs        → 최근 요청 3개
//          node scripts/chain-report.mjs 5      → 최근 5개
// 결과: 화면 출력 + data/요청별_단계사용량.md
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from '../server/paths.mjs';
import { ppOfUsage } from '../server/usageMeter.mjs';

const N = Math.max(1, Number(process.argv[2]) || 3);
const STAGE = {
  review_plan: '검토 계획(팀장)', review: '분야별 검토', review_fix: '검토 보완', review_final: '검토 정리(팀장)', explore: '탐색원',
  card: '컨셉·스킨 카드', pick: '카드 고르기(팀장)', make: '만들기', fix: '서버 캡처 보고 고치기', critique: '점검', merge: '마지막 다듬기',
  skin: '스킨 한 벌 만들기', skin_ad: '스킨 판정(한결)', skin_fix: '스킨 고치기', draft: '첫 화면 시안', revise: '품질 보완', finish: '마무리', delegated: '맡은 일', resume: '팀장 마무리',
};
const nameOf = (tag) => { const [t, seg] = String(tag || '').split('·'); return `${STAGE[t] || t || '(이름 없음 — v1.5.1 이전 기록)'}${seg ? ` ${seg.replace('seg', '')}구간` : ''}`; };

let rows = [];
try { rows = fs.readFileSync(PATHS.usageLog, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { console.log('data/usage.jsonl 이 없습니다.'); process.exit(0); }
const chains = new Map();
for (const r of rows) { if (!r.chainId || r.provider === 'gemini') continue; if (!chains.has(r.chainId)) chains.set(r.chainId, []); chains.get(r.chainId).push(r); }
const last = [...chains.entries()].sort((a, b) => String(a[1][0].ts).localeCompare(String(b[1][0].ts))).slice(-N);
const hm = (ts) => new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
const day = (ts) => new Date(ts).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' });
const out = ['# 요청별 단계 사용량', '', `만든 때: ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} · 단위: Pro 기준 %p (Max 5x 기준은 ÷5) · 기록 파일만 읽어 계산 (AI 사용 0)`, ''];
for (const [id, rs] of last) {
  const pp = (r) => ppOfUsage(r.model, r);
  const total = rs.reduce((n, r) => n + pp(r), 0);
  const five = rs.map((r) => r.rateLimit?.unifiedWindows?.five_hour?.utilization).filter((x) => x != null);
  out.push(`## ${day(rs[0].ts)} ${hm(rs[0].ts)}~${hm(rs[rs.length - 1].ts)} — 합계 약 ${total.toFixed(1)}%p (호출 ${rs.length}번)`);
  if (five.length > 1) out.push(`실제 5시간 사용량 기록: ${Math.round(five[0] * 100)}% → ${Math.round(five[five.length - 1] * 100)}% (그 계정의 플랜 기준)`);
  out.push('', '| 단계 | 팀원 | 모델 | 사용량 %p | 도구 | 그림 열기 | 실패한 도구 | 직접 캡처 |', '|---|---|---|---|---|---|---|---|');
  const groups = new Map();
  for (const r of rs) {
    const k = `${nameOf(r.tag)}|${r.memberName || r.memberId}|${String(r.model || '').replace('claude-', '').replace(/-\d.*$/, '')}`;
    const g = groups.get(k) || { pp: 0, tools: 0, img: 0, fail: 0, shots: 0, n: 0 };
    g.pp += pp(r); g.tools += r.toolCalls || 0; g.img += r.imgReads || 0; g.shots += r.shotCmds || 0; g.n += 1;
    g.fail += Object.values(r.toolFail || {}).reduce((a, b) => a + b, 0);
    groups.set(k, g);
  }
  for (const [k, g] of groups) { const [stage, who, model] = k.split('|'); out.push(`| ${stage}${g.n > 1 ? ` ×${g.n}` : ''} | ${who} | ${model} | ${g.pp.toFixed(1)} | ${g.tools} | ${g.img || ''} | ${g.fail || ''} | ${g.shots || ''} |`); }
  out.push('', `(요청 번호 ${id.slice(0, 8)})`, '');
}
const file = path.join(PATHS.data, '요청별_단계사용량.md');
fs.writeFileSync(file, out.join('\n'), 'utf8');
console.log(out.join('\n'));
console.log(`\n저장: ${file}`);
