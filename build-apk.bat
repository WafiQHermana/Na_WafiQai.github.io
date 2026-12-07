@echo off
setlocal enabledelayedexpansion
title APB Panic Button - Kompilator APK Otomatis

echo ============================================================
echo   MEMULAI KOMPILASI FILE APK (APB PANIC BUTTON)
echo ============================================================

if exist "C:\Program Files\Android\Android Studio\jbr\bin\javac.exe" (
  set "JAVA_HOME=C:\Program Files\Android\Android Studio\jbr"
  set "PATH=!JAVA_HOME!\bin;%PATH%"
)
set "ANDROID_SDK=%LOCALAPPDATA%\Android\Sdk"
set "BUILD_TOOLS=%ANDROID_SDK%\build-tools\35.0.0"
set "PLATFORM=%ANDROID_SDK%\platforms\android-35\android.jar"
set "PROJECT_DIR=%~dp0android_apk_build"
set "OUTPUT_APK=%~dp0APB-PanicButton.apk"

cd /d "%PROJECT_DIR%"

echo [1/8] Membersihkan folder kompilasi lama...
if exist bin\classes rmdir /s /q bin\classes
if exist bin\base.apk del /f /q bin\base.apk
if exist bin\aligned.apk del /f /q bin\aligned.apk
if exist compiled_res.zip del /f /q compiled_res.zip
mkdir bin\classes >nul 2>&1

echo [2/8] Menyalin assets terbaru...
xcopy /s /y /q "%~dp0Aplikasi-Handphone\*" "%PROJECT_DIR%\assets\" >nul

echo [3/8] Mengompilasi resource Android (aapt2 compile)...
"%BUILD_TOOLS%\aapt2.exe" compile --dir res -o compiled_res.zip
if errorlevel 1 ( echo GAGAL pada tahap compile resource! & pause & exit /b 1 )

echo [4/8] Menautkan resource dan menghasilkan base APK (aapt2 link)...
"%BUILD_TOOLS%\aapt2.exe" link -I "%PLATFORM%" --manifest AndroidManifest.xml -o bin\base.apk --java gen compiled_res.zip -A assets
if errorlevel 1 ( echo GAGAL pada tahap aapt2 link! & pause & exit /b 1 )

echo [5/8] Mengompilasi kode sumber Java (javac)...
javac -d bin\classes -cp "%PLATFORM%" -source 8 -target 8 gen\com\apb\panicbutton\R.java src\com\apb\panicbutton\MainActivity.java
if errorlevel 1 ( echo GAGAL pada tahap kompilasi Java! & pause & exit /b 1 )

echo [6/8] Mengonversi bytecode ke format Android DEX (d8)...
call "%BUILD_TOOLS%\d8.bat" --min-api 24 --output bin\ bin\classes\com\apb\panicbutton\*.class
if errorlevel 1 ( echo GAGAL pada tahap d8! & pause & exit /b 1 )

echo [7/8] Mengemas classes.dex ke dalam APK...
powershell -NoProfile -Command "Add-Type -A System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::Open('bin\base.apk','Update'); [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,'bin\classes.dex','classes.dex')|Out-Null; $z.Dispose()"

echo [8/8] Zipalign dan Penandatanganan Digital APK (apksigner)...
"%BUILD_TOOLS%\zipalign.exe" -f -p 4 bin\base.apk bin\aligned.apk
call "%BUILD_TOOLS%\apksigner.bat" sign --ks bin\debug.keystore --ks-pass pass:android --ks-key-alias androiddebugkey --key-pass pass:android --out "%OUTPUT_APK%" bin\aligned.apk
if errorlevel 1 ( echo GAGAL pada tahap penandatanganan APK! & pause & exit /b 1 )

echo.
echo ============================================================
echo   SUKSES! FILE APK BERHASIL DIBUAT:
echo   %OUTPUT_APK%
echo ============================================================
echo.
pause
