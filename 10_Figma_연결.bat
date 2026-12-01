@echo off
chcp 65001 >nul
cd /d "%~dp0"
where claude >nul 2>&1
if errorlevel 1 goto NOCLAUDE
if not exist node_modules goto NOINSTALL

echo Team AG 디자이너가 Figma를 쓰도록 연결합니다.
echo Figma 파일에 직접 그리려면 Figma 유료 플랜(Professional 이상)의 편집 권한이 필요합니다.
echo.
echo [1/3] Claude Code에 Figma 연결을 등록합니다. (이미 등록되어 있으면 오류 문구가 나와도 괜찮습니다)
call claude mcp add --transport http --scope user figma https://mcp.figma.com/mcp
echo.
echo [2/3] 이제 Claude Code 창이 열립니다. 아래 순서대로 하세요.
echo    1. /mcp 를 입력하고 Enter
echo    2. 목록에서 figma 를 고르고 Authenticate(인증)를 고릅니다
echo    3. 브라우저가 열리면 Figma 계정으로 로그인하고 허용(Allow access)을 누릅니다
echo    4. 창으로 돌아와 connected 가 보이면 Esc 를 누르고 /exit 를 입력합니다
echo.
pause
call claude
echo.
echo [3/3] Team AG에서 Figma를 쓸 수 있는지 확인합니다.
node scripts\mcp-test.mjs figma
echo.
echo 끝났습니다. Team AG가 켜져 있으면 다시 켜 주세요.
pause
exit /b 0

:NOCLAUDE
echo Claude Code가 설치되어 있지 않습니다. PowerShell에서 아래 명령을 실행한 뒤 다시 실행하세요.
echo   winget install Anthropic.ClaudeCode
pause
exit /b 1

:NOINSTALL
echo 아직 설치가 안 되었습니다. 2_설치.bat 을 먼저 실행하세요.
pause
exit /b 1
