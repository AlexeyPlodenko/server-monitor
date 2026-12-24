@echo off
setlocal

title ServerMonitor
cd /d "%~dp0.." || (
    echo [ERROR] Failed to change directory to "%~dp0..".
    exit /b 1
)

where node >nul 2>&1 || (
    echo [ERROR] Node.js is not installed or not in PATH.
    echo Please install Node.js ^(v22 or newer^) from https://nodejs.org/
    exit /b 1
)

if not exist "node_modules\" (
    echo Installing dependencies...
    where npm >nul 2>&1 || (
        echo [ERROR] npm is not installed or not in PATH.
        exit /b 1
    )
    call npm install || (
        echo [ERROR] Failed to install dependencies.
        exit /b 1
    )
)

if not exist "tests\" (
    mkdir "tests" || (
        echo [ERROR] Failed to create tests directory.
        exit /b 1
    )
)

if not exist "config.js" (
    echo [WARN] config.js not found. Falling back to config.example.js defaults.
)

echo Starting ServerMonitor...
node src/pinger.js
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo [ERROR] ServerMonitor exited with code %EXIT_CODE%.
)

exit /b %EXIT_CODE%
