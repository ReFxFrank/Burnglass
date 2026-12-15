@echo off
REM Pulse was renamed Burnglass in v2.0.0, and Burnglass was renamed Nightglass.
REM This shim keeps old scripts and shortcuts working - it runs the same server
REM as nightglass.cmd.
call "%~dp0nightglass.cmd" %*
