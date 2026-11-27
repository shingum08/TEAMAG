@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 바탕화면과 시작 메뉴에 Team AG 바로가기를 만듭니다.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$dir='%~dp0'; $ws=New-Object -ComObject WScript.Shell; foreach($p in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))){ $s=$ws.CreateShortcut((Join-Path $p 'Team AG.lnk')); $s.TargetPath='wscript.exe'; $s.Arguments=('\"'+$dir+'TeamAG.vbs\"'); $s.WorkingDirectory=$dir; $s.IconLocation=($dir+'web\teamag.ico'); $s.Description='Team AG'; $s.Save() }"
if errorlevel 1 goto FAIL
echo.
echo 완료했습니다. 바탕화면의 Team AG 아이콘을 더블클릭하면 앱 창이 열립니다.
echo 시작 메뉴에서 'Team AG'를 검색해도 됩니다.
echo.
pause
exit /b 0

:FAIL
echo.
echo 바로가기를 만들지 못했습니다. 위 화면 내용을 Claude에게 알려주세요.
pause
exit /b 1
