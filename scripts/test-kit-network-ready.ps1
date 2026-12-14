$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'kit-network-ready.ps1')
$trace=@{attempts=0;waits=[Collections.Generic.List[int]]::new()}
$pause={param($seconds)$trace.waits.Add($seconds)}
if(!(Wait-KitPortalNetwork -Probe {$trace.attempts++;return $true} -Pause $pause)){throw 'Ready probe rejected'}
if($trace.attempts -ne 1 -or $trace.waits.Count -ne 0){throw 'Unnecessary retry'}
$trace.attempts=0;$trace.waits.Clear()
if(!(Wait-KitPortalNetwork -Probe {$trace.attempts++;return ($trace.attempts -eq 3)} -Pause $pause)){throw 'Recovery not detected'}
if($trace.attempts -ne 3 -or ($trace.waits -join ',') -ne '15,30'){throw 'Recovery wait sequence'}
$trace.attempts=0;$trace.waits.Clear()
if(Wait-KitPortalNetwork -Probe {$trace.attempts++;throw 'fixture network failure'} -Pause $pause){throw 'Failure treated as success'}
if($trace.attempts -ne 4 -or ($trace.waits -join ',') -ne '15,30,60'){throw 'Retry not bounded'}
Write-Output 'Network readiness: immediate success, delayed recovery and bounded failure passed.'

. (Join-Path $PSScriptRoot 'kit-reconnect.ps1') -Library
$trace=@{probes=0;starts=0;status='timeout'}
$probe={$trace.probes++;return $trace.status}
$start={$trace.starts++}
$job=@{ok=$false;stage='network'}
Invoke-KitReconnect $job $probe $start $false
$trace.status='ready'
Invoke-KitReconnect $job $probe $start $true
Invoke-KitReconnect @{ok=$false;stage='login'} $probe $start $false
Invoke-KitReconnect @{ok=$true;stage='complete'} $probe $start $false
if($trace.starts -or $trace.probes -ne 1){throw 'Unsafe retry'}
Invoke-KitReconnect $job $probe $start $false
if($trace.starts -ne 1){throw 'Missing recovery'}
Write-Output 'Reconnect: no login retry, network recovery starts collector once.'
