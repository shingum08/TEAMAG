// 사용자가 화면에서 바꾸는 설정 (data/prefs.json). config/settings.json과 달리 GitHub 업데이트와 충돌하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureFolders } from './paths.mjs';

const FILE = path.join(PATHS.data, 'prefs.json');
const DEFAULTS = {
  autoApprove: true, // 명령 실행·폴더 밖 접근을 묻지 않고 실행 (치명적인 명령은 항상 막음)
  pauseAtFiveHour: 85, // 5시간 사용량이 이 %를 넘으면 새 작업을 멈추고 묻는다 (0 = 끄기)
  designJamSize: 3, // 디자인 잼에 함께하는 디자이너 최대 인원 (0·1 = 끄기, 최대 3)
  designMode: 'maker', // v1.1 'maker' = 대표 디자이너 1명(Opus)이 끝까지 만들고 나머지는 캡처를 보고 점검 · 'team' = 예전 방식(아래 designJamMode)
  designJamMode: 'relay', // 'relay' = 하나의 시안을 함께 고쳐 가기, 'bakeoff' = 각자 시안 → 비평 → 통합
  leaderPreset: true, // v1.3 팀장은 Claude Code 기본 지침 위에 인격을 덧붙여 일한다 (끄면 예전처럼 인격 글만)
  penpotHandoff: true, // v1.6.3 Penpot 탭이 연결돼 있으면 다 만든 시안을 Penpot 파일에도 편집 가능한 레이어로 옮긴다
  canag: true, // v1.6.2 CanAG 디자인 카드(뼈대·분위기)를 컨셉 카드·스킨의 출발점으로 쓴다 (AI 사용 0, 결과물에 출처 표기)
  visualDrafts: true, // v1.6 제품 UI 시안: 카드마다 첫 화면 한 장을 실제로 그려 팀장이 그림을 보고 고른다
  skinStudio: true, // v1.5.1 요청에 '스킨·테마'가 있으면 컨셉 카드 3장을 하나만 고르지 않고 스킨 3벌로 모두 만들어 스킨마다 찍는다
  reviewThenMake: true, // v1.4 디자인 '개선' 요청 + 첨부면: 검토 전에 서버가 지금 화면을 찍고, 검토 뒤 디자이너 1명이 시안까지 만든다
  roomMemory: true, // v1.3 방 기억(📌): 중요한 결정·선호를 방 기억 파일에 모아 모든 팀원이 매번 읽는다
  visualCheck: true, // v1.1 디자이너가 HTML을 내면 서버가 PC·모바일로 열어 캡처·수치 점검(대비·넘침·잘린 글자·작은 단추) → 디자이너가 보고 한 번 고침
  designRelayRounds: 2, // 함께 만들기 라운드 수 1~3 (고칠 것이 없으면 일찍 끝난다)
  designRelayAdvisers: 2, // 라운드마다 코멘트하는 조언자 수 1~2
  designRelayOwnerGate: true, // 방향 스펙이 나오면 사용자에게 고르게 할지 (끄면 팀장이 고른다). 기본 켬: 사용자 취향이 최종안에서 빠지던 문제
  leaderModel: 'opus', // 팀장 모델 (팀의 중심)
  leaderEffort: 'high', // 팀장 노력
  memberOpus: true, // 팀원 1명까지 Opus 허용. 예산이 %p 단위라 Opus 팀원은 같은 예산에서 덜 읽는다. 끄면 팀원은 Sonnet 이하
  explorer: false, // 팀원별 탐색원 (기본 끔: 구독 사용량은 모델보다 읽는 양에 비례해, 탐색원 5명이 각자 읽으면 오히려 두 배가 됐다)
  requestBudgetPct: 25, // 요청 하나에 쓸 5시간 사용량 예산(%p, Pro 기준 · v1.1 Max 플랜은 2배까지). 팀원별로 나누고 80%에 마무리 안내, 다 쓰면 조사 중단
  testMode: false, // 테스트 모드: 축소 재료, 팀원 2명까지, 예산 testBudgetPct, 팀원별 사용량 보고
  testBudgetPct: 8,
  topicShare: true, // 새 요청을 모든 팀원이 보고 짧게 판단만 남긴다 (가벼운 모델)
  topicModel: 'haiku', // 토픽 공유에 쓰는 모델
  crossComments: true, // 결과를 낸 팀원이 2명 이상이면 서로 @댓글을 남기고 반영한다
  customerPanel: true, // 마케팅·콘텐츠 결과물에 가상 고객 3명의 반응을 붙인다 (Haiku 1회, 사전 거르기용)
  qualityGate: true, // 리서치·기획·마케팅·콘텐츠·BM 결과물을 점검표와 숫자 검증으로 검사하고, 크게 빠지면 한 번 고치게 한다
  canva: true, // Canva 능력이 있는 팀원에게 Canva 도구를 붙인다 (9_Canva_연결.bat으로 로그인 필요)
  figma: true,
  penpot: true, // v1.5 Penpot(오픈소스 디자인 도구) — 18_Penpot_연결.bat으로 주소(키)를 넣었을 때만 디자이너에게 붙는다 // Figma 능력이 있는 팀원에게 Figma 도구를 붙인다 (10_Figma_연결.bat으로 로그인 필요)
  markitdown: true, // 문서 첨부(PDF·Word·Excel·PPT)를 Markdown으로 바꿔 팀원에게 준다 (MarkItDown, 16_문서도구_설치.bat)
  codeMap: true, // zip 검토 때 파일별 함수 구조(코드 지도)를 자료 묶음에 붙인다
  aiProvider: 'claude', // 'claude' = 이 PC의 Claude 로그인 또는 Claude API 키, 'gemini' = 무료 체험판 (Gemini 무료 등급만, 유료 호출 잠금)
};
// 무료 체험판: 도구 없이 글로만 일하고, 호출 횟수를 아끼려고 여럿이 함께 하는 기능(토픽 공유·상호 댓글·디자인 잼·Canva·Figma)은 끈다
export const freeMode = () => getPrefs().aiProvider === 'gemini';
let cache = null;

export function getPrefs() {
  if (!cache) {
    try {
      cache = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
    } catch {
      cache = { ...DEFAULTS };
    }
  }
  return cache;
}

export function setPrefs(patch = {}) {
  const next = { ...getPrefs() };
  if (typeof patch.autoApprove === 'boolean') next.autoApprove = patch.autoApprove;
  if (patch.pauseAtFiveHour !== undefined) {
    const n = Math.round(Number(patch.pauseAtFiveHour));
    if (Number.isFinite(n) && n >= 0 && n <= 100) next.pauseAtFiveHour = n;
  }
  if (patch.designJamSize !== undefined) {
    const n = Math.round(Number(patch.designJamSize));
    if (Number.isFinite(n) && n >= 0 && n <= 3) next.designJamSize = n;
  }
  if (['relay', 'bakeoff'].includes(patch.designJamMode)) next.designJamMode = patch.designJamMode;
  if (['maker', 'team'].includes(patch.designMode)) next.designMode = patch.designMode;
  for (const [key, lo, hi] of [['designRelayRounds', 1, 3], ['designRelayAdvisers', 1, 2], ['requestBudgetPct', 3, 100], ['testBudgetPct', 2, 50]]) {
    if (patch[key] === undefined) continue;
    const n = Math.round(Number(patch[key]));
    if (Number.isFinite(n) && n >= lo && n <= hi) next[key] = n;
  }
  if (typeof patch.designRelayOwnerGate === 'boolean') next.designRelayOwnerGate = patch.designRelayOwnerGate;
  if (['claude', 'gemini'].includes(patch.aiProvider)) next.aiProvider = patch.aiProvider;
  for (const k of ['markitdown', 'codeMap']) if (typeof patch[k] === 'boolean') next[k] = patch[k];
  if (['opus', 'sonnet', 'fable'].includes(patch.leaderModel)) next.leaderModel = patch.leaderModel;
  if (['low', 'medium', 'high', 'xhigh', 'max'].includes(patch.leaderEffort)) next.leaderEffort = patch.leaderEffort;
  if (['haiku', 'sonnet'].includes(patch.topicModel)) next.topicModel = patch.topicModel;
  for (const key of ['topicShare', 'crossComments', 'qualityGate', 'customerPanel', 'canva', 'figma', 'penpot', 'memberOpus', 'explorer', 'testMode', 'visualCheck', 'leaderPreset', 'roomMemory', 'reviewThenMake', 'skinStudio', 'visualDrafts', 'canag', 'penpotHandoff']) if (typeof patch[key] === 'boolean') next[key] = patch[key];
  ensureFolders();
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2), 'utf8');
  cache = next;
  return next;
}
