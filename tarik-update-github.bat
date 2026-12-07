@echo off
setlocal
cd /d "%~dp0"

echo ============================================================
echo   TARIK UPDATE TERBARU DARI TIM (GIT PULL)
echo   Repo: https://github.com/WafiQHermana/Na_WafiQai.github.io
echo ============================================================
echo.

git pull --rebase origin main
echo.
pause
