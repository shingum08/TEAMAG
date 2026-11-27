// 팀원이 위험할 수 있는 작업(명령 실행, 작업 폴더 밖 파일 접근 등)을 하려 할 때
// 사용자 승인을 기다리는 대기열.
import { randomUUID } from 'node:crypto';

const pending = new Map();
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const listeners = new Set();

// 승인 대기열이 바뀔 때 알림을 받는다 (화면 갱신용)
export function onApprovalsChange(fn) {
  listeners.add(fn);
}
function changed() {
  for (const fn of listeners) {
    try {
      fn(listApprovals());
    } catch {
      /* 무시 */
    }
  }
}

function clip(text, n) {
  const s = String(text ?? '');
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

// 화면에 보여줄 한 줄 요약과 세부 내용
export function describeToolCall(toolName, input = {}) {
  switch (toolName) {
    case 'Bash':
      return { summary: '명령 실행', detail: clip(input.command, 1200), note: input.description || '' };
    case 'Write':
      return { summary: '파일 쓰기 (작업 폴더 밖)', detail: input.file_path || '', note: clip(input.content, 400) };
    case 'Edit':
    case 'MultiEdit':
      return { summary: '파일 수정 (작업 폴더 밖)', detail: input.file_path || '', note: '' };
    case 'Read':
      return { summary: '파일 읽기 (작업 폴더 밖)', detail: input.file_path || '', note: '' };
    case 'Glob':
    case 'Grep':
      return { summary: '파일 찾기 (작업 폴더 밖)', detail: input.path || '', note: input.pattern || '' };
    default:
      return { summary: toolName, detail: clip(JSON.stringify(input), 800), note: '' };
  }
}

export function requestApproval({ jobId, roomId, memberId, memberName, toolName, input, signal, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const id = randomUUID();
    let timer = null;
    const finish = (allow, message) => {
      if (!pending.has(id)) return;
      pending.delete(id);
      clearTimeout(timer);
      resolve({ allow, message });
      changed();
    };
    timer = setTimeout(
      () => finish(false, `${Math.round(timeoutMs / 60000)}분 동안 사용자 승인이 없어 실행하지 않았습니다.`),
      timeoutMs,
    );
    if (signal) {
      if (signal.aborted) return finish(false, '작업이 중단되었습니다.');
      signal.addEventListener('abort', () => finish(false, '작업이 중단되었습니다.'), { once: true });
    }
    pending.set(id, {
      id,
      jobId,
      roomId,
      memberId,
      memberName,
      toolName,
      ...describeToolCall(toolName, input),
      createdAt: new Date().toISOString(),
      finish,
    });
    changed();
  });
}

export function listApprovals() {
  return [...pending.values()].map(({ finish, ...rest }) => rest);
}

export function decideApproval(id, allow) {
  const entry = pending.get(id);
  if (!entry) return false;
  entry.finish(
    Boolean(allow),
    allow ? undefined : '사용자가 이 작업을 거부했습니다. 다른 방법을 찾거나 사용자에게 어떻게 할지 물어보세요.',
  );
  return true;
}

// 작업이 끝나거나 실패하면 그 작업의 남은 승인 요청을 정리한다.
export function cancelApprovalsForJob(jobId) {
  for (const entry of pending.values()) {
    if (entry.jobId === jobId) entry.finish(false, '작업이 끝나 승인 요청을 닫았습니다.');
  }
}
