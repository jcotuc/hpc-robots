@echo off
rem Pide al robot de garantias que se detenga al terminar el ticket que esta haciendo (no deja ninguno a medias).
rem Sirve para la corrida a mano y para la tarea programada (oculta). La siguiente corrida arranca normal.
cd /d "%~dp0"
echo parar> .parar
echo Listo: el robot se detiene al terminar el ticket actual. Las que faltan quedan en la cola.
pause
