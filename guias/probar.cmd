@echo off
rem Pruebas SIN cambiar nada en CSHP (doble clic)
title Probar robot de guias
cd /d "%~dp0"
echo === 1/2 Hojas de prueba en cada impresora ===
call npm run probar-impresoras
echo.
echo === 2/2 Llamadas que encontraria en produccion (no cambia nada) ===
call npm run listar:prod
echo.
echo Revisa: las hojas salieron en su impresora y CSHP_CENTRO dice el centro correcto.
pause
