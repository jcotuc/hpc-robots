@echo off
rem Robot de garantias manuales (NDC) en PRODUCCION. Se corre a mano (doble clic) y se ve el resultado.
rem   correr.cmd                       -> todas las NDC pendientes
rem   correr.cmd 16845,13456,13457     -> SOLO esas solicitudes (con o sin comillas)
chcp 65001 >nul
cd /d "%~dp0"
if not exist logs mkdir logs
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"') do set HOY=%%i
set "LISTA=%*"
set SOLO=
if defined LISTA set "LISTA=%LISTA:"=%"
if defined LISTA set "LISTA=%LISTA: =,%"
if defined LISTA set "SOLO=--solo %LISTA%"
echo ===== %date% %time% ===== >> "logs\%HOY%.log"
node --env-file=.env sync-garantias.mjs --prod --visible %SOLO% 2>&1 | powershell -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $input | Tee-Object -FilePath 'logs\%HOY%.log' -Append"
echo.
pause
