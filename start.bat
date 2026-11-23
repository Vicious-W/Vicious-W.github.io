@echo off
cd /d "%~dp0"
echo Starting Night Flight on http://127.0.0.1:5180/
if not exist node_modules (
  echo Installing dependencies...
  call npm install
)
call npm run dev
pause
