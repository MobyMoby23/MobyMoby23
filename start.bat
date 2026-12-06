@echo off
rem Double-click this file to start MobyCode.
cd /d "%~dp0"
title MobyCode

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)
where git >nul 2>nul
if errorlevel 1 (
  echo Git is not installed. Get it from https://git-scm.com/download/win and run this again.
  pause
  exit /b 1
)
where claude >nul 2>nul
if errorlevel 1 if not exist "%USERPROFILE%\.local\bin\claude.exe" (
  echo Claude Code is not installed. In PowerShell run:  irm https://claude.ai/install.ps1 ^| iex
  echo Then run "claude" once in a terminal and log in with your Claude account.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing MobyCode for the first time...
  call npm install --no-audit --no-fund
)

echo.
echo Starting MobyCode. Keep this window open while you work, and close it to stop.
node server.js
pause
