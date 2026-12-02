@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules goto NOINSTALL
echo 법률·리서치·기획 팀원이 공식 원천 데이터를 직접 조회하도록 연결합니다.
echo   - 법령·판례: 법률 검토자, 리서처
echo   - DART 전자공시: 리서처, 시장조사, 기획, 상품·BM
echo   - KOSIS 통계: 리서처, 시장조사, 기획, 상품·BM, 마케팅
echo.
node scripts\setup-data.mjs
echo.
echo 끝났습니다. Team AG가 켜져 있으면 다시 켜 주세요.
pause
exit /b 0

:NOINSTALL
echo 아직 설치가 안 되었습니다. 2_설치.bat 을 먼저 실행하세요.
pause
exit /b 1
