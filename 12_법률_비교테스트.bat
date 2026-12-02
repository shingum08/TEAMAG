@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules goto NOINSTALL
echo 법률 검토자에게 같은 질문 3개를 두 방식으로 물어 비교합니다.
echo   A. 웹 검색만 (이전 방식)   B. 웹 + 법제처 법령·판례 데이터
echo Sonnet 호출 6번이 들어가 5시간 사용량을 조금 씁니다. 10~20분 걸릴 수 있습니다.
echo.
pause
node scripts\legal-bench.mjs
echo.
pause
exit /b 0

:NOINSTALL
echo 아직 설치가 안 되었습니다. 2_설치.bat 을 먼저 실행하세요.
pause
exit /b 1
