# Crea (o actualiza) la tarea programada que graba las líneas en vivo.
#   powershell -ExecutionPolicy Bypass -File tools\install-task.ps1
# Para quitarla:  Unregister-ScheduledTask -TaskName "NBA - Registrar lineas en vivo"
$ErrorActionPreference = 'Stop'
$taskName = 'NBA - Registrar lineas en vivo'
$proj = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $PSScriptRoot 'record-live.ps1'

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $launcher) `
  -WorkingDirectory $proj

# 11:00 cubre también los partidos de mediodía de fin de semana; el
# registrador espera hasta que empiecen y se cierra al terminar el último.
# Se repite cada 30 min hasta las 02:00: si el proceso muere (apagado, cierre
# de sesión), vuelve a arrancar solo. Con una instancia ya corriendo, la
# repetición se ignora; con la jornada cerrada, el registrador sale sin más.
$trigger = New-ScheduledTaskTrigger -Daily -At '11:00'
$trigger.Repetition = (New-ScheduledTaskTrigger -Once -At '11:00' `
  -RepetitionInterval (New-TimeSpan -Minutes 30) -RepetitionDuration (New-TimeSpan -Hours 15)).Repetition

$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 16) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 10)

$principal = New-ScheduledTaskPrincipal -UserId ('{0}\{1}' -f $env:USERDOMAIN, $env:USERNAME) -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
  -Principal $principal -Force `
  -Description 'Graba marcador y linea en vivo de ESPN durante los partidos NBA del dia en data/live_snapshots.jsonl' | Out-Null

Get-ScheduledTask -TaskName $taskName | Select-Object TaskName, State
Get-ScheduledTaskInfo -TaskName $taskName | Select-Object NextRunTime
