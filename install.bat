@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title HellDownloader - Automatic Installer

echo ============================================================
echo   HellDownloader - Automatic Installer for Windows 10/11
echo ============================================================
echo.

set "PUB_DIR=%PUBLIC%\HellDownloader"
if "%PUBLIC%"=="" set "PUB_DIR=C:\Users\Public\HellDownloader"
if not "%HD_TEST_PUB_DIR%"=="" set "PUB_DIR=%HD_TEST_PUB_DIR%"
set "BIN_DIR=%PUB_DIR%\bin"
if not exist "%BIN_DIR%" mkdir "%BIN_DIR%"

set "NODE_URL=https://nodejs.org/dist/v22.14.0/win-x64/node.exe"
set "NODE_SHA256=33b1bc1a8aca11fd5a4f2699e51019c63c0af30cf437701d07af69be7706771b"
set "YTDLP_URL=https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
set "YTDLP_SUMS_URL=https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS"
set "FF_URL_1=https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip"
set "FF_URL_2=https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"

where curl.exe >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Built-in curl.exe was not found on this system.
  echo         Please update Windows 10/11 or install curl.exe.
  if "%HD_NO_PAUSE%"=="" pause
  exit /b 1
)

:: 1. Locate or download portable Node.js (node.exe) + verify SHA-256
set "NODE_EXE="
if "%HD_TEST_PUB_DIR%"=="" (
  where node >nul 2>nul
  if !ERRORLEVEL! EQU 0 (
    for /f "delims=" %%i in ('where node') do (
      if not defined NODE_EXE set "NODE_EXE=%%i"
    )
  )
)
if not defined NODE_EXE (
  if exist "%BIN_DIR%\node.exe" set "NODE_EXE=%BIN_DIR%\node.exe"
)
if not defined NODE_EXE (
  echo [1/3] Downloading portable Node.js v22.14.0 ^(node.exe^)...
  curl.exe -fL --retry 3 --retry-delay 2 --connect-timeout 15 --progress-bar -o "%BIN_DIR%\node.exe.tmp" "%NODE_URL%"
  if errorlevel 1 (
    if exist "%BIN_DIR%\node.exe.tmp" del /f /q "%BIN_DIR%\node.exe.tmp" >nul 2>nul
    echo [ERROR] Failed to download node.exe. Please check your internet connection.
  ) else (
    call :verify_sha256 "%BIN_DIR%\node.exe.tmp" "%NODE_SHA256%"
    if errorlevel 1 (
      del /f /q "%BIN_DIR%\node.exe.tmp" >nul 2>nul
      echo [ERROR] node.exe SHA-256 verification failed! Aborting for security.
      if "%HD_NO_PAUSE%"=="" pause
      exit /b 1
    )
    move /Y "%BIN_DIR%\node.exe.tmp" "%BIN_DIR%\node.exe" >nul
    set "NODE_EXE=%BIN_DIR%\node.exe"
    echo [OK] node.exe downloaded and verified ^(SHA-256^).
  )
) else (
  echo [OK] Found Node.js: !NODE_EXE!
)

if not defined NODE_EXE (
  echo [ERROR] Could not find or download node.exe. Installation aborted.
  if "%HD_NO_PAUSE%"=="" pause
  exit /b 1
)

:: 2. Locate or download yt-dlp.exe + verify SHA-256 against official SHA2-256SUMS
set "YTDLP_OK=0"
if exist "%BIN_DIR%\yt-dlp.exe" (
  set "YTDLP_OK=1"
  echo [OK] Found yt-dlp.exe: %BIN_DIR%\yt-dlp.exe
) else if exist "native_host\bin\yt-dlp.exe" (
  if "%HD_TEST_PUB_DIR%"=="" (
    copy /Y "native_host\bin\yt-dlp.exe" "%BIN_DIR%\yt-dlp.exe" >nul
    if exist "%BIN_DIR%\yt-dlp.exe" (
      set "YTDLP_OK=1"
      echo [OK] Copied bundled yt-dlp.exe.
    )
  )
)

if "!YTDLP_OK!"=="0" (
  echo [2/3] Downloading latest yt-dlp.exe...
  curl.exe -fL --retry 3 --retry-delay 2 --connect-timeout 15 --progress-bar -o "%BIN_DIR%\yt-dlp.exe.tmp" "%YTDLP_URL%"
  if errorlevel 1 (
    if exist "%BIN_DIR%\yt-dlp.exe.tmp" del /f /q "%BIN_DIR%\yt-dlp.exe.tmp" >nul 2>nul
    echo [ERROR] Failed to download yt-dlp.exe from GitHub.
  ) else (
    set "EXPECTED_YTDLP_HASH="
    set "SUMS_TMP=%TEMP%\hd_ytdlp_sha256.txt"
    curl.exe -fsSL --retry 2 --connect-timeout 10 -o "!SUMS_TMP!" "%YTDLP_SUMS_URL%" >nul 2>nul
    if exist "!SUMS_TMP!" (
      for /f "tokens=1,2" %%a in ('findstr /E /C:" yt-dlp.exe" "!SUMS_TMP!"') do (
        if /i "%%b"=="yt-dlp.exe" set "EXPECTED_YTDLP_HASH=%%a"
      )
      del /f /q "!SUMS_TMP!" >nul 2>nul
    )
    if defined EXPECTED_YTDLP_HASH (
      call :verify_sha256 "%BIN_DIR%\yt-dlp.exe.tmp" "!EXPECTED_YTDLP_HASH!"
      if errorlevel 1 (
        del /f /q "%BIN_DIR%\yt-dlp.exe.tmp" >nul 2>nul
        echo [ERROR] yt-dlp.exe SHA-256 verification failed! Deleted corrupted download.
      ) else (
        move /Y "%BIN_DIR%\yt-dlp.exe.tmp" "%BIN_DIR%\yt-dlp.exe" >nul
        set "YTDLP_OK=1"
        echo [OK] yt-dlp.exe downloaded and verified ^(SHA-256^).
      )
    ) else (
      move /Y "%BIN_DIR%\yt-dlp.exe.tmp" "%BIN_DIR%\yt-dlp.exe" >nul
      set "YTDLP_OK=1"
      echo [OK] yt-dlp.exe downloaded.
    )
  )
)

:: 3. Locate or download portable FFmpeg (ffmpeg.exe) using curl.exe + tar.exe (zero PowerShell)
set "FFMPEG_OK=0"
if exist "%BIN_DIR%\ffmpeg.exe" set "FFMPEG_OK=1"
if "!FFMPEG_OK!"=="0" if "%HD_TEST_PUB_DIR%"=="" (
  if exist "native_host\bin\ffmpeg.exe" (
    copy /Y "native_host\bin\ffmpeg.exe" "%BIN_DIR%\ffmpeg.exe" >nul
    set "FFMPEG_OK=1"
  )
)
if "!FFMPEG_OK!"=="0" if "%HD_TEST_PUB_DIR%"=="" (
  where ffmpeg >nul 2>nul
  if !ERRORLEVEL! EQU 0 set "FFMPEG_OK=1"
)
if "!FFMPEG_OK!"=="0" if "%HD_TEST_PUB_DIR%"=="" (
  if exist "%LOCALAPPDATA%\Microsoft\WinGet\Packages" (
    for /r "%LOCALAPPDATA%\Microsoft\WinGet\Packages" %%f in (ffmpeg.exe) do (
      if "!FFMPEG_OK!"=="0" if exist "%%~ff" (
        copy /Y "%%~dpf*" "%BIN_DIR%\" >nul 2>nul
        if exist "%BIN_DIR%\ffmpeg.exe" set "FFMPEG_OK=1"
      )
    )
  )
)

if "!FFMPEG_OK!"=="1" (
  echo [OK] Found FFmpeg.
) else (
  echo [3/3] Downloading portable FFmpeg ^(ffmpeg.exe^)...
  set "FF_ZIP=%TEMP%\hd_ffmpeg_portable.zip"
  set "FF_EXT=%TEMP%\hd_ffmpeg_portable_ext"
  if exist "!FF_ZIP!" del /f /q "!FF_ZIP!" >nul 2>nul
  if exist "!FF_EXT!" rmdir /s /q "!FF_EXT!" >nul 2>nul

  curl.exe -fL --retry 3 --retry-delay 2 --connect-timeout 15 --progress-bar -o "!FF_ZIP!" "%FF_URL_1%"
  if errorlevel 1 (
    if exist "!FF_ZIP!" del /f /q "!FF_ZIP!" >nul 2>nul
    echo       Primary mirror failed, trying backup mirror ^(gyan.dev^)...
    curl.exe -fL --retry 3 --retry-delay 2 --connect-timeout 15 --progress-bar -o "!FF_ZIP!" "%FF_URL_2%"
    if errorlevel 1 (
      if exist "!FF_ZIP!" del /f /q "!FF_ZIP!" >nul 2>nul
    )
  )

  if exist "!FF_ZIP!" (
    echo       Extracting FFmpeg archive...
    mkdir "!FF_EXT!" >nul 2>nul
    tar.exe -xf "!FF_ZIP!" -C "!FF_EXT!"
    if not errorlevel 1 (
      call :copy_ffmpeg_from_dir "!FF_EXT!" "%BIN_DIR%"
      if exist "%BIN_DIR%\ffmpeg.exe" set "FFMPEG_OK=1"
    ) else (
      echo [ERROR] Failed to extract FFmpeg archive.
    )
    del /f /q "!FF_ZIP!" >nul 2>nul
    rmdir /s /q "!FF_EXT!" >nul 2>nul
  )

  if "!FFMPEG_OK!"=="1" (
    echo [OK] FFmpeg downloaded and extracted.
  ) else (
    echo [ERROR] Could not install FFmpeg ^(ffmpeg.exe^).
    echo         Video/audio merging and fragment cutting require FFmpeg.
    echo         Please check your internet connection or VPN and re-run install.bat.
  )
)

echo.
echo ------------------------------------------------------------
echo   Component Check:
if exist "!NODE_EXE!" (echo   [OK]    Node.js : !NODE_EXE!) else (echo   [ERROR] Node.js : MISSING)
if "!YTDLP_OK!"=="1" (echo   [OK]    yt-dlp  : installed) else (echo   [ERROR] yt-dlp  : MISSING)
if "!FFMPEG_OK!"=="1" (echo   [OK]    FFmpeg  : installed) else (echo   [ERROR] FFmpeg  : MISSING)
echo ------------------------------------------------------------
echo.

if "!YTDLP_OK!"=="0" (
  echo [ERROR] Installation incomplete: yt-dlp.exe is missing.
  echo         Please check your internet connection and re-run install.bat.
  if "%HD_NO_PAUSE%"=="" pause
  exit /b 1
)
if "!FFMPEG_OK!"=="0" (
  echo [ERROR] Installation incomplete: ffmpeg.exe is missing.
  echo         Please check your internet connection and re-run install.bat.
  if "%HD_NO_PAUSE%"=="" pause
  exit /b 1
)

if not "%HD_TEST_PUB_DIR%"=="" (
  echo [OK] Test-mode binary installation verified in %PUB_DIR%.
  exit /b 0
)

"%NODE_EXE%" "native_host\register.js" %1
echo.
if "%HD_NO_PAUSE%"=="" pause
exit /b 0

:verify_sha256
set "V_FILE=%~1"
set "V_EXPECTED=%~2"
set "V_ACTUAL="
for /f "skip=1 delims=" %%h in ('certutil.exe -hashfile "%V_FILE%" SHA256 2^>nul') do (
  if not defined V_ACTUAL (
    set "V_LINE=%%h"
    set "V_LINE=!V_LINE: =!"
    set "V_ACTUAL=!V_LINE!"
  )
)
if /i "!V_ACTUAL!"=="!V_EXPECTED!" (
  exit /b 0
)
echo       Expected SHA-256: !V_EXPECTED!
echo       Actual   SHA-256: !V_ACTUAL!
exit /b 1

:copy_ffmpeg_from_dir
set "CF_SRC=%~1"
set "CF_DST=%~2"
for /r "%CF_SRC%" %%f in (ffmpeg.exe) do (
  if not exist "%CF_DST%\ffmpeg.exe" if exist "%%~ff" (
    copy /Y "%%~dpf*" "%CF_DST%\" >nul 2>nul
  )
)
exit /b 0
