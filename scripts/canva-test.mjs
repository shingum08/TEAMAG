// Canva 연결 확인: Team AG 팀원이 Canva 도구를 쓸 수 있는지 본다 (Canva에는 아무것도 만들지 않는다).
import { PATHS, ensureFolders } from '../server/paths.mjs';

ensureFolders();
void PATHS;
let mod;
try {
  mod = await import('../server/claude.mjs');
} catch (err) {
  console.log('[실패] 구성요소를 불러오지 못했습니다. 2_설치.bat을 먼저 실행하세요.');
  console.log(err.message);
  process.exit(1);
}
const { ask, CANVA_MCP, getMcpStatus } = mod;
console.log('Canva 연결을 확인하는 중입니다... (수십 초 걸릴 수 있습니다)');
try {
  await ask({
    systemPrompt: '너는 Team AG의 연결 확인 담당이다. 도구를 쓰지 말고 한 단어로만 답한다.',
    message: 'mcp__canva__ 로 시작하는 도구가 보이면 "있음", 없으면 "없음"이라고만 답하라.',
    model: 'haiku',
    tools: ['Read'],
    maxTurns: 2,
    mcpServers: CANVA_MCP,
    canUseTool: async () => ({ behavior: 'deny', message: '연결 확인 중에는 도구를 쓰지 않습니다.' }),
    memberId: 'canva-test',
    memberName: 'Canva 연결 확인',
    timeoutMs: 120000,
  });
} catch (err) {
  console.log(`[실패] Claude 호출 중 오류: ${err.message}`);
  process.exit(1);
}
const st = getMcpStatus().canva;
console.log('');
if (st && st.tools > 0 && st.status !== 'needs-auth' && st.status !== 'failed') {
  console.log(`[성공] Canva가 연결되었습니다. 디자이너가 쓸 수 있는 Canva 도구 ${st.tools}개`);
} else if (st?.status === 'needs-auth') {
  console.log('[로그인 필요] Canva 로그인이 아직 안 되었습니다. 9_Canva_연결.bat을 다시 실행해 /mcp 에서 canva 로그인을 마쳐 주세요.');
} else {
  console.log(`[확인 필요] Canva 상태: ${st ? `${st.status} (도구 ${st.tools}개)` : '정보 없음'}`);
  console.log('잠시 뒤 다시 실행해 보고, 계속 안 되면 이 화면을 Claude에게 알려주세요.');
}
