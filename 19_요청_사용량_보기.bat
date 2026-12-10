@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules goto NOINSTALL
node scripts\chain-report.mjs 3
echo.
echo 결과 파일: data\요청별_단계사용량.md
start "" notepad "data\요청별_단계사용량.md"
pause
exit /b
:NOINSTALL
echo 먼저 2_설치.bat 을 실행해 주세요.
pause
