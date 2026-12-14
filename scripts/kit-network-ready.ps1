# Read-only transport readiness after resume: at most 153 seconds
# (4 x 12-second probes plus 15/30/60-second waits). No credentials are sent.
function Get-KitConnection {
  # Only check the configured HTTPS endpoint. Do not follow redirects or send credentials.
  $code=& curl.exe -q --silent --output NUL --connect-timeout 8 --max-time 12 --write-out '%{http_code}' -- https://navi.mars.kanazawa-it.ac.jp/portal/student
  switch($LASTEXITCODE){
    0 { if($code -in @('200','301','302','303','307','308')){return 'ready'}; return 'http' }
    6 {return 'dns'}
    28 {return 'timeout'}
    {$_ -in @(35,51,60,77)} {return 'tls'}
    default {return 'network'}
  }
}
function Wait-KitPortalNetwork {
  param(
    [scriptblock]$Probe = {
      return ((Get-KitConnection) -eq 'ready')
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
