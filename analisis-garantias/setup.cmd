@echo off
rem Instala las librerias de Python (sin admin) y crea .env si no existe
cd /d "%~dp0"
py -m pip install --user -r requirements.txt
if not exist .env copy .env.example .env >nul && echo Se creo .env: llenalo con notepad .env
pause
