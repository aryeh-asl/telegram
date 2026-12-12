@echo off
setlocal
cd /d "%~dp0"
rem Creates the control panel and management shortcuts on the desktop.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-desktop-shortcuts.ps1"
if errorlevel 1 echo Could not create the desktop shortcuts.
pause
