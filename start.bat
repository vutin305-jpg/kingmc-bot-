@echo off
rem Double-click to start. Usage: start.bat [AccName1 AccName2 ...]  (commas also work)
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download the LTS version at https://nodejs.org then run this file again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing dependencies for the first time...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

if "%~1"=="" (
  call npm start
) else (
  call npm start -- "--only=%*"
)

echo.
echo The bot has stopped. Press any key to close this window.
pause >nul

