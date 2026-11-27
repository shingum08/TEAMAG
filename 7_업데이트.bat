@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist .git goto NOGIT
echo GitHub에서 최신 버전을 받는 중입니다...
git pull --ff-only
if errorlevel 1 goto FAIL
echo.
echo 필요한 구성요소를 확인하는 중입니다...
call npm install --no-audit --no-fund
echo.
echo 업데이트가 끝났습니다. Team AG가 켜져 있었다면 끄고 다시 켜세요.
echo.
pause
exit /b 0

:NOGIT
echo 이 폴더는 아직 GitHub와 연결되지 않았습니다. 6_GitHub_연결.bat 을 먼저 실행하세요.
echo.
pause
exit /b 1

:FAIL
echo.
echo 최신 버전을 받지 못했습니다.
echo 이 PC에서 팀원 설정 등을 고쳤다면 8_내변경_올리기.bat 을 먼저 실행한 뒤 다시 해 보세요.
echo 그래도 안 되면 위 화면 내용을 Claude에게 알려주세요.
echo.
pause
exit /b 1
