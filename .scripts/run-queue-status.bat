@echo off
setlocal

title ServerMonitor Queue Status
set "EXIT_CODE=0"

cd /d "%~dp0.." || (
    echo [ERROR] Failed to change directory to "%~dp0..".
    set "EXIT_CODE=1"
    goto :end
)

where npm >nul 2>&1 || (
    echo [ERROR] npm is not installed or not in PATH.
    set "EXIT_CODE=1"
    goto :end
)

call npm run queue:status
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo [ERROR] Queue status exited with code %EXIT_CODE%.
)

:end
echo.
pause
exit /b %EXIT_CODE%
