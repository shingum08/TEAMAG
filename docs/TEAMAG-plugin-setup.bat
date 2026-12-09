@echo off
chcp 65001 >nul
title TEAMAG 플러그인 설치
echo.
echo  ==========================================
echo    TEAMAG 플러그인 설치
echo    Claude Code에 TEAMAG 팀원 23명을 더합니다.
echo  ==========================================
echo.
echo  필요한 것: Claude Pro 또는 Max 구독
echo  설치 중에 창을 닫지 마세요. 1~3분 걸립니다.
echo.
set "CLBIN=%USERPROFILE%\.local\bin"
set "PATH=%CLBIN%;%PATH%"
set "WORK=%USERPROFILE%\Documents\TEAMAG작업"

rem ---------- 1. Claude Code ----------
echo [1/3] Claude Code 확인
where claude >nul 2>&1
if not errorlevel 1 goto HAVECLAUDE
echo        Claude Code가 없어서 설치합니다. (Anthropic 공식 설치 프로그램)
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"
where claude >nul 2>&1
if errorlevel 1 goto NOCLAUDE
rem 설치 경로가 PATH에 없으면 등록 (다음에 새 창에서도 claude가 실행되도록)
powershell -NoProfile -Command "$b=Join-Path $env:USERPROFILE '.local\bin'; $p=[Environment]::GetEnvironmentVariable('Path','User'); if(-not $p){$p=''}; if(($p -split ';') -notcontains $b){[Environment]::SetEnvironmentVariable('Path', ($p.TrimEnd(';')+';'+$b).TrimStart(';'), 'User')}"
:HAVECLAUDE
for /f "delims=" %%v in ('claude --version 2^>nul') do echo        %%v

rem ---------- 2. 플러그인 ----------
echo.
echo [2/3] TEAMAG 플러그인 설치
call claude plugin install teamag --marketplace shingum08/TEAMAG
if not errorlevel 1 goto UPDATED
echo        다른 방법으로 다시 시도합니다.
call claude plugin marketplace add shingum08/TEAMAG
call claude plugin install teamag@teamag
if errorlevel 1 goto NOPLUGIN
:UPDATED
rem 이미 설치돼 있었으면 최신으로
call claude plugin marketplace update teamag >nul 2>&1
call claude plugin update teamag@teamag >nul 2>&1

rem ---------- 3. 작업 폴더와 바탕화면 아이콘 ----------
echo.
echo [3/3] 작업 폴더와 바탕화면 아이콘 만들기
if not exist "%WORK%" mkdir "%WORK%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$w=$env:WORK; $ico=Join-Path $env:USERPROFILE '.teamag\teamag.ico'; New-Item -ItemType Directory -Force -Path (Split-Path $ico) | Out-Null; try { Invoke-WebRequest 'https://shingum08.github.io/TEAMAG/teamag.ico' -OutFile $ico -UseBasicParsing -TimeoutSec 15 } catch {}; $ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'TEAMAG 팀.lnk')); $s.TargetPath='powershell.exe'; $s.Arguments='-NoExit -NoLogo -Command claude'; $s.WorkingDirectory=$w; if (Test-Path $ico) { $s.IconLocation=$ico }; $s.Description='TEAMAG 팀과 Claude Code 열기'; $s.Save()"
echo        작업 폴더: %WORK%
echo        바탕화면: TEAMAG 팀

echo.
echo  ==========================================
echo    설치가 끝났습니다.
echo  ==========================================
echo.
echo  쓰는 법
echo   1. 바탕화면의 [TEAMAG 팀] 아이콘을 더블클릭합니다.
echo   2. 처음 한 번은 브라우저가 열리면 Claude 구독 계정으로 로그인합니다.
echo      "이 폴더를 신뢰하나요?"가 나오면 Yes를 고릅니다.
echo   3. 아래쪽 입력칸에 이렇게 씁니다.
echo        /teamag:team 우리 카페 인스타 홍보 계획 세워줘
echo        /teamag:review  검토할 zip이나 폴더
echo        /teamag:taste   마음에 든 결과물을 취향에 담기
echo   결과물은 문서 폴더의 TEAMAG작업 안에 저장됩니다.
echo.
choice /c YN /m "지금 열어 볼까요?"
if errorlevel 2 goto END
for /f "delims=" %%d in ('powershell -NoProfile -Command "[Environment]::GetFolderPath('Desktop')"') do set "DESK=%%d"
start "" "%DESK%\TEAMAG 팀.lnk"
goto END

:NOCLAUDE
echo.
echo  Claude Code 설치를 마치지 못했습니다.
echo  이 창을 닫고 설치 파일을 한 번 더 실행해 보세요.
echo  그래도 안 되면 이 화면을 캡처해 문의해 주세요.
goto END

:NOPLUGIN
echo.
echo  플러그인을 설치하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 실행해 보세요.
echo  그래도 안 되면 이 화면을 캡처해 문의해 주세요.

:END
echo.
pause
