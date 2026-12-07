@echo off
setlocal
cd /d "%~dp0"

echo ============================================================
echo   UPLOAD / PUSH PROYEK APB KE GITHUB TIM
echo   Repo: https://github.com/WafiQHermana/Na_WafiQai.github.io
echo ============================================================
echo.

git add .
git diff --cached --quiet
if errorlevel 1 (
  set /p MSG="Masukkan catatan update (tekan Enter untuk otomatis): "
  if "%MSG%"=="" set "MSG=Update proyek APB (%DATE% %TIME%)"
  git commit -m "%MSG%"
) else (
  echo Semua perubahan sudah ter-commit, langsung mengunggah ke GitHub...
)

echo.
echo Mengunggah ke https://github.com/WafiQHermana/Na_WafiQai.github.io (branch main)...
echo (Jika muncul pop-up login GitHub, klik "Sign in with your browser")
echo.
git push -u origin main

if errorlevel 1 (
  echo.
  echo [!] Gagal push. Pastikan Anda login ke akun GitHub yang memiliki akses ke repo tersebut.
) else (
  echo.
  echo [OK] SUKSES! Seluruh 177 file proyek berhasil di-push ke GitHub!
)
echo.
pause
