@echo off
rem Instalacion SIN PowerShell (doble clic). Para PCs donde sistemas bloqueo PowerShell.
rem Instala dependencias y Chromium, descarga SumatraPDF y pregunta los datos (.env)
title Instalar robot de guias
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js no esta instalado. Instala la version LTS de https://nodejs.org & pause & exit /b 1)
echo [1/3] Instalando dependencias y Chromium (la primera vez tarda unos minutos)...
call npm install --no-audit --no-fund || (echo Fallo npm install & pause & exit /b 1)
call npx playwright install chromium || (echo Fallo la instalacion de Chromium & pause & exit /b 1)
node setup.mjs
pause
