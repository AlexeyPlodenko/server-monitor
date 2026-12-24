@echo off
setlocal

title ServerMonitor Queue Monitor
cd /d "%~dp0.." || (
    echo [ERROR] Failed to change directory to "%~dp0..".
    pause
    exit /b 1
)

where npm >nul 2>&1 || (
    echo [ERROR] npm is not installed or not in PATH.
    pause
    exit /b 1
)

call npm run queue:watch -- %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] Queue monitor exited with code %EXIT_CODE%.
    pause
)

exit /b %EXIT_CODE%
