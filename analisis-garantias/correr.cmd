@echo off
rem Robot Analisis de garantias: una corrida. La tarea programada lo abre oculto (correr-oculto.vbs).
rem   correr.cmd                  -> solicitudes nuevas sin analizar
rem   correr.cmd --solo 16845     -> solo esas (las vuelve a analizar)
rem   correr.cmd --historial      -> carga la huella de las fotos anteriores (primera vez)
cd /d "%~dp0"
if not exist logs mkdir logs
set PYTHONIOENCODING=utf-8
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"') do set HOY=%%i
py analizar.py %* >> "logs\consola-%HOY%.log" 2>&1
