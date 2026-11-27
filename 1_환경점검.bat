@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist logs mkdir logs
set "OUT=logs\환경점검결과.txt"

echo Team AG 환경 점검> "%OUT%"
echo 점검 시각: %date% %time%>> "%OUT%"
ver>> "%OUT%"
echo.>> "%OUT%"

echo [Node.js] 필수>> "%OUT%"
where node >nul 2>&1
if errorlevel 1 (
  echo   없음 - 설치 명령: winget install OpenJS.NodeJS.LTS>> "%OUT%"
) else (
  for /f "delims=" %%v in ('node -v') do echo   설치됨 %%v>> "%OUT%"
  for /f "delims=" %%v in ('npm -v 2^>nul') do echo   npm %%v>> "%OUT%"
)

echo [Claude Code] 필수>> "%OUT%"
where claude >nul 2>&1
if errorlevel 1 (
  echo   없음 - 설치 명령: winget install Anthropic.ClaudeCode>> "%OUT%"
) else (
  for /f "delims=" %%v in ('claude --version 2^>nul') do echo   설치됨 %%v>> "%OUT%"
)

echo [Git] 권장>> "%OUT%"
where git >nul 2>&1
if errorlevel 1 (
  echo   없음 - 설치 명령: winget install --id Git.Git -e>> "%OUT%"
) else (
  for /f "delims=" %%v in ('git --version') do echo   설치됨 %%v>> "%OUT%"
)

echo [winget] 설치 도구>> "%OUT%"
where winget >nul 2>&1
if errorlevel 1 (
  echo   없음 - Microsoft Store에서 '앱 설치 관리자'를 설치하세요>> "%OUT%"
) else (
  echo   사용 가능>> "%OUT%"
)

echo [Tailscale] 3단계 휴대폰 접속에 필요, 지금은 없어도 됨>> "%OUT%"
where tailscale >nul 2>&1
if errorlevel 1 (
  echo   없음>> "%OUT%"
) else (
  echo   설치됨>> "%OUT%"
)

echo [ANTHROPIC_API_KEY]>> "%OUT%"
if defined ANTHROPIC_API_KEY (
  echo   설정되어 있음 - 이대로면 구독이 아닌 API 사용량으로 과금됩니다>> "%OUT%"
) else (
  echo   없음 - 정상, Claude 구독으로 동작합니다>> "%OUT%"
)

echo.
type "%OUT%"
echo.
echo 결과를 logs\환경점검결과.txt 에 저장했습니다.
echo Claude에게 "점검 끝났어"라고 알려주세요.
echo.
pause
