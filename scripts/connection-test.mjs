// Claude 연결 테스트: 내 Claude 구독 로그인으로 Agent SDK가 동작하는지 확인한다.
// 가장 가벼운 모델(haiku)로 한 문장만 받으므로 사용량은 아주 적다.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureFolders } from '../server/paths.mjs';

ensureFolders();
const reportFile = path.join(PATHS.logs, '연결테스트결과.txt');
const lines = [];
const log = (s = '') => {
  console.log(s);
  lines.push(s);
};
const save = () => fs.writeFileSync(reportFile, lines.join('\r\n') + '\r\n', 'utf8');

log('Team AG 연결 테스트');
log(`시각: ${new Date().toLocaleString('ko-KR')}`);
log(`Node.js: ${process.version}`);
log('');

if (process.env.ANTHROPIC_API_KEY) {
  log('[주의] ANTHROPIC_API_KEY 환경 변수가 있습니다. 이 경우 구독이 아닌 API 사용량으로 과금됩니다.');
  log('       구독으로 쓰려면 이 환경 변수를 지우고 다시 실행하세요.');
  log('');
}

let ask;
try {
  ({ ask } = await import('../server/claude.mjs'));
} catch (err) {
  log('[실패] Claude Agent SDK를 불러오지 못했습니다. 2_설치.bat을 먼저 실행하세요.');
  log(`원문: ${err.message}`);
  save();
  process.exit(1);
}

log('Claude에게 짧은 인사를 요청하는 중입니다... (보통 수십 초 안에 끝납니다)');
try {
  const reply = await ask({
    systemPrompt: '너는 Team AG의 연결 테스트 담당이다. 한국어로 한 문장만 답한다.',
    message: '연결 테스트입니다. Team AG 팀원으로서 한 문장으로 인사해 주세요.',
    model: 'haiku',
    memberId: 'connection-test',
    memberName: '연결 테스트',
    timeoutMs: 120000,
  });
  log('');
  log('[성공] Claude와 연결되었습니다.');
  log(`답변: ${reply.text}`);
  log(`모델: ${reply.model}`);
  log(`걸린 시간: ${(reply.durationMs / 1000).toFixed(1)}초`);
  log(`토큰: 입력 ${reply.usage.inputTokens}, 출력 ${reply.usage.outputTokens}, 캐시 읽기 ${reply.usage.cacheReadTokens}`);
  log(`API 환산 비용(참고용, 구독이면 실제 청구 아님): $${reply.costUsd}`);
  log(`인증 출처: ${reply.apiKeySource ?? '정보 없음'}`);
  log(`Claude Code 버전: ${reply.claudeCodeVersion ?? '정보 없음'}`);
  log('');
  log('구독 사용량 정보 (사용량 알림 보정용 원본 값):');
  log(reply.rateLimit ? JSON.stringify(reply.rateLimit, null, 2) : '이번 응답에는 사용량 정보가 없었습니다.');
  save();
  log('');
  log(`결과를 저장했습니다: ${reportFile}`);
} catch (err) {
  const msg = String(err?.message || err);
  log('');
  log('[실패] Claude와 연결하지 못했습니다.');
  log(`원문: ${msg}`);
  log('');
  log('확인할 것:');
  log('  1. 새 터미널(PowerShell)에서 claude 를 실행해 Pro 계정으로 로그인했는지');
  log('  2. 로그인 후 claude 창에서 /exit 로 빠져나온 뒤 이 테스트를 다시 실행했는지');
  log('  3. 인터넷 연결과 회사 방화벽/프록시');
  save();
  process.exit(1);
}
