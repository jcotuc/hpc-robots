@echo off
rem Robot de garantias manuales (NDC) en PRODUCCION. Se corre a mano (doble clic) y se ve el resultado.
rem   correr.cmd                  -> todas las NDC pendientes
rem   correr.cmd 16845,13456      -> SOLO esas solicitudes
cd /d "%~dp0"
if not exist logs mkdir logs
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"') do set HOY=%%i
set SOLO=
if not "%~1"=="" set SOLO=--solo %~1
echo ===== %date% %time% ===== >> "logs\%HOY%.log"
node --env-file=.env sync-garantias.mjs --prod --visible %SOLO% 2>&1 | powershell -NoProfile -Command "$input | Tee-Object -FilePath 'logs\%HOY%.log' -Append"
echo.
pause
