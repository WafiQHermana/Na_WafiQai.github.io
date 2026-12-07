@echo off
setlocal
cd /d "%~dp0"

echo ============================================================
echo   UPLOAD / PUSH UPDATE TERBARU KE GITHUB TIM
echo   Repo: https://github.com/WafiQHermana/Na_WafiQai.github.io
echo ============================================================
echo.

git status -s
echo.
set /p MSG="Masukkan catatan update (tekan Enter untuk otomatis): "
if "%MSG%"=="" set "MSG=Update proyek APB (%DATE% %TIME%)"

git add .
git commit -m "%MSG%"
echo.
echo Mengunggah ke GitHub (branch main)...
git push -u origin main

if errorlevel 1 (
  echo.
  echo [!] Gagal push. Pastikan sudah login GitHub dan tarik update terbaru dulu dengan tarik-update-github.bat
) else (
  echo.
  echo [OK] SUKSES! Seluruh perubahan berhasil di-push ke GitHub!
)
echo.
pause
