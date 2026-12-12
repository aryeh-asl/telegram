@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if not exist "node_modules\dotenv" (
  echo Installing dependencies ^(npm install^)...
  call npm install
  if errorlevel 1 (
    echo.
    echo npm install failed.
    pause
    exit /b 1
  )
)
node telegram-control-panel.js
set "exitCode=%ERRORLEVEL%"
echo.
echo מערכת Telegram הסתיימה. קוד יציאה: %exitCode%
pause
exit /b %exitCode%
