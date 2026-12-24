@echo off
chcp 65001 >nul
title Piri Servis Kurulum
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0kurulum\kurulum.ps1"
pause
