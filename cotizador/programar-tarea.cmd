@echo off
rem Crea la tarea "HPC Cotizador": todos los dias cada 30 min de 6:40 a 20:40. Si el Excel no cambio, no hace nada.
rem Sin ventana negra: wscript abre correr.cmd oculto (correr-oculto.vbs).
schtasks /Create /TN "HPC Cotizador" /TR "wscript.exe //B //Nologo \"%~dp0correr-oculto.vbs\"" /SC DAILY /ST 06:40 /RI 30 /DU 14:00 /F
if not %errorlevel%==0 (echo No se pudo crear la tarea & pause & exit /b 1)
powershell -NoProfile -Command "$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10); Set-ScheduledTask -TaskName 'HPC Cotizador' -Settings $s | Out-Null"
echo Tarea "HPC Cotizador" creada: cada 30 min de 6:40 a 20:40, sin ventana negra.
pause
