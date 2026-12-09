@echo off
rem Corrida de la tarea programada "HPC Garantias" (sin ventana, sin pause, navegador oculto).
rem Si una corrida se detiene por un problema, queda en pausa (.pausa-garantias) hasta que alguien corra correr.cmd a mano.
chcp 65001 >nul
cd /d "%~dp0"
if not exist logs mkdir logs
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"') do set HOY=%%i
echo ===== %date% %time% (programado) ===== >> "logs\%HOY%.log"
node --env-file=.env sync-garantias.mjs --prod --programado >> "logs\%HOY%.log" 2>&1
