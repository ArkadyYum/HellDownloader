@echo off
setlocal EnableDelayedExpansion
title HellDownloader - Uninstaller

echo ============================================================
echo   HellDownloader - Uninstaller
echo ============================================================
echo.

set "HOST_NAME=com.vibecoding.videoclipper"
set "PUB_DIR=%PUBLIC%\HellDownloader"
if "%PUBLIC%"=="" set "PUB_DIR=C:\Users\Public\HellDownloader"
set "PRIV_DIR=%LOCALAPPDATA%\HellDownloader"

echo [1/3] Removing Native Messaging Host registry keys...
reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\%HOST_NAME%" /f >nul 2>nul
reg delete "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\%HOST_NAME%" /f >nul 2>nul
reg delete "HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\%HOST_NAME%" /f >nul 2>nul
reg delete "HKCU\Software\Chromium\NativeMessagingHosts\%HOST_NAME%" /f >nul 2>nul
reg delete "HKCU\Software\Yandex\YandexBrowser\NativeMessagingHosts\%HOST_NAME%" /f >nul 2>nul
reg delete "HKCU\Software\Opera Software\NativeMessagingHosts\%HOST_NAME%" /f >nul 2>nul
reg delete "HKCU\Software\Vivaldi\NativeMessagingHosts\%HOST_NAME%" /f >nul 2>nul

echo [2/3] Removing runtime files from %PUB_DIR%...
if exist "%PUB_DIR%" (
  icacls.exe "%PUB_DIR%" /reset /T /C /Q >nul 2>nul
  rmdir /S /Q "%PUB_DIR%" >nul 2>nul
)
if exist "C:\Users\Public\DevilDownload" (
  rmdir /S /Q "C:\Users\Public\DevilDownload" >nul 2>nul
)

echo [3/3] Removing user settings, cookies, and history from %PRIV_DIR%...
if not "%LOCALAPPDATA%"=="" if exist "%PRIV_DIR%" (
  rmdir /S /Q "%PRIV_DIR%" >nul 2>nul
)

echo.
echo ============================================================
echo   HellDownloader has been completely removed!
echo   To remove the extension icon from your browser:
echo   Open chrome://extensions/ and click "Remove" on HellDownloader.
echo ============================================================
echo.
pause
