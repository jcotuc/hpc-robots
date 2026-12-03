@echo off
rem Crea la tarea "HPC Ingreso Maquinas": lunes a sabado, cada 2 minutos de 6:00 a 21:00
rem Sin ventana negra: wscript abre correr.cmd oculto (correr-oculto.vbs)
schtasks /Create /TN "HPC Ingreso Maquinas" /TR "wscript.exe //B //Nologo \"%~dp0correr-oculto.vbs\"" /SC WEEKLY /D MON,TUE,WED,THU,FRI,SAT /ST 06:00 /RI 2 /DU 15:00 /F
if not %errorlevel%==0 (echo No se pudo crear la tarea & pause & exit /b 1)
powershell -NoProfile -Command "$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30); Set-ScheduledTask -TaskName 'HPC Ingreso Maquinas' -Settings $s | Out-Null"
echo Tarea creada: "HPC Ingreso Maquinas" cada 2 minutos, L-S 6:00-21:00. Requiere AMBIENTE=prod en .env e ing_config.robot_activo = true
pause
