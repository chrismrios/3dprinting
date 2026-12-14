@echo off
cd /d "%~dp0"
if not exist node_modules call npm ci --ignore-scripts
start "" http://localhost:3456
node server/index.js
