# 디자인 스타일 DNA (디자이너 참고 라이브러리)

브리프에 맞는 방향을 여기서 고른다. 그대로 베끼지 말고 규칙만 가져온다.
시안은 보통 3개 방향으로 낸다: ① 수요가 많고 안전한 방향 ② 차별화 방향 ③ 브리프 맞춤 방향.
각 방향은 아래 항목(팔레트, 글꼴, 레이아웃, 하지 말 것)을 명시하고 시안에 그대로 지킨다.

---

## 0. 글꼴 불러오기 (반드시 지킬 것)

**불러오지 않은 글꼴 이름을 CSS에 쓰지 않는다.** Windows에서는 불러오지 않은 글꼴이 '맑은 고딕'으로 바뀌어 디자인이 무너진다.
`<head>`에 아래처럼 링크를 넣고, `font-family` 맨 앞에 그 글꼴을 쓴다. 기존 사이트가 있으면 그 사이트가 쓰는 글꼴을 먼저 확인하고, 그보다 나빠지지 않게 고른다.

- Pretendard (가장 무난한 한글 본문, 가변 굵기)
  `<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">`
  → `font-family: "Pretendard Variable", Pretendard, sans-serif;`
- Google Fonts 한글: Noto Sans KR, Noto Serif KR, IBM Plex Sans KR, Gothic A1, Gowun Dodum, Gowun Batang, Nanum Myeongjo, Hahmlet, Black Han Sans, Do Hyeon, Gaegu, Song Myung, Orbit
  `<link href="https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@400;700&display=swap" rel="stylesheet">`
- Google Fonts 영문 제목용: Fraunces, Playfair Display, DM Serif Display, Instrument Serif, Space Grotesk, Inter, Bebas Neue, Archivo, Syne, Manrope
- 짝 맞추기: 제목 1개 + 본문 1개(최대 2종, 쓰려면 확실히 다른 두 글꼴). 한글 본문은 15~18px, 줄 간격 1.6~1.75, `word-break: keep-all`. 한 줄은 한글 40자 안팎. 세리프 본문은 줄 간격을 조금 더 준다.
- Pretendard·Inter·Noto Sans처럼 어디에나 쓰는 글꼴은 '기본값'이다. 본문에는 괜찮지만, 제목 글꼴은 이 브리프에 맞는 이유를 한 줄로 말할 수 있는 것으로 고른다. 제목에서는 글자 자체(크기·굵기·자간·배치)가 디자인의 일부가 되게 한다.

## 0-1. 모든 시안의 공통 점검표

- 위계: 한 화면에 가장 눈에 띄는 것은 하나. 제목/본문 크기 비 1.8배 이상.
- 대비: 본문 4.5:1 이상, 큰 글자 3:1 이상. 강조색을 본문 글자색으로 쓰지 않는다.
- 간격: 4·8px 배수. 섹션 위아래 여백은 데스크톱 80~120px, 모바일 56~72px.
- 정렬: 왼쪽 정렬 기본, 가운데 정렬은 짧은 문구만. 그리드 열 수를 섞지 않는다.
- 터치: 버튼·링크 높이 44px 이상. 모바일 하단 고정 CTA는 하나만.
- 실제 화면처럼: 플레이스홀더 대신 실제 문구, 실제 숫자. 이미지가 없으면 CSS 도형·그라디언트로 분위기를 만든다.

---

## 1. 에디토리얼 세리프 (Editorial)
- 어울리는 곳: 브랜드 스토리, 음악·문화, 프리미엄 서비스 소개
- 팔레트: 종이 #F6F1E8 · 잉크 #1C1B19 · 포인트 1색(버건디 #7A1F2B 또는 딥그린 #1F4D3A)
- 글꼴: 제목 Noto Serif KR / Nanum Myeongjo + 영문 Fraunces 이탤릭, 본문 Pretendard
- 레이아웃: 큰 세리프 제목, 넓은 여백, 12열 그리드에서 7:5 비대칭, 가는 구분선, 번호 매긴 챕터
- 하지 말 것: 둥근 카드 남발, 그라디언트 버튼

## 2. 다크 프리미엄 (Dark Luxe)
- 어울리는 곳: 재즈·바·고가 제품, 야간 사용 앱
- 팔레트: 차콜 #111214 · 표면 #1A1C20 · 크림 #EDE6D6 · 금 #C9A45C(강조 전용)
- 글꼴: 제목 Playfair Display / Noto Serif KR, 본문 Pretendard
- 레이아웃: 어두운 넓은 면, 사진·질감 위 큰 제목, 금색은 CTA와 선택 상태에만
- 하지 말 것: 금색 테두리 남발, 네온

## 3. 벤토 그리드 (Bento)
- 어울리는 곳: 기능이 많은 앱·SaaS 소개, 대시보드형 소개
- 팔레트: 밝은 회색 #F3F4F6 · 흰 카드 · 진한 글자 #0B0B0F · 포인트 1색
- 글꼴: Pretendard 또는 Inter + Pretendard
- 레이아웃: 크기가 다른 카드 6~9개 격자, 카드마다 한 기능 + 미니 화면, 둥근 모서리 20~28px
- 하지 말 것: 모든 카드를 같은 크기로

## 4. 스위스 타이포 (Swiss / International)
- 어울리는 곳: 정보가 많은 소개, 교육·도구, 보고서형 페이지
- 팔레트: 흰색 · 검정 · 빨강 #E30613 또는 파랑 #0047FF 한 가지
- 글꼴: 제목 Archivo / Space Grotesk 굵게, 본문 Pretendard
- 레이아웃: 엄격한 격자, 큰 숫자·번호, 왼쪽 정렬, 굵은 가로선
- 하지 말 것: 그림자, 그라디언트

## 5. 소프트 미니멀 (Soft Minimal)
- 어울리는 곳: 웰니스, 생활 앱, 초보자 대상 서비스
- 팔레트: 오프화이트 #FAFAF7 · 세이지 #A3B18A 또는 라벤더 #B8B5FF · 회갈 글자 #2E2E2A
- 글꼴: Pretendard (굵기 차이로 위계), 제목에 Gowun Batang 가능
- 레이아웃: 큰 둥근 카드, 부드러운 그림자, 일러스트 대신 큰 도형
- 하지 말 것: 채도 높은 색, 빽빽한 텍스트

## 6. 미드센추리 그래픽 (Mid-century / Record sleeve)
- 어울리는 곳: 재즈·레트로, 강한 첫인상이 필요한 랜딩
- 팔레트: 종이 #F1EADB · 코발트 #1E4FA3 · 머스터드 #E3A92B · 토마토 #D4502A · 잉크 #151515
- 글꼴: 제목 Black Han Sans + Bebas Neue, 본문 Pretendard
- 레이아웃: 큰 색면, 원·반원 도형, 각진 버튼, 굵은 테두리 2px
- 하지 말 것: 큰 색면을 한 화면에 둘 이상

## 7. 리드시트 페이퍼 (Hand-noted paper)
- 어울리는 곳: 음악 교육, 노트·학습 앱, 손맛 있는 브랜드
- 팔레트: 종이 #F6EFDF · 잉크 #1F1B16 · 빨간 연필 #B93A26 · 파란 연필 #2F5D8C
- 글꼴: 제목·숫자 Gaegu, 본문 Gowun Dodum
- 레이아웃: 오선·괘선 배경, 손으로 그린 테두리, 연필 동그라미로 선택 표시
- 하지 말 것: 손글씨체를 본문에

## 8. 모노 정밀 도구 (Precision mono)
- 어울리는 곳: 개발 도구, 측정·분석, 숫자가 주인공인 화면
- 팔레트: #E9E7E2 · 흰 패널 · #111 · 신호 주황 #FF5B1F
- 글꼴: Space Mono / IBM Plex Mono(숫자·라벨) + Pretendard
- 레이아웃: 헤어라인 격자, 번호 붙인 모듈, 큰 숫자, 눈금자
- 하지 말 것: 둥근 모서리 크게, 장식 일러스트

## 9. 글래스 그라디언트 (Glass)
- 어울리는 곳: 스트리밍·음악 재생, 젊은 층 앱
- 팔레트: 남색 #0A0E27 → 보라 #24124A, 핑크 #FF6FA3 → 오렌지 #FFB36B 그라디언트, 청록 #2FD3C9
- 글꼴: Pretendard + 숫자 Manrope
- 레이아웃: 흐린 빛 번짐 배경, 반투명 카드, 큰 원형 게이지
- 하지 말 것: 반투명 위에 작은 회색 글씨 (대비 부족)

## 10. 네오 브루탈리즘 (Neo-brutalism)
- 어울리는 곳: 크리에이터 도구, 스타트업, 재미있는 브랜드
- 팔레트: 크림 #FFF4E0 · 검정 · 형광 노랑 #FFE600 · 하늘 #7CC6FE · 분홍 #FF90E8
- 글꼴: Archivo Black / Black Han Sans 제목, Pretendard 본문
- 레이아웃: 두꺼운 검정 테두리 3px, 딱딱한 그림자(4px 4px 0 #000), 비뚤게 놓인 스티커
- 하지 말 것: 부드러운 그림자와 섞기

## 11. 한국형 비즈니스 보고 (Korean business deck)
- 어울리는 곳: 사업계획서, 내부 보고, 공공·기관 제안
- 팔레트: 남색 #1B2A4A · 하늘 #3B82F6 · 회색 #6B7280 · 경고 주황 #F59E0B
- 글꼴: Pretendard (제목 800, 본문 400~500)
- 레이아웃: 한 장 한 메시지, 결론 문장 제목, 개조식 3~5줄, 숫자 표·도식, 출처 각주
- 하지 말 것: 장식 사진, 문단 글

## 12. 데이터 스토리 (Data story)
- 어울리는 곳: 시장 분석, 성과 보고, 대시보드 소개
- 팔레트: 흰색 · 진회색 #111827 · 데이터 색 3개 (#2563EB, #F97316, #10B981)
- 글꼴: Pretendard + 숫자 Inter tabular
- 레이아웃: 큰 핵심 수치 → 차트 → 한 줄 해석 순서, 차트마다 제목은 결론 문장
- 하지 말 것: 3D 차트, 색 6개 이상

## 13. 아날로그 하드웨어 (Studio hardware)
- 어울리는 곳: 음악 장비·연습 도구, 촉감 있는 컨트롤
- 팔레트: 섀시 #1B1916 · 패널 #2B2823 · 각인 #E9E0CC · 앰버 LED #FFB547
- 글꼴: Pretendard 라벨(자간 넓게) + Share Tech Mono 숫자
- 레이아웃: 금속 패널, 나사 장식, 노브·LED·LCD 표시창
- 하지 말 것: 노브만 두고 −/+ 버튼을 빼기 (조작 어려움)

## 14. 따뜻한 커머스 (Warm commerce)
- 어울리는 곳: 판매·예약 페이지, 소상공인, 로컬 브랜드
- 팔레트: 아이보리 #FFFBF5 · 테라코타 #C65D3B · 올리브 #6B7A3A · 글자 #2B2420
- 글꼴: 제목 Gowun Batang 또는 Hahmlet, 본문 Pretendard
- 레이아웃: 큰 제품·사진 영역, 후기 카드, 가격·혜택 강조 띠, 하단 고정 구매 버튼
- 하지 말 것: 가격을 작게, 후기를 맨 아래에만, 아이보리 + 테라코타만으로 끝내기 (AI 기본 조합과 겹친다. 올리브나 제품 사진의 색을 넓게 써서 비튼다)
