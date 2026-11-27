@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Team AG 설치를 시작합니다.
where node >nul 2>&1
if errorlevel 1 goto NONODE
echo 필요한 구성요소를 내려받는 중입니다. 몇 분 걸릴 수 있습니다.
echo.
call npm install --no-audit --no-fund
if errorlevel 1 goto FAIL
echo.
echo 설치가 끝났습니다. 다음으로 3_연결테스트.bat 을 실행하세요.
echo.
pause
exit /b 0

:NONODE
echo.
echo Node.js가 설치되어 있지 않습니다.
echo PowerShell에서 아래 명령을 실행한 뒤, 이 창을 닫고 다시 실행하세요.
echo   winget install OpenJS.NodeJS.LTS
echo.
pause
exit /b 1

:FAIL
echo.
echo 설치 중 오류가 났습니다. 위 화면 내용을 Claude에게 알려주세요.
echo.
pause
exit /b 1
