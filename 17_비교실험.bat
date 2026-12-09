@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Team AG 연동 효과 비교 실험
echo.
echo  ==========================================
echo    연동 효과 비교 실험 (발표용)
echo  ==========================================
echo  같은 요청을 스위치만 바꿔 보내고, 품질·토큰·사용량·시간을 표로 남깁니다.
echo   R0/R1  zip 분야별 검토     - 코드 지도 끔 / 켬
echo   D0/D1  설명서 PDF 질문 10개 - 문서 변환(MarkItDown) 끔 / 켬
echo   F0/F1  무료 체험판(Gemini)  - 문서 변환 끔 / 켬 (Gemini 키가 있을 때만)
echo.
echo  준비: Team AG가 켜져 있어야 합니다. 16_문서도구_설치.bat을 먼저 실행해 두세요.
echo  실험하는 동안(30~50분) 다른 Claude 사용은 잠시 멈춰 주세요. 사용량 측정에 섞입니다.
echo.
set "ZIP="
set /p ZIP=검토할 jazz zip 파일을 이 창에 끌어다 놓고 Enter (건너뛰려면 그냥 Enter) : 
if defined ZIP set "ZIP=%ZIP:"=%"
if defined ZIP (
  node scripts\experiment.mjs --zip "%ZIP%"
) else (
  node scripts\experiment.mjs --only doc,free
)
echo.
echo 결과: data\실험결과.md  (요청별 기록은 data\experiments.jsonl)
start "" notepad "data\실험결과.md"
pause
