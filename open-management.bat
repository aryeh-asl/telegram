@echo off
setlocal
cd /d "%~dp0"
rem Opens the management page (groups and dictionary) in the browser.
rem It is served only while the system runs, so if it does not answer,
rem start the system first from the control panel shortcut.
set "PORT=8765"
if exist ".env" (
  for /f "tokens=1,* delims==" %%A in ('findstr /b /c:"TELEGRAM_MANAGER_PORT=" ".env"') do set "PORT=%%B"
)
set "URL=http://127.0.0.1:%PORT%/"
curl.exe -s -o nul --max-time 2 "%URL%"
if errorlevel 1 (
  echo The management page is not running at %URL%
  echo Start the system from the control panel shortcut, then try again.
  pause
  exit /b 1
)
start "" "%URL%"
