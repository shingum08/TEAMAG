// 디자인 무작위 시드: 디자이너가 매번 같은 평균값 디자인을 내지 않도록,
// 작업마다 방향·레이아웃 원형·글꼴 짝·인터랙션·질감을 무작위로 골라 준다. 최근 것과는 겹치지 않게 한다.
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, ensureFolders } from './paths.mjs';

const HISTORY = path.join(PATHS.data, 'design_history.json');

const DIRECTIONS = [
  // 사용자가 원하는 다채롭고 컨셉이 분명한 방향을 늘리고, 반복되던 차분한 방향(소프트 미니멀·리드시트 페이퍼)은 뺐다
  '크롬 세일 포스터', '금박 초대장', '네온 나이트', '홀로그램 Y2K', '컬러 블록 팝', '레트로 팝 포스터', '스포츠 에너지 3D 타이포',
  '시즌 이벤트 장면', '다크 프리미엄', '네오 브루탈리즘', '미드센추리 그래픽', '아날로그 하드웨어', '따뜻한 커머스', '스위스 타이포',
];
const LAYOUTS = [
  '비대칭 7:5 분할 히어로 — 제목은 왼쪽 아래, 오른쪽은 큰 그래픽',
  '풀블리드 초대형 타이포 히어로 — 제목이 화면 너비의 70% 이상',
  '잡지 표지형 — 큰 표제·호수·목차가 표지처럼 배치',
  '에디토리얼 2단 칼럼 + 여백의 각주·번호',
  '벤토 그리드 — 크기가 다른 카드 6~8개',
  '스티키 스토리텔링 — 왼쪽 화면 고정, 오른쪽 단계 글이 스크롤',
  '분할 화면 — 왼쪽 고정 소개, 오른쪽만 스크롤',
  '가로 스크롤 갤러리 섹션을 중간에 하나',
  '세로 타임라인 흐름 — 굵은 선을 따라 내려가는 구성',
  '포스터 연작 — 섹션마다 한 장의 포스터처럼 큰 색면',
];
const FONT_PAIRS = [
  ['영문 Great Vibes 필기체 + Black Han Sans (제목, 겹쳐 쓰기)', 'Pretendard (본문)'],
  ['영문 Pinyon Script 필기체 + Do Hyeon (제목, 겹쳐 쓰기)', 'Pretendard (본문)'],
  ['Black Han Sans + 영문 Anton (제목, 3D 두께·크롬 효과용)', 'Pretendard (본문)'],
  ['Noto Serif KR 900 (제목)', 'Pretendard (본문)'],
  ['Black Han Sans (제목)', 'Pretendard (본문)'],
  ['Gowun Batang 700 (제목)', 'Pretendard (본문)'],
  ['Hahmlet 700 (제목)', 'Pretendard (본문)'],
  ['Nanum Myeongjo 800 + 영문 Fraunces 이탤릭 (제목)', 'Pretendard (본문)'],
  ['IBM Plex Sans KR 700 (제목)', 'IBM Plex Sans KR 400 + IBM Plex Mono 숫자 (본문)'],
  ['Do Hyeon + 영문 Bebas Neue (제목)', 'Pretendard (본문)'],
  ['Gothic A1 900 + 영문 Space Grotesk (제목)', 'Gothic A1 (본문)'],
  ['Song Myung (제목)', 'Noto Sans KR (본문)'],
  ['Orbit + 영문 Syne (제목)', 'Pretendard (본문)'],
  ['영문 Playfair Display + Noto Serif KR (제목)', 'Noto Sans KR (본문)'],
  ['영문 Instrument Serif + Gowun Batang (제목)', 'Pretendard (본문)'],
];
const INTERACTIONS = [
  '커서를 따라 빛나는 스포트라이트', '스크롤 순차 등장', '스크롤 진행 바', '고정 스토리텔링', '패럴랙스 도형', '자석 버튼',
  '3D 기울어지는 카드', '제목 한 글자씩 등장', '숫자 올라가기', '끝없이 흐르는 띠(마키)', '나만의 커서', '가로로 흐르는 섹션', '섹션별 배경색 전환',
];
const TEXTURES = [
  '그레인(필름 질감)', '손그림 SVG 밑줄·동그라미', '큰 번호 타이포(01·02)', '얇은 그리드 라인 배경', '대각선 섹션 경계',
  '스탬프·스티커 라벨', '세로 쓰기 라벨', '듀오톤 도형으로 사진 대체', '종이 접힌 자국·테이프', '점선 악보·오선 모티프',
];
const ACCENT_HUES = ['버밀리언', '코발트', '올리브', '머스터드', '버건디', '틸', '라일락', '라임', '코럴', '먹색 단색'];

const pick = (arr, avoid = []) => {
  const pool = arr.filter((x) => !avoid.includes(x));
  const list = pool.length ? pool : arr;
  return list[Math.floor(Math.random() * list.length)];
};
const pickN = (arr, n) => [...arr].sort(() => Math.random() - 0.5).slice(0, n);

function readHistory() {
  try {
    return JSON.parse(fs.readFileSync(HISTORY, 'utf8'));
  } catch {
    return [];
  }
}

export function newDesignSeed() {
  const hist = readHistory();
  const recent = (k) => hist.slice(-6).map((h) => h[k]);
  const seed = {
    direction: pick(DIRECTIONS, recent('direction')),
    layout: pick(LAYOUTS, recent('layout')),
    fonts: pick(FONT_PAIRS.map((f) => f.join(' + ')), recent('fonts')),
    interactions: pickN(INTERACTIONS, 2),
    texture: pick(TEXTURES, recent('texture')),
    accent: pick(ACCENT_HUES, recent('accent')),
    at: new Date().toISOString(),
  };
  try {
    ensureFolders();
    fs.writeFileSync(HISTORY, JSON.stringify([...hist, seed].slice(-30), null, 2), 'utf8');
  } catch {
    /* 기록 실패는 무시 */
  }
  return seed;
}

export function designSeedNote(mode = 'solo') {
  const s = newDesignSeed();
  return [
    '[이번 작업의 무작위 디자인 시드 — 평균값 디자인을 피하기 위한 출발점]',
    `- 방향: ${s.direction} (스타일_DNA.md 참고)`,
    `- 레이아웃 원형: ${s.layout}`,
    `- 글꼴 짝: ${s.fonts} — 반드시 <link>로 불러온다`,
    `- 강조색 계열: ${s.accent}`,
    `- 인터랙션: ${s.interactions.join(', ')} (인터랙션_레시피.md)`,
    `- 질감·디테일: ${s.texture}`,
    mode === 'jam'
      ? '이번은 디자인 잼이다: 너는 시안 1개만 만든다. 네 관점과 이 시드를 섞어, 다른 디자이너와 겹치지 않는 방향으로 간다. 브리프와 정면으로 어긋나는 항목만 바꾸고, 바꾼 이유를 적는다.'
      : '시안 3개 중 "차별화 방향"은 이 시드를 그대로 따른다. 나머지 두 방향도 레이아웃 원형이 서로 달라야 한다. 브리프와 정면으로 어긋나는 항목만 바꾸고, 바꾼 이유를 적는다.',
    '※ 이 시드는 홍보물(포스터·랜딩 첫 화면·카드뉴스 등)용이다. 매일 쓰는 앱·도구 화면(제품 UI)이면 이 시드를 쓰지 말고 library/design/제품UI_원칙.md를 따른다.',
  ].join('\n');
}

// ── v1.5 제품 UI용 시드 ── 앱·도구 화면은 포스터 시드를 쓰지 않는다. 대신 은유·화면 원형·밀도·서명 디테일을 무작위로 골라
// 컨셉 카드끼리 서로 다르게 출발하게 한다 (12/10 진단: 시드 없는 1명 제작 → 평균적인 AI 화면).
const UI_METAPHORS = [
  '스튜디오 하드웨어 — 랙·노브·LED처럼 만지는 장비', '리드시트 에디토리얼 — 종이·잉크·넓은 여백', '무대 조명 — 어둠 속 한 점의 빛',
  '아날로그 콘솔 — 미터·눈금·채널 스트립', '스위스 정밀 도구 — 그리드·큰 숫자·절제', '빈티지 레코드 슬리브 — 큰 색면·레이블',
  '연습 노트 — 손글씨 메모·형광펜·클립', '모던 오디오 앱 — 깊이·반투명 층·부드러운 빛',
];
const UI_LAYOUTS = [
  '왼쪽 레일 + 큰 작업 캔버스 + 오른쪽 속성 패널', '상단 명령 바 + 전체 폭 캔버스 + 하단 트랜스포트(재생 줄)',
  '캔버스 중심 + 떠 있는 도구 팔레트', '2단 — 왼쪽 목록, 오른쪽 작업 화면', '모바일 우선 카드 쌓기 + 아래에서 올라오는 시트',
];
const UI_TYPE = [
  'IBM Plex Sans KR (본문) + IBM Plex Mono (숫자·코드)', 'Noto Sans KR (본문) + JetBrains Mono (숫자)',
  'Gothic A1 (본문) + DM Mono (숫자)', 'Pretendard (본문) + Hahmlet 700 (제목만)', 'Noto Sans KR (본문) + Fraunces 이탤릭 (제목만)',
  'Gowun Dodum (본문) + Space Mono (숫자)',
];
const UI_SIGNATURE = [
  '재생 위치를 따라가는 빛', '노브·슬라이더의 촉감 있는 그림자', '템포·마디 숫자를 크게', '종이 질감 위 잉크', 'VU 미터 모양 진행 표시',
  '강조색 딱 하나만 쓰는 엄격함', '상태가 바뀔 때 짧은 기계적 움직임', '악보 칸 사이 얇은 금속 선',
];
const UI_DENSITY = ['여유 — 넓은 여백, 큰 글자', '표준', '촘촘 — 전문가 도구처럼 정보가 많다'];

export function newUiSeed() {
  const hist = readHistory();
  const recent = (k) => hist.slice(-6).map((h) => h[k]);
  const seed = {
    kind: 'ui',
    metaphor: pick(UI_METAPHORS, recent('metaphor')),
    layout: pick(UI_LAYOUTS, recent('layout')),
    fonts: pick(UI_TYPE, recent('fonts')),
    signature: pick(UI_SIGNATURE, recent('signature')),
    density: pick(UI_DENSITY),
    accent: pick(ACCENT_HUES, recent('accent')),
    at: new Date().toISOString(),
  };
  try {
    ensureFolders();
    fs.writeFileSync(HISTORY, JSON.stringify([...hist, seed].slice(-30), null, 2), 'utf8');
  } catch {
    /* 기록 실패는 무시 */
  }
  return seed;
}

// 컨셉 카드용 시드 글 (ui: 제품 UI, 그 밖: 홍보물)
export function conceptSeedNote(kind = 'ui') {
  if (kind === 'ui') {
    const s = newUiSeed();
    return [
      '[이번 컨셉의 무작위 시드 — 제품 UI용. 다른 디자이너와 다른 곳에서 출발하게 한다]',
      `- 은유: ${s.metaphor}`,
      `- 화면 원형: ${s.layout}`,
      `- 글꼴: ${s.fonts} (Google Fonts에서 <link>로)`,
      `- 밀도: ${s.density}`,
      `- 서명 디테일(기억에 남을 한 가지): ${s.signature}`,
      `- 강조색 계열: ${s.accent}`,
      '브리프·기존 브랜드와 정면으로 어긋나는 항목만 바꾸고, 바꾼 이유를 적는다.',
    ].join('\n');
  }
  const s = newDesignSeed();
  return [
    '[이번 컨셉의 무작위 시드 — 홍보물용]',
    `- 방향: ${s.direction}`,
    `- 레이아웃 원형: ${s.layout}`,
    `- 글꼴 짝: ${s.fonts}`,
    `- 강조색 계열: ${s.accent}`,
    `- 인터랙션: ${s.interactions.join(', ')}`,
    `- 질감·디테일: ${s.texture}`,
    '브리프와 정면으로 어긋나는 항목만 바꾸고, 바꾼 이유를 적는다.',
  ].join('\n');
}
