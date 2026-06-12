@echo off
REM Register the AI Browser Native Messaging Host
REM Run this script to register the native host with Edge

setlocal

set "HOST_NAME=com.ai.browser.native"
set "SCRIPT_DIR=%~dp0"
set "HOST_PATH=%SCRIPT_DIR%run-native-host.bat"

REM Create the native messaging host manifest for Edge
set "MANIFEST_DIR=%LOCALAPPDATA%\Microsoft\Edge\User Data\NativeMessagingHosts"
if not exist "%MANIFEST_DIR%" mkdir "%MANIFEST_DIR%"

set "MANIFEST_PATH=%MANIFEST_DIR%\%HOST_NAME%.json"

echo {
echo   "name": "%HOST_NAME%",
echo   "description": "AI Browser Native Messaging Host",
echo   "path": "%HOST_PATH:\=\\%",
echo   "type": "stdio",
echo   "allowed_origins": [
echo     "chrome-extension://pmdjedbkienhgimegiebcllgmecklmna/"
echo   ]
echo } > "%MANIFEST_PATH%"

REM Register in Windows Registry for Edge
reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\%HOST_NAME%" /ve /t REG_SZ /d "%MANIFEST_PATH%" /f

echo.
echo ============================================
echo AI Browser Native Host Installer
echo ============================================
echo.
echo Manifest installed at:
echo   %MANIFEST_PATH%
echo.
echo Registry key created at:
echo   HKCU\Software\Microsoft\Edge\NativeMessagingHosts\%HOST_NAME%
echo.
echo Extension ID: pmdjedbkienhgimegiebcllgmecklmna
echo.
echo IMPORTANT: After making changes, restart Edge completely.
echo ============================================

pause
