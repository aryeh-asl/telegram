@echo off
setlocal
cd /d "%~dp0"
rem Creates a "Telegram System" shortcut on the desktop that runs
rem start-telegram-system.bat with the icon from assets\telegram-system-icon.ico.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop') + '\Telegram System.lnk');" ^
  "$s.TargetPath = '%~dp0start-telegram-system.bat';" ^
  "$s.WorkingDirectory = '%~dp0';" ^
  "$s.IconLocation = '%~dp0assets\telegram-system-icon.ico,0';" ^
  "$s.Save()"
if errorlevel 1 (
  echo Could not create the desktop shortcut.
) else (
  echo Shortcut "Telegram System" created on the desktop.
)
pause
