@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Team AG (자동 시작).lnk"
if exist "%LNK%" goto ISON
echo 지금은 PC가 켜질 때 Team AG가 자동으로 켜지지 않습니다.
choice /c YN /m "자동 시작을 켤까요?"
if errorlevel 2 exit /b 0
powershell -NoProfile -ExecutionPolicy Bypass -Command "$dir='%~dp0'; $ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Team AG (자동 시작).lnk')); $s.TargetPath='wscript.exe'; $s.Arguments=('\"'+$dir+'TeamAG.vbs\" /background'); $s.WorkingDirectory=$dir; $s.IconLocation=($dir+'web\teamag.ico'); $s.Description='Team AG를 창 없이 켭니다'; $s.Save()"
if errorlevel 1 goto FAIL
echo 켰습니다. 다음에 PC를 켜면 Team AG가 창 없이 켜집니다.
pause
exit /b 0

:ISON
echo 지금은 PC가 켜질 때 Team AG가 자동으로 켜집니다.
choice /c YN /m "자동 시작을 끌까요?"
if errorlevel 2 exit /b 0
del "%LNK%"
echo 껐습니다.
pause
exit /b 0

:FAIL
echo 자동 시작을 켜지 못했습니다. 위 화면 내용을 Claude에게 알려주세요.
pause
exit /b 1
