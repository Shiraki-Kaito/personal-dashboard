param([Parameter(Mandatory=$true)][string]$NodePath,[switch]$Remove)
$ErrorActionPreference='Stop'
$name='PersonalDashboard-KIT-Direct-Local'
if($Remove){Unregister-ScheduledTask -TaskName $name -Confirm:$false;exit}
if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw 'Task already exists; review before changing'}
if(!(Test-Path -LiteralPath $NodePath)){throw 'Node missing'}
$job=Join-Path $PSScriptRoot 'kit-local-job.ps1'
$args='-NoProfile -WindowStyle Hidden -File "'+$job+'" -NodePath "'+$NodePath+'"'
$action=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $args -WorkingDirectory (Split-Path $PSScriptRoot -Parent)
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Hours 1)
$logon=New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
$principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 12) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger @($trigger,$logon) -Principal $principal -Settings $settings -Description 'KIT direct read; signed import when configured. VPN settings are not changed.' | Out-Null
Write-Output 'KIT local hourly task registered (logged-in user only).'
