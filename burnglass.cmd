@echo off
REM Burnglass was renamed Nightglass. This shim keeps old scripts and
REM shortcuts working - it runs the same server as nightglass.cmd.
call "%~dp0nightglass.cmd" %*
