:: Copyright 2018 The Outline Authors
::
:: Licensed under the Apache License, Version 2.0 (the "License");
:: you may not use this file except in compliance with the License.
:: You may obtain a copy of the License at
::
::      http://www.apache.org/licenses/LICENSE-2.0
::
:: Unless required by applicable law or agreed to in writing, software
:: distributed under the License is distributed on an "AS IS" BASIS,
:: WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
:: See the License for the specific language governing permissions and
:: limitations under the License.

@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
set "ARCH=%1"
set "IP=%2"
set "SUBNET=%3"
set "GATEWAY=%4"
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"

:: The host selects repair, update or creation before elevation. Never create
:: a second root device for an existing cfw-tap adapter.
if not "%ARCH%"=="amd64" exit /b 1
set "INSTALL="
if "%5"=="configure" goto configure
set "DRIVER=%SCRIPT_DIR%tap-9.27.0"
if not exist "%DRIVER%\OemVista.inf" exit /b 1
if "%5"=="update" goto update
if not "%5"=="" exit /b 1
set "INSTALL=-Install"
goto configure

:update
:: Let Windows rank installed drivers so a newer one is never forced back.
"%SystemRoot%\System32\pnputil.exe" /add-driver "%DRIVER%\OemVista.inf" /install
if errorlevel 1 exit /b 1

:configure
start "" /wait /B "%PS%" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%SCRIPT_DIR%configure_tap_device.ps1" -IP %IP% -Subnet %SUBNET% -Gateway %GATEWAY% %INSTALL%
exit /b %errorlevel%
