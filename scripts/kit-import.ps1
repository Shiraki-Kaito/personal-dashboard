param(
 [Parameter(Mandatory=$true)][ValidateSet('configure','send','auto')][string]$Action,
 [Parameter(Mandatory=$true)][string]$NodePath
)
# Secrets are passed only through stdin; never command arguments or console output.
$ErrorActionPreference='Stop'
$secret=$null;$plain=$null;$process=$null
function Invoke-ProtectedNode {
 param([string]$Arguments,[string]$InputText='')
 $info=New-Object Diagnostics.ProcessStartInfo
 $info.FileName=$NodePath;$info.Arguments=$Arguments;$info.UseShellExecute=$false
 $info.CreateNoWindow=$true;$info.RedirectStandardInput=$true
 $info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 $proc=New-Object Diagnostics.Process;$proc.StartInfo=$info
 try {
  [void]$proc.Start()
  $out=$proc.StandardOutput.ReadToEndAsync();$err=$proc.StandardError.ReadToEndAsync()
  $proc.StandardInput.Write($InputText);$proc.StandardInput.Close()
  if(!$proc.WaitForExit(120000)){$proc.Kill();throw 'Operation timed out'}
  $output=$out.GetAwaiter().GetResult();$discard=$err.GetAwaiter().GetResult()
  if($proc.ExitCode -ne 0){throw 'Operation failed; secret output suppressed'}
  return $output
 } finally {$proc.Dispose()}
}
try {
 & $NodePath (Join-Path $PSScriptRoot 'check-runtime.mjs')
 if($LASTEXITCODE -ne 0){throw 'Unsupported runtime'}
 $root=Join-Path $env:LOCALAPPDATA 'personal-dashboard-kit'
 . (Join-Path $PSScriptRoot 'kit-credential-storage.ps1')
 Protect-KitCredentialDirectory -Path $root
 $file=Join-Path $root 'import-key.dpapi'
 $wrangler=Join-Path (Split-Path $PSScriptRoot -Parent) 'node_modules\wrangler\bin\wrangler.js'
 if($Action -eq 'configure') {
  $names=Invoke-ProtectedNode -Arguments ('"'+$wrangler+'" secret list --name personal-dashboard') | ConvertFrom-Json
  if(!(Test-Path -LiteralPath $file)) {
   if(@($names | Where-Object {$_.name -eq 'KIT_IMPORT_KEY'}).Count){throw 'Cloud key exists but local key is missing; do not rotate automatically'}
   $bytes=New-Object byte[] 32;$rng=[Security.Cryptography.RandomNumberGenerator]::Create()
   try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
   $plain=([BitConverter]::ToString($bytes)).Replace('-','').ToLowerInvariant()
   $secret=ConvertTo-SecureString $plain -AsPlainText -Force
   [IO.File]::WriteAllText($file,(ConvertFrom-SecureString $secret))
   $secret.Dispose();$secret=$null;$plain=$null
  }
 }
 $secret=ConvertTo-SecureString ([IO.File]::ReadAllText($file))
 $plain=[Net.NetworkCredential]::new('',$secret).Password
 if($plain -notmatch '^[a-f0-9]{64}$'){throw 'Invalid local key'}
 if($Action -eq 'configure') {
  $inputText=@{KIT_IMPORT_KEY=$plain;KIT_IMPORT_SOURCE='kit-pc-owner-v1';KIT_IDENTITY_PROFILE='disabled'}|ConvertTo-Json -Compress
  $null=Invoke-ProtectedNode -Arguments ('"'+$wrangler+'" secret bulk --name personal-dashboard') -InputText $inputText
  $inputText=$null
  Write-Output 'KIT import configured. GitHub registration identity profile remains disabled.'
 } else {
  $result=Invoke-ProtectedNode -Arguments ('"'+(Join-Path $PSScriptRoot 'kit-local-upload.mjs')+'" '+$Action) -InputText $plain
  Write-Output $result
 }
} catch {
 Write-Output 'KIT import operation stopped. Secret values are suppressed; pending data is retained.'
 exit 1
} finally {
 if($secret){$secret.Dispose()};$plain=$null
}
