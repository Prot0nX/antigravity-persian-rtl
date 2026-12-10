@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.13+ is required in PATH.
  pause
  exit /b 1
)
start "" wscript.exe //nologo "%~dp0scripts\launch-gui.vbs"
