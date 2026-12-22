@echo off
rem Corre el robot una vez. Lo usa el Programador de tareas.
rem   logs\detalle-AAAA-MM-DD.log  = todo lo que imprime el robot
rem   logs\resumen-AAAA-MM-DD.log  = una linea por llamada (lo escribe el robot)
cd /d "%~dp0"
if not exist logs mkdir logs
rem fecha con Node (no PowerShell: en algunas PCs sistemas lo bloqueo)
for /f %%i in ('node fecha.mjs') do set HOY=%%i
echo ===== %date% %time% ===== >> "logs\detalle-%HOY%.log"
node --env-file=.env imprimir-guias.mjs >> "logs\detalle-%HOY%.log" 2>&1
