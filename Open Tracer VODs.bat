@echo off
rem Double-click to start the Tracer VODs site and open it in your browser.
rem Keep this window open while using the site; close it to stop the server.
title Tracer VODs
cd /d "%~dp0"

set URL=http://localhost:5180

rem Already running? Just open the site.
curl -s -o nul %URL%/ && (
  start "" %URL%
  exit /b
)

where node >nul 2>nul || (
  echo Node.js is not installed. Get it from https://nodejs.org and try again.
  pause
  exit /b 1
)

rem Open the browser once the server has had a moment to start.
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start "" %URL%"
node server.mjs
pause
