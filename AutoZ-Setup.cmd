@echo off
title AutoZ
set URL=https://mahmoudelnemr94-ship-it.github.io/autoz-installments-demo/
set APP="%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist %APP% set APP="%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist %APP% set APP="%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not exist %APP% set APP="%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not exist %APP% set APP="%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist %APP% goto browser
start "" %APP% --app=%URL%
exit /b
:browser
start "" %URL%
exit /b
