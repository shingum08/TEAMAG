@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
rem winget으로 설치한 FFmpeg는 이 폴더에 바로가기가 생긴다 (이 창에서도 바로 쓰도록 PATH에 더한다)
set "PATH=%PATH%;%LOCALAPPDATA%\Microsoft\WinGet\Links"

echo Team AG 영상 편집자가 쓰는 영상 도구를 설치합니다.
echo  - FFmpeg: 영상 자르기, 합치기, 자막 입히기, 배경음
echo  - Python + faster-whisper: 음성을 받아 적어 자막 만들기
echo.

where winget >nul 2>&1
if errorlevel 1 goto NOWINGET

echo [1/4] FFmpeg
where ffmpeg >nul 2>&1
if errorlevel 1 (
  call winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
) else (
  echo   이미 설치되어 있습니다.
)
echo.

echo [2/4] Python
set "PY="
where py >nul 2>&1 && set "PY=py -3"
if not defined PY (
  where python >nul 2>&1 && python -c "import sys" >nul 2>&1 && set "PY=python"
)
if not defined PY (
  call winget install --id Python.Python.3.12 -e --accept-source-agreements --accept-package-agreements
  echo.
  echo   Python을 새로 설치했습니다. 이 창을 닫고 15_영상도구_설치.bat을 한 번 더 실행하세요.
  pause
  exit /b 0
)
echo   %PY% 를 씁니다.
echo.

echo [3/4] faster-whisper (자막) 설치
call %PY% -m pip install --upgrade faster-whisper
if errorlevel 1 goto PIPFAIL
echo.

echo [4/4] 음성 인식 모델을 미리 받습니다 (약 500MB, 처음 한 번만, 몇 분 걸릴 수 있습니다)
call %PY% -c "from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8'); print('모델 준비 완료')"
echo.

echo 설치 상태를 확인합니다.
node tools\video.mjs check
if errorlevel 1 (
  echo.
  echo 아직 빠진 것이 있습니다. 이 창을 닫고 새 창에서 15_영상도구_설치.bat을 한 번 더 실행해 보세요.
  pause
  exit /b 1
)
echo.
echo [성공] 영상 도구가 준비되었습니다. Team AG가 켜져 있으면 다시 켜 주세요.
echo 쓰는 법: 단체방에서 "@영상 편집자 이 촬영본으로 릴스 만들어 줘" 라고 영상을 첨부해 보내세요.
pause
exit /b 0

:NOWINGET
echo winget이 없습니다. Microsoft Store에서 '앱 설치 관리자'를 설치한 뒤 다시 실행하세요.
pause
exit /b 1

:PIPFAIL
echo faster-whisper 설치에 실패했습니다. 위의 오류 내용을 Claude에게 알려 주세요.
pause
exit /b 1
