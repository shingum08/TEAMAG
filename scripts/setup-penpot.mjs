// Penpot(오픈소스 디자인 도구) 연결: MCP 서버 주소(키 포함)를 data/keys.json에 저장하고 연결을 확인한다.
// 주소 받는 법: design.penpot.app 가입(무료) → 오른쪽 위 계정 → Your account → Integrations → MCP Server → 켜기 → 키 만들기 → 서버 주소 복사
// (키는 한 번만 보입니다. 주소에 userToken= 으로 들어 있습니다.)
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { getDataKeys, saveDataKeys } = await import('../server/claude.mjs');
const keys = getDataKeys();
const rl = readline.createInterface({ input: stdin, output: stdout });
console.log('Team AG 디자이너가 Penpot에 직접 그릴 수 있게 연결합니다.\n');
console.log('1. https://design.penpot.app 에 가입하고 로그인합니다 (무료).');
console.log('2. 계정 메뉴 → Your account → Integrations → MCP Server 를 켭니다.');
console.log('   (이 메뉴가 없으면 이 계정에서는 MCP를 쓸 수 없습니다 — 화면을 Claude에게 보여 주세요)');
console.log('3. 키를 만들고, 키가 들어간 서버 주소(…/mcp/stream?userToken=…)를 복사합니다. 키는 한 번만 보입니다.\n');
console.log(`현재: ${keys.penpot ? `${String(keys.penpot).split('?')[0]} (키 있음)` : '없음'}`);
const ans = (await rl.question('서버 주소를 붙여넣고 Enter (그대로 두려면 Enter, 지우려면 -): ')).trim();
rl.close();
if (ans === '-') delete keys.penpot;
else if (ans) {
  if (!/^https?:\/\//.test(ans)) {
    console.log('\n주소는 https:// 로 시작해야 합니다. 다시 실행해 주세요.');
    process.exit(1);
  }
  keys.penpot = ans;
}
saveDataKeys(keys);
console.log('\n저장했습니다 (data\\keys.json). 이 파일은 GitHub에 올라가지 않습니다.');
if (keys.penpot) {
  console.log('\n연결을 확인합니다...');
  spawnSync(process.execPath, [path.join(here, 'mcp-test.mjs'), 'penpot'], { stdio: 'inherit' });
  console.log('\n쓸 때: Penpot에서 디자인 파일을 열고 MCP → Connect 를 누른 뒤, Team AG에 "Penpot으로 그려 줘"라고 요청하세요.');
}
