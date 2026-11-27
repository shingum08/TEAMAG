@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist .git goto NOGIT
git config user.name >nul 2>&1
if errorlevel 1 git config user.name "shingum08"
git config user.email >nul 2>&1
if errorlevel 1 git config user.email "shingum08@users.noreply.github.com"
git add -A
git diff --cached --quiet
if not errorlevel 1 goto NOTHING
echo 올릴 변경 목록:
git status --short
echo.
git commit -q -m "이 PC에서 고친 내용 (%COMPUTERNAME%)"
if errorlevel 1 goto FAIL
git pull --rebase
if errorlevel 1 goto FAIL
echo 처음 올릴 때는 브라우저에서 GitHub 로그인 창이 뜰 수 있습니다.
git push
if errorlevel 1 goto FAIL
echo.
echo 올렸습니다. 다른 PC에서는 7_업데이트.bat 으로 받습니다.
echo.
pause
exit /b 0

:NOTHING
echo 올릴 변경이 없습니다.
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
echo 올리지 못했습니다. 위 화면 내용을 Claude에게 알려주세요.
echo.
pause
exit /b 1
