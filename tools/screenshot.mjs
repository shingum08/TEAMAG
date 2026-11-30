// 웹 페이지나 HTML 파일을 PNG로 찍는다 (디자이너가 자기 시안과 기존 화면을 "눈으로" 보게 하는 도구).
// PC에 있는 Edge 또는 Chrome을 화면 없이(headless) 실행해서 찍는다. 따로 설치할 것은 없다.
//
// 사용법: node tools/screenshot.mjs <주소 또는 HTML 파일> <저장할 PNG> [가로=1440] [세로=2400]
//   예) node tools/screenshot.mjs https://example.com work/shots/before_pc.png 1440 3000
//       node tools/screenshot.mjs outputs/시안.html work/shots/after_mobile.png 390 2400
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const [target, outArg, wArg, hArg] = process.argv.slice(2);
if (!target || !outArg) {
  console.error('사용법: node tools/screenshot.mjs <주소 또는 HTML 파일> <저장할 PNG> [가로] [세로]');
  process.exit(2);
}
const width = Math.min(Math.max(parseInt(wArg, 10) || 1440, 320), 2560);
const height = Math.min(Math.max(parseInt(hArg, 10) || 2400, 400), 8000);

function findBrowser() {
  const env = process.env.TEAMAG_BROWSER;
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    env,
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  return candidates.find((c) => {
    try {
      return fs.statSync(c).isFile();
    } catch {
      return false;
    }
  });
}

const browser = findBrowser();
if (!browser) {
  console.error('Edge나 Chrome을 찾지 못했습니다. TEAMAG_BROWSER 환경 변수에 브라우저 실행 파일 경로를 넣어 주세요.');
  process.exit(1);
}

const isUrl = /^https?:\/\//i.test(target);
let url = target;
if (!isUrl) {
  const file = path.resolve(target);
  if (!fs.existsSync(file)) {
    console.error(`파일이 없습니다: ${file}`);
    process.exit(1);
  }
  url = pathToFileURL(file).href;
}
const out = path.resolve(outArg);
fs.mkdirSync(path.dirname(out), { recursive: true });
const profile = fs.mkdtempSync(path.join(path.dirname(out), '.shot-profile-'));

const args = [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
  `--user-data-dir=${profile}`,
  `--window-size=${width},${height}`,
  '--virtual-time-budget=6000', // 웹폰트·이미지가 불러와질 시간을 준다
  `--screenshot=${out}`,
  url,
];
if (process.platform === 'linux') args.unshift('--no-sandbox');
let r = spawnSync(browser, args, { timeout: 60000, encoding: 'utf8' });
// 실시간 연결이 계속 열려 있는 페이지는 기다리기 설정 때문에 캡처가 안 될 수 있다 → 기다리기 없이 한 번 더
if (!fs.existsSync(out)) r = spawnSync(browser, args.filter((a) => !a.startsWith('--virtual-time-budget')), { timeout: 60000, encoding: 'utf8' });
try {
  fs.rmSync(profile, { recursive: true, force: true });
} catch {
  /* 임시 프로필 정리 실패는 무시 */
}
if (!fs.existsSync(out)) {
  console.error(`캡처에 실패했습니다. ${(r.stderr || r.error?.message || '').slice(0, 400)}`);
  process.exit(1);
}
console.log(`저장: ${out} (${width}x${height}) — Read 도구로 이 PNG를 열어 화면을 확인하세요.`);
