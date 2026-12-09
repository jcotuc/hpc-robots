@echo off
rem Monitor en vivo del robot de garantias (NDC). Abrirlo en la PC que tiene la tarea "HPC Garantias".
rem Cerrar esta ventana NO detiene el robot.
chcp 65001 >nul
cd /d "%~dp0"
title Garantias - monitor en vivo
node shared\ver-garantias.mjs
pause
