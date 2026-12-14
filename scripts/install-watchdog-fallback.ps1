param([Parameter(Mandatory=$true)][string]$NodePath)
$ErrorActionPreference='Stop'
$name='PersonalDashboard-Watchdog-Fallback'
if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw 'Watchdog task already exists'}
$job=Join-Path $PSScriptRoot 'watchdog-fallback.mjs'
$action=New-ScheduledTaskAction -Execute (Get-Command powershell.exe).Source -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -Command "& ''' + $NodePath.Replace("'","''") + ''' ''' + $job.Replace("'","''") + '''; exit $LASTEXITCODE"') -WorkingDirectory (Split-Path $PSScriptRoot -Parent)
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(1) -RepetitionInterval (New-TimeSpan -Hours 1)
$principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
