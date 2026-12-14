# Crea la tarea "HPC Analisis Garantias": lunes a sabado cada 5 min, 6:00-21:00. Sin admin (corre con tu usuario).
$ErrorActionPreference = 'Stop'
$vbs = Join-Path $PSScriptRoot 'correr-oculto.vbs'
$dias = 'Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $dias -At '06:00'
$rep = New-ScheduledTaskTrigger -Once -At '06:00' -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Hours 15)
$trigger.Repetition = $rep.Repetition
$accion = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B //Nologo `"$vbs`"" -WorkingDirectory $PSScriptRoot
$ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName 'HPC Analisis Garantias' -Action $accion -Trigger $trigger -Settings $ajustes -Force | Out-Null
Write-Host 'Tarea "HPC Analisis Garantias" creada: L-S cada 5 min, 6:00-21:00.' -ForegroundColor Green
