// 콘솔 출력을 logs/server.log 에도 남긴다 (창 없이 실행해도 문제를 추적할 수 있게).
// 2MB가 넘으면 server.old.log 로 넘기고 새로 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';
import { PATHS } from './paths.mjs';

const FILE = path.join(PATHS.logs, 'server.log');
const OLD = path.join(PATHS.logs, 'server.old.log');
const LIMIT = 2 * 1024 * 1024;

function write(level, args) {
  try {
    fs.mkdirSync(PATHS.logs, { recursive: true });
    try {
      if (fs.statSync(FILE).size > LIMIT) fs.renameSync(FILE, OLD);
    } catch {
      /* 파일이 아직 없음 */
    }
    fs.appendFileSync(FILE, `${new Date().toISOString()} ${level} ${format(...args)}\n`, 'utf8');
  } catch {
    /* 기록 실패는 무시 */
  }
}

for (const [name, level] of [['log', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR']]) {
  const orig = console[name].bind(console);
  console[name] = (...args) => {
    write(level, args);
    orig(...args);
  };
}
process.on('uncaughtException', (err) => {
  console.error('[처리 안 된 오류]', err?.stack || err);
  process.exit(1);
});
process.on('unhandledRejection', (err) => console.error('[처리 안 된 거부]', err?.stack || err));
