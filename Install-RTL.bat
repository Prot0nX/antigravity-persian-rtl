@echo off
chcp 65001 >nul
title Antigravity Persian RTL + Vazirmatn Native Plugin Installer (v3.0)
cd /d "%~dp0"

echo ================================================================
echo   Antigravity Persian RTL + Vazirmatn Native Plugin (v3.0)
echo   Update-Proof Sidecar Architecture (Zero app.asar Patching)
echo ================================================================
echo.

where node >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Node.js 22.13+ is required to run the native Antigravity Sidecar plugin.
    echo Please install Node.js LTS from https://nodejs.org and try again.
    pause
    exit /b 1
)

echo [1/2] Installing native plugin to "%USERPROFILE%\.gemini\config\plugins\antigravity-persian-rtl"...
node "%~dp0scripts\install.mjs"
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Plugin installation failed.
    pause
    exit /b 1
)
echo.

where python >nul 2>&1
if %ERRORLEVEL%==0 (
    if exist "%LOCALAPPDATA%\Programs\Antigravity IDE\resources\app" (
        echo [2/2] Updating Antigravity IDE styles ^(optional^)...
        python "%~dp0antigravity_rtl.py" patch --target ide --force --no-shortcuts
        echo.
    )
)

echo Setup complete!
echo Note: Antigravity loads the plugin automatically on startup.
echo If Antigravity Desktop was already open without "--remote-debugging-port=0",
echo open the "Persian RTL" pane in the sidebar and click "Relaunch" once.
echo.
pause
