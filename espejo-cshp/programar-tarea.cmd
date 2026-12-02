@echo off
rem Crea la tarea "HPC Espejo CSHP": todos los dias, cada 5 minutos de 6:00 a 21:00 (contramedida: fuera de horario no toca CSHP)
rem Sin ventana negra: wscript abre correr.cmd oculto (correr-oculto.vbs). Si una corrida se cae, la siguiente la reemplaza.
schtasks /Create /TN "HPC Espejo CSHP" /TR "wscript.exe //B //Nologo \"%~dp0correr-oculto.vbs\"" /SC DAILY /ST 06:00 /RI 5 /DU 15:00 /F
if not %errorlevel%==0 (echo No se pudo crear la tarea & pause & exit /b 1)
powershell -NoProfile -Command "$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 7); Set-ScheduledTask -TaskName 'HPC Espejo CSHP' -Settings $s | Out-Null"
echo Tarea "HPC Espejo CSHP" creada: cada 5 minutos de 6:00 a 21:00, con o sin cargador, sin ventana negra.
pause
