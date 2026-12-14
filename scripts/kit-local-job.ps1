param([Parameter(Mandatory=$true)][string]$NodePath)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'personal-dashboard-kit'
$lock=$null
$stage='lock'
$ok=$false
try {
  . (Join-Path $PSScriptRoot 'kit-credential-storage.ps1')
  Protect-KitCredentialDirectory -Path $root
  $lock=[IO.File]::Open((Join-Path $root 'direct-job.lock'),'OpenOrCreate','Write','None')
  . (Join-Path $PSScriptRoot 'kit-local-recovery.ps1')
  $boot=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')
  Initialize-KitBootState -Root $root -BootId $boot
  $stage='runtime'
  & $NodePath (Join-Path $PSScriptRoot 'check-runtime.mjs')
  if($LASTEXITCODE -ne 0){throw 'Runtime unavailable'}
  $env:PATH=(Split-Path $NodePath -Parent)+';'+$env:PATH
  $env:KIT_BASE_MCP_ENTRY=Join-Path $env:APPDATA 'npm\node_modules\kit-portal-mcp\dist\index.js'
  $stage='network'
  . (Join-Path $PSScriptRoot 'kit-network-ready.ps1')
  $connection=@{status='network'}
  if(!(Wait-KitPortalNetwork -Probe {$connection.status=Get-KitConnection;return ($connection.status -eq 'ready')})){throw 'Portal transport unavailable'}
  $stage='lock'
  Repair-KitPollLock -Root $root
  $stage='login'
  $login=& powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'kit-credential.ps1') -Action login
  if($LASTEXITCODE -ne 0 -or $login -notin @('authenticated','already-authenticated')){throw 'Login required'}
  $stage='poll'
  & $NodePath (Join-Path $PSScriptRoot 'kit-local-poll.mjs')
  if($LASTEXITCODE -ne 0){
    # A tunnel can drop after a successful login. Never retry an authentication failure here.
    $connection.status=Get-KitConnection
    if($connection.status -ne 'ready'){$stage='network'}
    throw 'Poll failed'
  }
  $ok=$true
  $stage='complete'
} catch {
  Write-Output 'KIT local job stopped; check local result or login.'
} finally {
  if($lock){
    try{
      if($stage -eq 'network'){$env:KIT_CONNECTION_REASON=$connection.status}
      $status=if($ok){'success'}else{'failure'}
      & $NodePath (Join-Path $PSScriptRoot 'kit-job-result.mjs') $status $stage
      if($LASTEXITCODE -ne 0){$ok=$false}
      # Keep collection evidence separate from delivery failure. The job lock spans both.
      if(Test-Path -LiteralPath (Join-Path $root 'import-key.dpapi')) {
        & powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'kit-import.ps1') -Action auto -NodePath $NodePath
        if($LASTEXITCODE -ne 0){$ok=$false}
      }
    }finally{$lock.Dispose()}
  }
}
if(!$ok){exit 1}
