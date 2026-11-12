@echo off
rem SPDX-License-Identifier: Apache-2.0
rem Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\reset-startup-options-test.ps1"
if errorlevel 1 pause
