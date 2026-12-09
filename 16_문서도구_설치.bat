@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Team AG 문서 도구 설치
echo.
echo  문서 도구(MarkItDown)를 설치합니다.
echo  PDF, Word, Excel, PowerPoint 첨부를 팀원이 읽기 좋은 글로 바꿔 줍니다.
echo  (사용량을 줄이고, 무료 체험판에서도 문서를 검토할 수 있게 됩니다)
echo.
set "PY="
where py >nul 2>&1 && py -3 -c "import sys" >nul 2>&1 && set "PY=py -3"
if not defined PY (
  where python >nul 2>&1 && python -c "import sys" >nul 2>&1 && set "PY=python"
)
if defined PY goto HAVEPY
echo Python이 없어 설치합니다 (winget).
where winget >nul 2>&1
if errorlevel 1 goto NOWINGET
call winget install --id Python.Python.3.12 -e --accept-source-agreements --accept-package-agreements
echo.
echo Python 설치가 끝났습니다. 이 창을 닫고 16_문서도구_설치.bat을 다시 실행하세요.
pause
exit /b 0
:HAVEPY
echo [1/2] Python 확인: %PY%
echo [2/2] MarkItDown 설치 중... (1~3분)
call %PY% -m pip install --upgrade "markitdown[pdf,docx,xlsx,pptx]"
if errorlevel 1 goto FAIL
call %PY% -c "import markitdown; print('  MarkItDown 준비 완료')"
if errorlevel 1 goto FAIL
echo.
echo 설치가 끝났습니다. Team AG를 다시 켜면 문서 첨부가 자동으로 변환됩니다.
pause
exit /b 0
:NOWINGET
echo winget이 없습니다. https://www.python.org 에서 Python을 설치한 뒤 다시 실행하세요.
pause
exit /b 1
:FAIL
echo 설치 중 오류가 났습니다. 위 화면을 캡처해 알려 주세요.
pause
exit /b 1
