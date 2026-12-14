
param([switch]$Install,[switch]$Library)
$ErrorActionPreference='Stop'
$taskName='PersonalDashboard-KIT-Reconnect'
$collector='PersonalDashboard-KIT-Direct-Local'

function Invoke-KitReconnect {
  param($Job,[scriptblock]$Probe,[scriptblock]$Start,[bool]$Blocked)
  if($Blocked -or $Job.ok -ne $false -or $Job.stage -ne 'network'){return}
  if((& $Probe) -eq 'ready'){ & $Start }
}
if($Library){return}
if($Install){
  if(Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue){throw 'Already installed'}
  $action=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -File "'+$PSCommandPath+'"')
  $timer=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
  $subscription='<QueryList><Query Id="0" Path="Microsoft-Windows-NetworkProfile/Operational"><Select Path="Microsoft-Windows-NetworkProfile/Operational">*[System[EventID=10000]]</Select></Query></QueryList>'
  $eventClass=Get-CimClass -Namespace Root/Microsoft/Windows/TaskScheduler -ClassName MSFT_TaskEventTrigger
  $event=New-CimInstance -CimClass $eventClass -ClientOnly -Property @{Enabled=$true;Subscription=$subscription}
  $user=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
  $settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds 50) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($timer,$event) -Principal $user -Settings $settings -Description 'Check KIT portal reachability only after a network failure. Resume the existing collector on recovery.' | Out-Null
  return
}
$root=Join-Path $env:LOCALAPPDATA 'personal-dashboard-kit'
$result=Join-Path $root 'direct-job-result.json'
if(!(Test-Path -LiteralPath $result)){return}
$job=[IO.File]::ReadAllText($result)|ConvertFrom-Json
if($job.stage -ne 'network'){return}
if((Get-ScheduledTask -TaskName $collector).State -ne 'Ready'){return}
. (Join-Path $PSScriptRoot 'kit-network-ready.ps1')
$blocked=Test-Path -LiteralPath (Join-Path $root 'session/login-blocked')
Invoke-KitReconnect -Job $job -Blocked $blocked -Probe {Get-KitConnection} -Start {
  $current=[IO.File]::ReadAllText($result)|ConvertFrom-Json
  if($current.at -eq $job.at -and (Get-ScheduledTask -TaskName $collector).State -eq 'Ready'){
    Start-ScheduledTask -TaskName $collector
  }
}
