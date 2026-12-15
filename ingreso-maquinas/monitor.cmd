@echo off
rem Abre el monitor en vivo del robot de ingreso de maquinas. Cerrar esta ventana NO detiene el robot.
title Monitor - Robot de ingreso de maquinas
cd /d "%~dp0"
node ver-vivo.mjs
pause
