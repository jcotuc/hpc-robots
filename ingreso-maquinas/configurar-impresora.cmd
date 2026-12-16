@echo off
rem Elige la impresora de la hoja de diagnostico (guarda IMPRESORA_DIAGNOSTICO en .env). No necesita admin.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0configurar-impresora.ps1"
pause
