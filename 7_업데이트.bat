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
echo 업데이트가 끝났습니다.
rem 켜져 있는 Team AG가 있으면 끄고 새 버전으로 다시 켠다 (서버는 켜질 때 파일을 읽어서, 다시 켜야 새 기능이 보인다)
curl -s -m 3 -X POST -H "x-teamag: 1" http://localhost:3939/api/shutdown >nul 2>&1
if errorlevel 1 goto NOTRUNNING
echo 켜져 있던 Team AG를 껐습니다. 새 버전으로 다시 켭니다...
timeout /t 2 /nobreak >nul
start "" "%~dp04_실행.bat"
goto UPDONE
:NOTRUNNING
echo Team AG가 꺼져 있습니다. 4_실행.bat 으로 켜면 새 버전이 실행됩니다.
:UPDONE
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
