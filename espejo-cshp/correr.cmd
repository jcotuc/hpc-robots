@echo off
rem Corre el robot una vez (~4.5 min sincronizando). Lo usa la tarea "HPC Espejo CSHP".
cd /d "%~dp0"
if not exist logs mkdir logs
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"') do set HOY=%%i
if "%HOY%"=="" set HOY=sin-fecha
node --env-file=.env espejo.mjs >> "logs\consola-%HOY%.log" 2>&1
