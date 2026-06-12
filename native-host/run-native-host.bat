@echo off
REM Launcher for AI Browser Native Messaging Host
REM This batch file is needed because Chrome/Edge native messaging
REM manifest only supports a single executable path, not arguments.
"C:\Program Files\nodejs\node.exe" "%~dp0build\native-host.js"
