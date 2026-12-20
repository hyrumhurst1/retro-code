@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if exist ".runtime\ready" if exist "node_modules\electron\dist\electron.exe" goto launch
echo Preparing RETRO CODE for this folder.
powershell.exe -NoProfile -NonInteractive -Command "& ([scriptblock]::Create((Get-Content -Raw -LiteralPath '.\scripts\prepare.ps1')))"
if errorlevel 1 goto failed
:launch
echo Starting RETRO CODE.
"node_modules\electron\dist\electron.exe" . %*
exit /b %errorlevel%
:failed
echo Setup stopped. Check the message above and try again.
pause
exit /b 1
