// 디자인 도구 연결 확인: node scripts/mcp-test.mjs canva | figma | penpot
// Team AG 팀원이 그 도구를 쓸 수 있는지만 본다 (아무것도 만들지 않는다).
import { ensureFolders } from '../server/paths.mjs';

ensureFolders();
const name = (process.argv[2] || 'canva').toLowerCase();
const LABEL = { canva: 'Canva', figma: 'Figma', penpot: 'Penpot', law: '법령·판례(법제처)', dart: 'DART 전자공시', kosis: 'KOSIS 통계' };
const BAT = { canva: '9_Canva_연결.bat', figma: '10_Figma_연결.bat', penpot: '18_Penpot_연결.bat', law: '11_데이터_연결.bat', dart: '11_데이터_연결.bat', kosis: '11_데이터_연결.bat' };
if (!LABEL[name]) {
  console.log('사용법: node scripts/mcp-test.mjs canva | figma | penpot | law | dart | kosis');
  process.exit(1);
}
let mod;
try {
  mod = await import('../server/claude.mjs');
} catch (err) {
  console.log('[실패] 구성요소를 불러오지 못했습니다. 2_설치.bat을 먼저 실행하세요.');
  console.log(err.message);
  process.exit(1);
}
const { ask, CANVA_MCP, FIGMA_MCP, penpotMcp, dataMcp, getMcpStatus } = mod;
const servers = name === 'canva' ? CANVA_MCP : name === 'figma' ? FIGMA_MCP : name === 'penpot' ? penpotMcp() : dataMcp([name]);
if (!Object.keys(servers).length) {
  console.log(`[건너뜀] ${LABEL[name]} 키가 없습니다.`);
  process.exit(0);
}
console.log(`${LABEL[name]} 연결을 확인하는 중입니다... (처음에는 구성요소를 내려받느라 1~2분 걸릴 수 있습니다)`);
try {
  await ask({
    systemPrompt: '너는 Team AG의 연결 확인 담당이다. 도구를 쓰지 말고 한 단어로만 답한다.',
    message: `mcp__${name}__ 로 시작하는 도구가 보이면 "있음", 없으면 "없음"이라고만 답하라.`,
    model: 'haiku',
    tools: ['Read'],
    maxTurns: 2,
    mcpServers: servers,
    canUseTool: async () => ({ behavior: 'deny', message: '연결 확인 중에는 도구를 쓰지 않습니다.' }),
    memberId: `${name}-test`,
    memberName: `${LABEL[name]} 연결 확인`,
    timeoutMs: 240000,
  });
} catch (err) {
  console.log(`[실패] Claude 호출 중 오류: ${err.message}`);
  process.exit(1);
}
const st = getMcpStatus()[name];
console.log('');
if (st && st.tools > 0 && st.status !== 'needs-auth' && st.status !== 'failed') {
  console.log(`[성공] ${LABEL[name]} 연결됨. 팀원이 쓸 수 있는 도구 ${st.tools}개`);
} else if (st?.status === 'needs-auth') {
  console.log(name === 'canva' || name === 'figma'
    ? `[로그인 필요] ${LABEL[name]} 로그인이 아직 안 되었습니다. ${BAT[name]}을 다시 실행해 /mcp 에서 ${name} 로그인을 마쳐 주세요.`
    : `[인증 실패] ${LABEL[name]} 키를 확인해 주세요. ${BAT[name]}을 다시 실행해 키를 다시 넣으면 됩니다.`);
} else {
  console.log(`[확인 필요] ${LABEL[name]} 상태: ${st ? `${st.status} (도구 ${st.tools}개)` : '정보 없음'}`);
  console.log('잠시 뒤 다시 실행해 보고, 계속 안 되면 이 화면을 Claude에게 알려주세요.');
}
