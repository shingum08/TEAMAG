// 프로젝트 안의 폴더 위치를 한곳에서 관리한다.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '..');
export const PATHS = {
  root: ROOT,
  config: path.join(ROOT, 'config', 'settings.json'),
  personas: path.join(ROOT, 'personas'),
  web: path.join(ROOT, 'web'),
  data: path.join(ROOT, 'data'),
  assets: path.join(ROOT, 'web'),
  logs: path.join(ROOT, 'logs'),
  workspace: path.join(ROOT, 'workspace'),
  usageLog: path.join(ROOT, 'data', 'usage.jsonl'),
};

// 실행에 필요한 폴더가 없으면 만든다.
export function ensureFolders() {
  for (const dir of [PATHS.data, PATHS.logs, PATHS.workspace]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function loadSettings() {
  const defaults = {
    port: 3939,
    openBrowserOnStart: true,
    plan: 'pro',
    appWindow: { enabled: true },
    proMode: { maxConcurrentMembers: 2 },
    chat: { maxAgentRunsPerRequest: 10, contextMessages: 30, contextChars: 16000 },
    usageAlerts: { weeklyPercent: [10, 50, 80], fiveHourPercent: [80] },
    defaultModels: { leader: 'opus', member: 'sonnet', router: 'haiku' },
  };
  try {
    const raw = fs.readFileSync(PATHS.config, 'utf8');
    return { ...defaults, ...JSON.parse(raw) };
  } catch (err) {
    console.warn(`[설정] config/settings.json을 읽지 못해 기본값을 씁니다: ${err.message}`);
    return defaults;
  }
}
