# Read-only transport readiness after resume: at most 153 seconds
# (4 x 12-second probes plus 15/30/60-second waits). No credentials are sent.
function Wait-KitPortalNetwork {
  param(
    [scriptblock]$Probe = {
      & curl.exe --silent --output NUL --connect-timeout 8 --max-time 12 -- https://navi.mars.kanazawa-it.ac.jp/portal/student 2>$null
      return ($LASTEXITCODE -eq 0)
    },
    [scriptblock]$Pause = {param($Seconds) Start-Sleep -Seconds $Seconds}
  )
  foreach($delaySeconds in @(0,15,30,60)) {
    if($delaySeconds -gt 0){& $Pause $delaySeconds | Out-Null}
    try {if((& $Probe) -eq $true){return $true}} catch {
      # TLS/DNS/timeouts are retried only within the same bounded readiness check.
    }
  }
  return $false
}
