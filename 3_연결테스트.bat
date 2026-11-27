@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules goto NOINSTALL
node scripts\connection-test.mjs
echo.
pause
exit /b 0

:NOINSTALL
echo 아직 설치가 안 되었습니다. 2_설치.bat 을 먼저 실행하세요.
echo.
pause
exit /b 1
