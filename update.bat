@echo off
rem Double-click to download the latest MobyCode. Your apps are not touched.
cd /d "%~dp0"
if not exist .git (
  echo This folder was not installed with git, so it cannot update itself.
  echo See "Installing with git" in README.md.
  pause
  exit /b 1
)
taskkill /im node.exe /f >nul 2>nul
git pull --ff-only
call npm install --no-audit --no-fund
echo.
echo Updated. Double-click start.bat to run MobyCode.
pause
