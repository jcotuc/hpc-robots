@echo off
rem Monitor en vivo de bodega: Solicitud, Despacho y Auditor de repuestos (y la pausa de Kardex).
rem Abrirlo en la PC de bodega. Cerrar esta ventana NO detiene los robots.
cd /d "%~dp0"
title Bodega - monitor en vivo
node shared\ver-bodega.mjs
pause
