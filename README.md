# Team AG (1단계: 메신저)

Claude 구독으로 쓰는 AI 팀 메신저입니다. 팀원 11명과 1:1로 대화하거나, 단체방을 만들어 프로젝트를 함께 진행합니다.

## 처음 한 번만

1. `1_환경점검.bat` → 없는 프로그램만 PowerShell에서 설치
   ```powershell
   winget install OpenJS.NodeJS.LTS
   winget install Anthropic.ClaudeCode
   winget install --id Git.Git -e
   ```
2. 새 PowerShell 창에서 `claude` 실행 → Pro 계정으로 로그인 → `/exit`
3. `2_설치.bat` → `3_연결테스트.bat` 에서 [성공] 확인
4. `5_바탕화면_바로가기.bat` → 바탕화면과 시작 메뉴에 **Team AG** 아이콘이 생깁니다

## 매일 쓸 때

바탕화면의 **Team AG** 아이콘을 더블클릭하면 앱 창이 열립니다. 이미 켜져 있으면 창만 다시 열립니다.
끌 때는 왼쪽 아래 전원 버튼(Team AG 끄기)을 누릅니다. 문제가 생겨 화면을 보며 실행하고 싶으면 `4_실행.bat`을 쓰세요(검은 창에 기록이 보입니다).

## 여러 PC에서 쓰기 (GitHub)

코드와 팀원 설정은 GitHub 저장소 [shingum08/TEAMAG](https://github.com/shingum08/TEAMAG)로 맞춥니다. 대화 기록(`data`), 방 폴더(`workspace`), 설치 파일(`node_modules`)은 PC마다 따로 있고 GitHub에 올라가지 않습니다.

| 파일 | 언제 |
| --- | --- |
| `6_GitHub_연결.bat` | 이미 teamAG 폴더가 있는 PC를 저장소와 처음 연결할 때 한 번 |
| `7_업데이트.bat` | 최신 버전을 받을 때 (Claude가 고친 내용 포함). 받은 뒤 Team AG를 다시 켭니다 |
| `8_내변경_올리기.bat` | 이 PC에서 팀원 설정·config를 고친 뒤 다른 PC에도 반영하고 싶을 때. 처음 한 번 GitHub 로그인 창이 뜰 수 있습니다 |

**새 PC에 설치하기** (PowerShell에서 한 줄씩)

```powershell
winget install OpenJS.NodeJS.LTS
winget install Anthropic.ClaudeCode
winget install --id Git.Git -e
```

설치가 끝나면 PowerShell 창을 새로 열고:

```powershell
cd ([Environment]::GetFolderPath('MyDocuments'))
git clone https://github.com/shingum08/TEAMAG.git teamAG
claude
```

`claude`가 열리면 같은 Pro 계정으로 로그인하고 `/exit`로 나옵니다. 그다음 문서\teamAG 폴더에서 `2_설치.bat` → `3_연결테스트.bat` → `5_바탕화면_바로가기.bat` 순서로 실행합니다.

## 단체방에서 일하는 방법

| 하고 싶은 일 | 방법 |
| --- | --- |
| 프로젝트 방 만들기 | 왼쪽 위 [+] → 방 이름, 참여 팀원 선택 |
| 특정 팀원에게 맡기기 | `@`를 입력하면 팀원 목록이 뜹니다. 여러 명을 부르면 동시에 일합니다 |
| 팀장에게 맡기기 | 멘션 없이 보내면 팀장이 받아 계획을 세우고 필요한 팀원을 부릅니다 |
| 팀원끼리 협업 | 팀원이 답변에서 다른 팀원을 @로 부르면 일이 넘어가고, 결과가 모이면 맡긴 팀원이 이어서 정리합니다 |
| 웹 페이지 읽히기 | 메시지에 주소를 붙여넣습니다 |
| 파일 보내기 | 클립 버튼, 끌어다 놓기, Ctrl+V(캡처). 25MB 이하 |
| 결과물 보기 | 답변 아래 파일 카드를 누르거나, 방 위쪽 [파일] 탭 |
| 위험한 작업 승인 | 명령 실행이나 방 폴더 밖 파일 작업은 노란 승인 카드에서 [허용]해야 실행됩니다 |
| 멈추기 | 방 위쪽 [작업 중단] |

- 방마다 프로젝트 폴더가 따로 있습니다: `workspace\<방 이름>_xxxx\` (첨부는 `uploads`, 결과물은 `outputs`). 같은 방 팀원은 이 폴더를 함께 씁니다.
- 대화는 저장되어 껐다 켜도 남습니다. 팀원은 방마다 이전 대화를 기억합니다. 1:1 방의 [새 대화]를 누르면 그 팀원이 맥락을 잊고 새로 시작합니다.
- PPT·Word·Excel 원본 파일은 다음 단계에서 연결됩니다. 지금은 HTML(시안·슬라이드), 문서(.md), 표(.csv), 그림(.svg), 코드로 받습니다.

## 사용량 아끼기 (Pro 모드)

- 동시에 일하는 팀원은 최대 2명입니다. 나머지는 차례를 기다립니다.
- 요청 하나에서 팀원이 불리는 횟수는 최대 10번입니다. 넘으면 멈추고 알려줍니다.
- 팀원에게는 방 대화 전체가 아니라 지난번 이후의 새 대화만 전달됩니다.
- 왼쪽 아래에 현재 세션·이번 주 사용률이 보이고, 기준(주간 10·50·80%, 5시간 80%)을 새로 넘으면 알림이 뜹니다.
- 바꾸는 곳: `config\settings.json`
  - `proMode.maxConcurrentMembers`: 동시 작업 수
  - `chat.maxAgentRunsPerRequest`: 요청당 호출 상한
  - `usageAlerts`: 알림 기준

## 팀원 고치기

`personas` 폴더의 파일을 메모장으로 고친 뒤 Team AG를 다시 켜면 반영됩니다.

| 항목 | 뜻 | 예시 |
| --- | --- | --- |
| `name` | 이름 (@멘션에 사용) | 팀장 |
| `role` | 맡는 일 | 요청 분석, 계획·분배 |
| `model` | 쓰는 모델 | `opus`, `sonnet`, `haiku` |
| `tone` | 말투 | 도깨비 김고은 스타일 |
| `color` | 아이콘 색 | #2F6FDE |
| `capabilities` | 쓸 수 있는 도구 | `web`(웹), `files`(파일 만들기), `code`(명령 실행, 승인 필요) |

`---` 아래는 팀원의 업무 지침입니다. 모든 팀원 공통 규칙은 `_공통규칙.md`에 있습니다.

## 폴더 구성

| 폴더·파일 | 내용 |
| --- | --- |
| `personas\` | 팀원 프로필과 공통 규칙 |
| `server\` | Team AG 서버 |
| `web\` | 화면 |
| `config\settings.json` | 포트, Pro 모드, 호출 상한, 알림 기준 |
| `data\teamag.db` | 방과 대화 기록 (자동 생성) |
| `data\usage.jsonl` | 사용량 기록 (자동 생성) |
| `logs\` | 점검·테스트 결과, 서버 기록 |
| `workspace\` | 방별 프로젝트 폴더 |

## 문제가 생기면

`4_실행.bat`으로 켜서 검은 창에 나온 내용이나 `logs\server.log`를 Claude에게 알려주세요.
