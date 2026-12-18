@echo off
cd /d "%~dp0"
node node_modules/vite/bin/vite.js build || goto fail
echo Open http://localhost:5000
node server/server.js
:fail
pause
