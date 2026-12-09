@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Team AG 설치
echo.
echo  Team AG 설치를 시작합니다. 단계마다 화면에 안내가 나옵니다.
echo.

rem 1. Node.js
where node >nul 2>&1
if not errorlevel 1 goto HAVENODE
echo [1/5] Node.js가 없습니다.
choice /c YN /m "지금 Node.js LTS를 설치할까요? (winget 사용)"
if errorlevel 2 goto NONODE
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements
echo.
echo Node.js 설치가 끝나면 이 창을 닫고 설치하기.bat 을 다시 실행하세요.
pause
exit /b 0
:HAVENODE
echo [1/5] Node.js 확인
node -v

rem 2. 구성요소
echo.
echo [2/5] 필요한 구성요소를 내려받는 중입니다. 몇 분 걸릴 수 있습니다.
call npm install --no-audit --no-fund
if errorlevel 1 goto FAIL

rem 3. Claude 연결
echo.
echo [3/5] Claude 연결을 확인합니다.
node scripts\connection-test.mjs
echo.
echo  연결이 안 되면 설치가 끝난 뒤 3_연결테스트.bat 의 안내를 따르세요.

rem 4. 바로가기
echo.
echo [4/5] 바탕화면과 시작 메뉴에 Team AG 아이콘을 만듭니다.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$dir='%~dp0'; $ws=New-Object -ComObject WScript.Shell; foreach($p in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))){ $s=$ws.CreateShortcut((Join-Path $p 'Team AG.lnk')); $s.TargetPath='wscript.exe'; $s.Arguments=('\"'+$dir+'TeamAG.vbs\"'); $s.WorkingDirectory=$dir; $s.IconLocation=($dir+'web\teamag.ico'); $s.Description='Team AG'; $s.Save() }"

rem 5. 자동 시작
echo.
choice /c YN /m "[5/5] PC가 켜질 때 Team AG를 자동으로 켤까요? (나중에 설정에서 바꿀 수 있습니다)"
if errorlevel 2 goto RUN
powershell -NoProfile -ExecutionPolicy Bypass -Command "$dir='%~dp0'; $ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Team AG (자동 시작).lnk')); $s.TargetPath='wscript.exe'; $s.Arguments=('\"'+$dir+'TeamAG.vbs\" /background'); $s.WorkingDirectory=$dir; $s.IconLocation=($dir+'web\teamag.ico'); $s.Description='Team AG를 창 없이 켭니다'; $s.Save()"

:RUN
echo.
echo 설치가 끝났습니다. Team AG를 엽니다.
echo 앱 창이 열리면 설정 맨 아래 "이 PC에 앱으로 설치"로 작업 표시줄에 고정할 수 있습니다.
start "" wscript.exe "%~dp0TeamAG.vbs"
echo.
pause
exit /b 0

:NONODE
echo.
echo Node.js가 있어야 Team AG를 쓸 수 있습니다. https://nodejs.org 에서 LTS를 설치한 뒤 다시 실행하세요.
pause
exit /b 1

:FAIL
echo.
echo 설치 중 오류가 났습니다. 위 화면 내용을 Claude에게 알려주세요.
pause
exit /b 1
