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
