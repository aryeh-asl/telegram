@echo off
setlocal
cd /d "%~dp0"
node telegram-control-panel.js
set "exitCode=%ERRORLEVEL%"
echo.
echo מערכת Telegram הסתיימה. קוד יציאה: %exitCode%
pause
exit /b %exitCode%
