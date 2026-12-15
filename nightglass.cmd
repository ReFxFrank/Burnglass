@echo off
REM Nightglass (formerly Burnglass, formerly Pulse) - launcher (Windows).
REM Forwards all args to server.js.
REM Usage: nightglass.cmd [--port N] [--summary] [--inspect-schema]
node "%~dp0server.js" %*
