@echo off
rem Crea la tarea "HPC Garantias": lunes a sabado, cada 10 minutos de 7:00 a 19:00.
rem Sin ventana negra: wscript abre correr-programado.cmd oculto (correr-oculto.vbs).
rem OJO: solo en UNA PC (nunca el mismo robot en produccion en dos PCs).
schtasks /Create /TN "HPC Garantias" /TR "wscript.exe //B //Nologo \"%~dp0correr-oculto.vbs\"" /SC WEEKLY /D MON,TUE,WED,THU,FRI,SAT /ST 07:00 /RI 10 /DU 12:00 /F
if not %errorlevel%==0 (echo No se pudo crear la tarea & pause & exit /b 1)
rem Que corra tambien con bateria, no se detenga al desconectar el cargador, recupere corridas perdidas y nunca se encime
powershell -NoProfile -Command "$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1); Set-ScheduledTask -TaskName 'HPC Garantias' -Settings $s | Out-Null"
if %errorlevel%==0 (echo Tarea creada: corre cada 10 minutos de 7:00 a 19:00, lunes a sabado.) else (echo Tarea creada, pero no se pudo quitar la condicion de bateria. Quitala a mano en Programador de tareas ^> Condiciones.)
echo Para verla: Programador de tareas ^> "HPC Garantias"
pause
