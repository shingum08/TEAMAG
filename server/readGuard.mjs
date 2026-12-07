// 큰 파일 통째로 읽기 막기 (사용량 절감)
// 팀원이 1MB짜리 소스를 Read로 통째로 읽으면, 그 뒤 도구를 쓸 때마다 그 내용을 다시 읽어 사용량이 크게 는다.
// (2026-12-07 솔로재즈 평가: 개발 팀원 한 명이 도구 64번 × 평균 11만 토큰 = 720만 토큰)
// → 100KB가 넘는 텍스트 파일은 Grep으로 위치를 찾고 offset/limit로 필요한 부분만 읽게 한다.
import fs from 'node:fs';
import path from 'node:path';

export const BIG_FILE_BYTES = 100 * 1024;
export const MAX_READ_LINES = 400;
export const MAX_READ_CHARS = 80_000; // 한 번에 읽는 양의 상한 (약 2만~3만 토큰)
const SKIP = /\.(png|jpe?g|gif|webp|bmp|ico|pdf|ipynb)$/i; // 이미지·PDF·노트북은 Read가 따로 처리한다

// 읽어도 되는지 판단 (테스트하기 쉽게 따로 둔다). 막아야 하면 이유 문장을, 괜찮으면 null을 돌려준다.
export function readVerdict(input, cwd) {
  const fp = input?.file_path;
  if (!fp || SKIP.test(fp)) return null;
  let size = 0;
  try {
    size = fs.statSync(path.resolve(cwd || process.cwd(), fp)).size;
  } catch {
    return null; // 없는 파일은 Read가 알아서 오류를 낸다
  }
  if (size <= BIG_FILE_BYTES) return null;
  const limit = Number(input.limit) || 0;
  const kb = Math.round(size / 1024);
  if (limit > 0 && limit <= MAX_READ_LINES) {
    // 줄이 아주 긴(압축된) 파일은 400줄도 클 수 있다 → 실제로 읽힐 글자 수로 한 번 더 본다 (Read는 한 줄을 2000자에서 자른다)
    try {
      const lines = fs.readFileSync(path.resolve(cwd || process.cwd(), fp), 'utf8').split('\n');
      const from = Math.max(0, (Number(input.offset) || 1) - 1);
      let chars = 0;
      let fit = 0;
      for (let i = from; i < Math.min(lines.length, from + limit); i++) {
        chars += Math.min(lines[i].length, 2000) + 8;
        if (chars <= MAX_READ_CHARS) fit++;
      }
      if (chars <= MAX_READ_CHARS) return null;
      return `이 범위는 줄이 매우 길어 약 ${Math.round(chars / 1000)}k자를 읽게 됩니다. limit을 ${Math.max(1, fit)} 이하로 줄이거나, Grep으로 정확한 줄을 찾은 뒤 그 근처만 읽으세요.`;
    } catch {
      return null;
    }
  }
  return [
    `이 파일은 ${kb}KB라 통째로 읽으면 이후 모든 단계에서 그 내용을 다시 읽게 되어 사용량이 크게 늘어납니다.`,
    `Grep으로 필요한 위치(줄 번호)를 먼저 찾고, Read에 offset과 limit(${MAX_READ_LINES}줄 이하)를 붙여 그 부분만 읽으세요.`,
    '같은 폴더나 work 폴더에 "목차_" 파일이 있으면 그것부터 보세요.',
  ].join(' ');
}

// Agent SDK hooks 옵션
export function readGuardHooks(cwd) {
  return {
    PreToolUse: [
      {
        matcher: 'Read',
        hooks: [
          async (input) => {
            const reason = readVerdict(input?.tool_input, input?.cwd || cwd);
            if (!reason) return {};
            return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
          },
        ],
      },
    ],
  };
}
