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
