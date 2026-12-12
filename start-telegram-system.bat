@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "node_modules\dotenv" (
  echo Installing Node dependencies - npm install...
  call npm install
  if errorlevel 1 (
    echo.
    echo npm install failed.
    pause
    exit /b 1
  )
)

set "LT_VENV=.libretranslate-venv"
if exist "%LT_VENV%\Scripts\libretranslate.exe" goto start_system
call :install_libretranslate

:start_system
node telegram-control-panel.js
set "exitCode=%ERRORLEVEL%"
echo.
echo מערכת Telegram הסתיימה. קוד יציאה: %exitCode%
pause
exit /b %exitCode%

rem ---------------------------------------------------------------
rem Creates .libretranslate-venv and installs LibreTranslate into it.
rem A failure here only warns: the system still starts without it.
rem ---------------------------------------------------------------
:install_libretranslate
echo.
echo LibreTranslate is not installed. Installing it now.
echo This downloads about 2 GB and can take several minutes.
echo.

set "PYTHON_CMD="
for %%V in (3.11 3.12 3.13 3.14 3.10) do (
  if not defined PYTHON_CMD (
    py -%%V -c "import sys" >nul 2>&1 && set "PYTHON_CMD=py -%%V"
  )
)
if not defined PYTHON_CMD (
  python -c "import sys; sys.exit(0 if (3,10) <= sys.version_info[:2] <= (3,14) else 1)" >nul 2>&1 && set "PYTHON_CMD=python"
)
if not defined PYTHON_CMD (
  echo WARNING: Python 3.10 - 3.14 was not found. Install Python 3.11 from
  echo https://www.python.org/downloads/ and run this script again.
  echo Continuing without LibreTranslate.
  echo.
  exit /b 1
)
echo Using %PYTHON_CMD%

if exist "%LT_VENV%" rmdir /s /q "%LT_VENV%"
%PYTHON_CMD% -m venv "%LT_VENV%" || goto lt_failed
"%LT_VENV%\Scripts\python.exe" -m pip install --upgrade pip || goto lt_failed
"%LT_VENV%\Scripts\python.exe" -m pip install libretranslate || goto lt_failed
echo.
echo LibreTranslate installed. Language models download on its first start.
echo.
exit /b 0

:lt_failed
echo.
echo WARNING: LibreTranslate installation failed - see the errors above.
echo Continuing without LibreTranslate.
echo.
exit /b 1
