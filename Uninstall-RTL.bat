@echo off
chcp 65001 >nul
title Antigravity Persian RTL - Uninstall Plugin ^& Restore
cd /d "%~dp0"

echo ================================================================
echo   Uninstall Antigravity Persian RTL Plugin ^& Restore Files
echo ================================================================
echo.

where node >nul 2>&1
if %ERRORLEVEL%==0 (
    node "%~dp0scripts\uninstall.mjs"
) else (
    if exist "%USERPROFILE%\.gemini\config\plugins\antigravity-persian-rtl" (
        rmdir /s /q "%USERPROFILE%\.gemini\config\plugins\antigravity-persian-rtl"
        echo Removed native plugin folder.
    )
)

where python >nul 2>&1
if %ERRORLEVEL%==0 (
    echo.
    echo Checking for any legacy v1/v2 patches to clean up...
    tasklist /FI "IMAGENAME eq Antigravity.exe" 2>nul | find /I "Antigravity.exe" >nul
    if %ERRORLEVEL%==0 (
        echo Closing running Antigravity instances to restore original files...
        taskkill /IM "Antigravity.exe" /F >nul 2>&1
        taskkill /IM "Antigravity IDE.exe" /F >nul 2>&1
        timeout /t 2 /nobreak >nul
    )
    python "%~dp0antigravity_rtl.py" restore-shortcuts
    python "%~dp0antigravity_rtl.py" restore --target all
)

echo.
echo Uninstall complete.
pause
