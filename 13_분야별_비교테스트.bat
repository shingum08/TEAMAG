@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules goto NOINSTALL
echo 같은 과제를 팀원에게 두 방식으로 맡겨 비교합니다.
echo   A. 이전 방식 (페르소나만)
echo   B. 지금 방식 (원칙 문서 + 품질 검사 + 숫자 검증 + 가상 고객 패널 + 실행 검사)
echo 심사위원이 어느 쪽이 새 방식인지 모르는 상태로 채점합니다.
echo.
echo   1. 세 분야 (리서치·기획·마케팅)   Sonnet 약 10회, 15~30분
echo   2. 여섯 분야 전부 (+ 콘텐츠·BM·개발)   Sonnet 약 20회, 30~60분, 5시간 사용량을 꽤 씁니다
echo.
set "MODE="
set /p MODE=번호를 입력하고 Enter (그냥 Enter = 1): 
if "%MODE%"=="2" (
  node scripts\craft-bench.mjs --all
) else (
  node scripts\craft-bench.mjs
)
echo.
pause
exit /b 0

:NOINSTALL
echo 아직 설치가 안 되었습니다. 2_설치.bat 을 먼저 실행하세요.
pause
exit /b 1
