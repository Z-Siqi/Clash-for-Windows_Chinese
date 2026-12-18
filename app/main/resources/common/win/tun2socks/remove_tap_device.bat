@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
if not "%1"=="amd64" exit /b 1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%SCRIPT_DIR%tap_driver.ps1" -Action Remove
exit /b %errorlevel%
