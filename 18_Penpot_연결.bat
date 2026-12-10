@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules goto NOINSTALL
node scripts\setup-penpot.mjs
echo.
echo 끝났습니다. Team AG가 켜져 있으면 다시 켜 주세요.
pause
exit /b 0

:NOINSTALL
echo 아직 설치가 안 되었습니다. 2_설치.bat 을 먼저 실행하세요.
pause
exit /b 1
