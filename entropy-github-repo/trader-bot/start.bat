@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install it from https://nodejs.org and run start.bat again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing bot dependencies...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

if not exist .env (
  copy .env.example .env >nul
  echo Created .env from .env.example.
  echo Open .env, paste the base58 PRIVATE_KEY for a dedicated small wallet, then run start.bat again.
  pause
  exit /b 1
)

echo Starting Entropy trader bot...
node bot.mjs
echo.
echo Bot stopped.
pause
