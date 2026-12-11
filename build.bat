@echo off
cd /d "%~dp0"
set "PATH=%PATH%;%ProgramFiles%\nodejs"
echo Step 1 of 2: downloading packages...
call npm install
if errorlevel 1 goto fail
echo Step 2 of 2: building the installer...
call npm run dist
if errorlevel 1 goto fail
echo.
echo Done. Run Miracle-Torrent-Setup.exe in the dist folder.
start "" "%~dp0dist"
pause
exit /b 0
:fail
echo.
echo Build failed. Send a screenshot of this window.
pause
exit /b 1
