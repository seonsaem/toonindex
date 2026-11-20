@echo off
chcp 65001 >nul
echo Starting TOONINDEX Server on http://localhost:4173 ...
cd /d "%~dp0"
node scripts\server.mjs
pause
