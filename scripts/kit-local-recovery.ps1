# Caller holds the job's OS-owned exclusive handle.
function Initialize-KitBootState([string]$Root,[string]$BootId){
  $path=Join-Path $Root 'direct-job-boot.txt'
  if(Test-Path -LiteralPath $path){
    if([IO.File]::ReadAllText($path) -ne $BootId){
      # An OS reboot proves old processes ended. Keep uncertain-authentication markers.
      foreach($relative in @('direct-poll.lock','session\auto-login.lock')){
        $file=Join-Path $Root $relative
        if(Test-Path -LiteralPath $file){Remove-Item -LiteralPath $file}
      }
    }
  }
  [IO.File]::WriteAllText($path,$BootId)
}

# Only called under the direct-job OS lock. Never clear a login marker.
function Repair-KitPollLock([string]$Root){
  $path=Join-Path $Root 'direct-poll.lock'
  if(!(Test-Path -LiteralPath $path)){return}
  $item=Get-Item -LiteralPath $path
  if($item.LastWriteTimeUtc -gt [DateTime]::UtcNow.AddMinutes(-15)){throw 'Recent poll lock'}
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected poll lock'}
  $workers=Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop
  foreach($worker in $workers){
    if(!$worker.CommandLine -or $worker.CommandLine -match 'kit-local-poll[.]mjs'){throw 'Poll may still be running'}
  }
  $handle=[IO.File]::Open($path,'Open','Read','None')
  $handle.Dispose()
  [IO.File]::Move($path,($path+'.interrupted-'+[guid]::NewGuid().ToString('N')))
}
