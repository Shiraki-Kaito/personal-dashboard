param([ValidateSet('setup','login')][string]$Action='setup', [ValidateSet('portal','vpn')][string]$Target='portal')
$ErrorActionPreference='Stop'
$stage='storage-access'
try {
  if($env:OS -ne 'Windows_NT'){throw 'Windows required'}
  $root=Join-Path $env:LOCALAPPDATA 'personal-dashboard-kit'
  if($Action -eq 'setup'){
    if(!(Test-Path -LiteralPath $root)){New-Item -ItemType Directory -Path $root | Out-Null}
    . (Join-Path $PSScriptRoot 'kit-credential-storage.ps1')
    Protect-KitCredentialDirectory -Path $root
  }
  $file=Join-Path $root ($Target+'.dpapi')
  if($Action -eq 'setup'){
    $endpoint=$null
    if($Target -eq 'vpn'){
      $server=Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Fortinet\FortiClient\Sslvpn\Tunnels\KIT SSL-VPN' -Name Server
      if($server -notmatch '^https://'){$server='https://'+$server}
      $uri=[Uri]$server
      if($uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment){throw 'Invalid VPN endpoint'}
      Write-Host ('VPN destination: '+$uri.Authority)
      if((Read-Host 'Confirm this is your university VPN (type YES)') -cne 'YES'){throw 'Cancelled'}
      $endpoint=$uri.AbsoluteUri
    }
    $user=Read-Host ('KIT '+$Target+' user name')
    $password=Read-Host ('KIT '+$Target+' password') -AsSecureString
    $credential=New-Object System.Management.Automation.PSCredential($user,$password)
    $data=@{username=$user;password=$credential.GetNetworkCredential().Password}
    if(!$user -or !$data.password -or $user -match '[\r\n]' -or $data.password -match '[\r\n]'){throw 'Invalid input'}
    if($Target -eq 'vpn'){$data.endpoint=$endpoint}
    $json=$data|ConvertTo-Json -Compress
    $secure=ConvertTo-SecureString $json -AsPlainText -Force
    $encrypted=ConvertFrom-SecureString $secure
    [IO.File]::WriteAllText($file,$encrypted)
    $json=$null
    Write-Host 'Encrypted credential saved for this Windows user and PC only.'
    return
  }
  $stage='runtime-check'
  & node (Join-Path $PSScriptRoot 'check-runtime.mjs')
  if($LASTEXITCODE -ne 0){throw 'Node runtime required'}
  $stage='credential-decrypt'
  $secure=ConvertTo-SecureString ([IO.File]::ReadAllText($file))
  $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {$json=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}
  finally {[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}
  $stage='process-configuration'
  $start=New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName=(Get-Command node).Source
  $entryScript=if($Target -eq 'vpn'){'kit-vpn-login.mjs'}else{'kit-login.mjs'}
  $start.Arguments='"'+(Join-Path $PSScriptRoot $entryScript)+'"'
  $start.UseShellExecute=$false
  $start.CreateNoWindow=$true
  $start.RedirectStandardInput=$true
  $start.EnvironmentVariables['KIT_PORTAL_MCP_HOME']=Join-Path $root 'session'
  if($Target -eq 'portal' -and !$env:KIT_BASE_MCP_ENTRY){throw 'Set KIT_BASE_MCP_ENTRY to installed MCP dist/index.js'}
  $start.EnvironmentVariables['KIT_VPN_STATE_DIR']=$root
  $stage='login-process'
  $child=[Diagnostics.Process]::Start($start)
  try {$bytes=[Text.Encoding]::UTF8.GetBytes($json);try {$child.StandardInput.BaseStream.Write($bytes,0,$bytes.Length);$child.StandardInput.BaseStream.Flush()} finally {[Array]::Clear($bytes,0,$bytes.Length)};$child.StandardInput.Close();$json=$null;$child.WaitForExit();if($child.ExitCode -ne 0){throw 'Login failed'}}
  finally {$child.Dispose();$json=$null}
} catch {Write-Host ("KIT credential operation stopped at "+$stage+" ["+$_.Exception.GetType().Name+"]. Do not share secret values.");exit 1}
