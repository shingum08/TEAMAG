// 공공 데이터 키 입력: 법제처(법령·판례) / DART(전자공시) / KOSIS(통계). Enter만 누르면 기존 값을 유지한다.
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { getDataKeys, saveDataKeys } = await import('../server/claude.mjs');
const keys = getDataKeys();
const rl = readline.createInterface({ input: stdin, output: stdout });
const mask = (v) => (v ? `${String(v).slice(0, 3)}***` : '없음');

const ITEMS = [
  ['law', '법제처 국가법령정보 공동활용 OC (open.law.go.kr 가입 → OPEN API 신청. 보통 가입한 이메일의 @ 앞부분)'],
  ['dart', 'DART 인증키 (opendart.fss.or.kr → 인증키 신청, 무료·즉시 발급)'],
  ['kosis', 'KOSIS 인증키 (kosis.kr 공유서비스 → OpenAPI 활용신청, 무료)'],
];
console.log('Team AG 공공 데이터 연결');
console.log('각 키를 붙여넣고 Enter. 키가 없거나 그대로 두려면 그냥 Enter. 지우려면 - 입력.\n');
for (const [id, label] of ITEMS) {
  const ans = (await rl.question(`${label}\n  현재: ${mask(keys[id])} → `)).trim();
  if (ans === '-') delete keys[id];
  else if (ans) keys[id] = ans;
  console.log('');
}
rl.close();
saveDataKeys(keys);
console.log('저장했습니다 (data\\keys.json). 이 파일은 GitHub에 올라가지 않습니다.\n');
for (const [id] of ITEMS) {
  if (!keys[id]) continue;
  spawnSync(process.execPath, [path.join(here, 'mcp-test.mjs'), id], { stdio: 'inherit' });
  console.log('');
}
