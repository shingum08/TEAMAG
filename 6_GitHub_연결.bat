@echo off
chcp 65001 >nul
cd /d "%~dp0"
where git >nul 2>&1
if errorlevel 1 goto NOGIT
if exist .git goto ALREADY
echo 이 폴더를 GitHub 저장소(shingum08/TEAMAG)와 연결합니다.
echo 이 PC의 대화 기록, 방 폴더, 설치 파일은 그대로 둡니다.
echo.
git init -b main
git remote add origin https://github.com/shingum08/TEAMAG.git
git fetch origin main
if errorlevel 1 goto FAIL
git reset origin/main
git branch --set-upstream-to=origin/main main
echo.
echo GitHub와 다른 파일 목록 (비어 있으면 같습니다):
git status --short
echo.
echo 연결했습니다. 앞으로 최신 버전은 7_업데이트.bat 으로 받습니다.
echo.
pause
exit /b 0

:ALREADY
echo 이미 GitHub와 연결된 폴더입니다. 최신 버전은 7_업데이트.bat 으로 받으세요.
echo.
pause
exit /b 0

:NOGIT
echo Git이 설치되어 있지 않습니다. PowerShell에서 아래 명령을 실행한 뒤 다시 해 보세요.
echo   winget install --id Git.Git -e
echo.
pause
exit /b 1

:FAIL
echo.
echo GitHub에서 내려받지 못했습니다. 인터넷 연결을 확인하고, 위 화면 내용을 Claude에게 알려주세요.
echo.
pause
exit /b 1
