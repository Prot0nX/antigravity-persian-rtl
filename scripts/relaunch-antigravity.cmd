@echo off
setlocal DisableDelayedExpansion
title Persian RTL - Restarting Antigravity
set "WORKER=%~dp0relaunch-worker.mjs"
set "JOB=%~1"
if "%JOB%"=="" set "JOB=%USERPROFILE%\.gemini\antigravity\plugin_data\antigravity-persian-rtl\relaunch-job.json"
if not exist "%JOB%" exit /b 2
set "AGY_RTL_FROM_CMD=1"
where node.exe >nul 2>&1
if not errorlevel 1 (
  node.exe "%WORKER%" "%JOB%"
  exit /b %ERRORLEVEL%
)
if exist "%APPDATA%\Antigravity\bin\agy-node.cmd" (
  call "%APPDATA%\Antigravity\bin\agy-node.cmd" "%WORKER%" "%JOB%"
  exit /b %ERRORLEVEL%
)
if exist "%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe" "%WORKER%" "%JOB%"
  exit /b %ERRORLEVEL%
)
exit /b 1
