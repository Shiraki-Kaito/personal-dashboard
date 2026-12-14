$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'kit-local-recovery.ps1')
$root=Join-Path ([IO.Path]::GetTempPath()) ('kit-recovery-'+[guid]::NewGuid())
New-Item -ItemType Directory -Path (Join-Path $root 'session') -Force|Out-Null
try {
  Initialize-KitBootState $root 'boot-a'
  foreach($name in @('direct-poll.lock','session\auto-login.lock','session\login-blocked')){[IO.File]::WriteAllText((Join-Path $root $name),'fixture')}
  Initialize-KitBootState $root 'boot-a'
  if(!(Test-Path (Join-Path $root 'direct-poll.lock'))){throw 'Same boot lock removed'}
  Initialize-KitBootState $root 'boot-b'
  if((Test-Path (Join-Path $root 'direct-poll.lock')) -or (Test-Path (Join-Path $root 'session\auto-login.lock'))){throw 'Reboot recovery failed'}
  if(!(Test-Path (Join-Path $root 'session\login-blocked'))){throw 'Authentication safety marker removed'}
  $poll=Join-Path $root 'direct-poll.lock'
  [IO.File]::WriteAllText($poll,'fixture')
  $denied=$false
  try{Repair-KitPollLock $root}catch{$denied=$true}
  if(!$denied -or !(Test-Path $poll)){throw 'Recent lock was not protected'}
  [IO.File]::SetLastWriteTimeUtc($poll,[DateTime]::UtcNow.AddMinutes(-20))
  $held=[IO.File]::Open($poll,'Open','Write','None')
  try{
    $denied=$false
    try{Repair-KitPollLock $root}catch{$denied=$true}
    if(!$denied){throw 'Active poll was not protected'}
  }finally{$held.Dispose()}
  Repair-KitPollLock $root
  if((Test-Path $poll) -or !(Test-Path ($poll+'.interrupted-*'))){throw 'Stale poll lock was not quarantined'}
  $file=Join-Path $root 'direct-job.lock'
  $handle=[IO.File]::Open($file,'OpenOrCreate','Write','None')
  try{$denied=$false;try{$other=[IO.File]::Open($file,'OpenOrCreate','Write','None');$other.Dispose()}catch{$denied=$true};if(!$denied){throw 'Concurrent job accepted'}}finally{$handle.Dispose()}
  $handle=[IO.File]::Open($file,'OpenOrCreate','Write','None');$handle.Dispose()
  Write-Output 'Recovery: same-boot safety, reboot cleanup, auth marker, exclusion and reopen passed'
}finally{
  # Only the freshly generated fixture directory may be removed.
  if((Split-Path $root -Leaf) -like 'kit-recovery-*' -and (Split-Path $root -Parent) -eq ([IO.Path]::GetTempPath()).TrimEnd('\')){Remove-Item -LiteralPath $root -Recurse -Force}
}
