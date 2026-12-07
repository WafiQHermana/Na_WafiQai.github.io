@echo off
setlocal enabledelayedexpansion

echo ============================================================
echo   KOMPILASI 2 FILE APK: APB WARGA DAN APB ADMIN
echo ============================================================

if exist "C:\Program Files\Android\Android Studio\jbr\bin\javac.exe" (
  set "JAVA_HOME=C:\Program Files\Android\Android Studio\jbr"
  set "PATH=!JAVA_HOME!\bin;%PATH%"
)
set "ANDROID_SDK=%LOCALAPPDATA%\Android\Sdk"
set "BUILD_TOOLS=%ANDROID_SDK%\build-tools\35.0.0"
set "PLATFORM=%ANDROID_SDK%\platforms\android-35\android.jar"
set "ROOT_DIR=%~dp0"

:: -------------------------------------------------------------
:: BUILD 1: APB WARGA (com.apb.warga)
:: -------------------------------------------------------------
echo.
echo [1/2] MEMULAI BUILD: APB-Warga.apk...
cd /d "%ROOT_DIR%build_apk_warga"

if exist bin\classes rmdir /s /q bin\classes
if exist bin\base.apk del /f /q bin\base.apk
if exist bin\aligned.apk del /f /q bin\aligned.apk
if exist compiled_res.zip del /f /q compiled_res.zip
if exist gen rmdir /s /q gen
mkdir bin\classes >nul 2>&1
mkdir gen >nul 2>&1

echo   - Menyalin asset terbaru Warga...
xcopy /s /y /q "%ROOT_DIR%Aplikasi-Warga\*" "%ROOT_DIR%build_apk_warga\assets\" >nul

echo   - Compile resource (aapt2)...
"%BUILD_TOOLS%\aapt2.exe" compile --dir res -o compiled_res.zip
if errorlevel 1 ( echo GAGAL: aapt2 compile Warga & exit /b 1 )

echo   - Link resource dan manifest (aapt2 link)...
"%BUILD_TOOLS%\aapt2.exe" link -I "%PLATFORM%" --manifest AndroidManifest.xml -o bin\base.apk --java gen compiled_res.zip -A assets
if errorlevel 1 ( echo GAGAL: aapt2 link Warga & exit /b 1 )

echo   - Kompilasi source code Java (javac)...
javac -d bin\classes -cp "%PLATFORM%" -source 8 -target 8 gen\com\apb\warga\R.java src\com\apb\warga\MainActivity.java
if errorlevel 1 ( echo GAGAL: javac Warga & exit /b 1 )

echo   - Convert bytecode ke DEX (d8)...
call "%BUILD_TOOLS%\d8.bat" --min-api 24 --output bin\ bin\classes\com\apb\warga\*.class
if errorlevel 1 ( echo GAGAL: d8 Warga & exit /b 1 )

echo   - Menambahkan classes.dex ke APK...
powershell -NoProfile -Command "Add-Type -A System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::Open('bin\base.apk','Update'); [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,'bin\classes.dex','classes.dex')|Out-Null; $z.Dispose()"

echo   - Zipalign dan Sign APK...
"%BUILD_TOOLS%\zipalign.exe" -f -p 4 bin\base.apk bin\aligned.apk
call "%BUILD_TOOLS%\apksigner.bat" sign --ks bin\debug.keystore --ks-pass pass:android --ks-key-alias androiddebugkey --key-pass pass:android --out "%ROOT_DIR%APB-Warga.apk" bin\aligned.apk
if errorlevel 1 ( echo GAGAL: apksigner Warga & exit /b 1 )

echo [OK] SUKSES: APB-Warga.apk berhasil dibuat!

:: -------------------------------------------------------------
:: BUILD 2: APB ADMIN DAN SATPAM (com.apb.admin)
:: -------------------------------------------------------------
echo.
echo [2/2] MEMULAI BUILD: APB-Admin.apk...
cd /d "%ROOT_DIR%build_apk_admin"

if exist bin\classes rmdir /s /q bin\classes
if exist bin\base.apk del /f /q bin\base.apk
if exist bin\aligned.apk del /f /q bin\aligned.apk
if exist compiled_res.zip del /f /q compiled_res.zip
if exist gen rmdir /s /q gen
mkdir bin\classes >nul 2>&1
mkdir gen >nul 2>&1

echo   - Menyalin asset terbaru Admin...
xcopy /s /y /q "%ROOT_DIR%Aplikasi-Admin\*" "%ROOT_DIR%build_apk_admin\assets\" >nul

echo   - Compile resource (aapt2)...
"%BUILD_TOOLS%\aapt2.exe" compile --dir res -o compiled_res.zip
if errorlevel 1 ( echo GAGAL: aapt2 compile Admin & exit /b 1 )

echo   - Link resource dan manifest (aapt2 link)...
"%BUILD_TOOLS%\aapt2.exe" link -I "%PLATFORM%" --manifest AndroidManifest.xml -o bin\base.apk --java gen compiled_res.zip -A assets
if errorlevel 1 ( echo GAGAL: aapt2 link Admin & exit /b 1 )

echo   - Kompilasi source code Java (javac)...
javac -d bin\classes -cp "%PLATFORM%" -source 8 -target 8 gen\com\apb\admin\R.java src\com\apb\admin\MainActivity.java
if errorlevel 1 ( echo GAGAL: javac Admin & exit /b 1 )

echo   - Convert bytecode ke DEX (d8)...
call "%BUILD_TOOLS%\d8.bat" --min-api 24 --output bin\ bin\classes\com\apb\admin\*.class
if errorlevel 1 ( echo GAGAL: d8 Admin & exit /b 1 )

echo   - Menambahkan classes.dex ke APK...
powershell -NoProfile -Command "Add-Type -A System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::Open('bin\base.apk','Update'); [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,'bin\classes.dex','classes.dex')|Out-Null; $z.Dispose()"

echo   - Zipalign dan Sign APK...
"%BUILD_TOOLS%\zipalign.exe" -f -p 4 bin\base.apk bin\aligned.apk
call "%BUILD_TOOLS%\apksigner.bat" sign --ks bin\debug.keystore --ks-pass pass:android --ks-key-alias androiddebugkey --key-pass pass:android --out "%ROOT_DIR%APB-Admin.apk" bin\aligned.apk
if errorlevel 1 ( echo GAGAL: apksigner Admin & exit /b 1 )

echo [OK] SUKSES: APB-Admin.apk berhasil dibuat!

echo.
echo ============================================================
echo   SEMUA APK BERHASIL DIKOMPILASI!
echo   1. %ROOT_DIR%APB-Warga.apk
echo   2. %ROOT_DIR%APB-Admin.apk
echo ============================================================
