// 읽기 양 조절 (사용량 절감)
// 한 번 읽은 내용은 그 뒤 모든 단계에서 다시 읽힌다. 그래서 "얼마나 많이 읽었나"가 사용량을 정한다.
// 1차(통째 읽기 차단)만으로는 부족했다: 2026-12-07 재실행에서 팀원들이 8만 자씩 나눠 읽어 총량이 그대로였다.
// → ① 큰 파일 통째 읽기 막기 ② 한 번에 읽는 양 2.4만 자로 자르기 ③ 한 작업에서 큰 파일 읽기 총량 제한
//   ④ Grep 내용 출력은 50줄까지. 자기가 이번 작업에서 쓴 파일은 제한하지 않는다.
import fs from 'node:fs';
import path from 'node:path';

export const BIG_FILE_BYTES = 100 * 1024; // 이보다 크면 통째로 못 읽는다
export const COUNT_FILE_BYTES = 30 * 1024; // 이보다 큰 파일 읽기는 총량에 센다
export const MAX_READ_LINES = 400;
export const MAX_READ_CHARS = 24_000; // 한 번에 읽는 양 (약 6~8천 토큰)
export const READ_BUDGET_CHARS = 200_000; // 한 작업에서 큰 파일을 읽는 총량 (약 5~6만 토큰)
export const GREP_HEAD_LIMIT = 50;
const SKIP = /\.(png|jpe?g|gif|webp|bmp|ico|pdf|ipynb)$/i; // 이미지·PDF·노트북은 Read가 따로 처리한다

// 읽을 범위의 실제 글자 수 (Read는 한 줄을 2000자에서 자른다)
function rangeChars(lines, offset, limit) {
  const from = Math.max(0, (Number(offset) || 1) - 1);
  const to = Math.min(lines.length, from + (Number(limit) || 2000));
  let chars = 0;
  let fit = 0;
  for (let i = from; i < to; i++) {
    chars += Math.min(lines[i].length, 2000) + 8;
    if (chars <= MAX_READ_CHARS) fit++;
  }
  return { chars, fit: Math.max(1, fit) };
}

// 한 번의 ask 호출 동안 쓰는 판정기. 결과: null(그대로) | {deny: 이유} | {update: 바뀐 입력, note}
export function makeReadGuard(cwd, { budget = READ_BUDGET_CHARS } = {}) {
  let used = 0;
  const mine = new Set(); // 이번 작업에서 쓴 파일
  const abs = (fp, dir) => path.resolve(dir || cwd || process.cwd(), fp);
  return {
    get used() { return used; },
    wrote(input, dir) { if (input?.file_path) mine.add(abs(input.file_path, dir)); },
    grep(input) {
      if (!input || input.output_mode !== 'content' || input.head_limit) return null;
      return { update: { ...input, head_limit: GREP_HEAD_LIMIT } };
    },
    read(input, dir) {
      const fp = input?.file_path;
      if (!fp || SKIP.test(fp)) return null;
      const full = abs(fp, dir);
      if (mine.has(full)) return null;
      let size = 0;
      try { size = fs.statSync(full).size; } catch { return null; }
      if (size <= COUNT_FILE_BYTES) return null;
      const kb = Math.round(size / 1024);
      if (size > BIG_FILE_BYTES && !(Number(input.limit) > 0)) {
        return { deny: `이 파일은 ${kb}KB라 통째로 읽을 수 없습니다. Grep으로 필요한 줄을 찾고 Read에 offset·limit을 붙여 그 부분만 읽으세요. work 폴더에 "목차_" 파일이 있으면 그것부터 보세요.` };
      }
      if (used >= budget) {
        return { deny: `이번 작업에서 큰 파일은 이미 충분히 읽었습니다(약 ${Math.round(used / 1000)}k자). 지금까지 읽은 내용, 목차, 팀원 정리 문서로 작성하세요. 근거 위치 확인이 꼭 필요하면 Grep(줄 번호 표시)으로만 확인하세요.` };
      }
      let lines;
      try { lines = fs.readFileSync(full, 'utf8').split('\n'); } catch { return null; }
      const limit = Math.min(Number(input.limit) || lines.length, MAX_READ_LINES);
      const r = rangeChars(lines, input.offset, limit);
      const take = r.chars > MAX_READ_CHARS ? r.fit : limit;
      used += Math.min(r.chars, MAX_READ_CHARS);
      if (take !== Number(input.limit)) return { update: { ...input, limit: take } };
      return null;
    },
  };
}

// Agent SDK hooks 옵션 (PreToolUse). 막을 땐 deny, 줄일 땐 입력만 바꾼다 (막으면 한 단계가 헛돌아 오히려 비싸다)
export function readGuardHooks(cwd, opts = {}) {
  const g = makeReadGuard(cwd, opts);
  const out = (v) => {
    if (!v) return {};
    if (v.deny) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: v.deny } };
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: v.update } }; // 허락 여부는 평소 규칙 그대로
  };
  return {
    PreToolUse: [
      { matcher: 'Read', hooks: [async (input) => out(g.read(input?.tool_input, input?.cwd))] },
      { matcher: 'Grep', hooks: [async (input) => out(g.grep(input?.tool_input))] },
      { matcher: 'Write|Edit|MultiEdit', hooks: [async (input) => { g.wrote(input?.tool_input, input?.cwd); return {}; }] },
    ],
  };
}

// 예전 이름 (테스트·다른 모듈 호환)
export function readVerdict(input, cwd) {
  const v = makeReadGuard(cwd).read(input, cwd);
  return v?.deny || null;
}
