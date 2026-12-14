param(
 [Parameter(Mandatory=$true)][ValidateSet('export','verify','restore-preview','restore')][string]$Action,
 [Parameter(Mandatory=$true)][string]$File,
 [string]$Confirmation
)
# ASCII prompts avoid Windows PowerShell 5.1 source-encoding ambiguity.
$ErrorActionPreference='Stop'
$priorEncoding=$OutputEncoding
$priorConsoleEncoding=[Console]::OutputEncoding
$secure=$null;$repeat=$null;$passphrase=$null;$payload=$null
try {
  if($Action -eq 'export' -and (Test-Path -LiteralPath $File)){throw 'Destination exists; no overwrite.'}
  if($Action -eq 'restore' -and $Confirmation -notmatch '^[a-f0-9]{64}$'){throw 'Run restore-preview and review the count first.'}
  if($Action -ne 'restore' -and $Confirmation){throw 'Confirmation applies only to restore.'}
  & node (Join-Path $PSScriptRoot 'check-runtime.mjs')
  if($LASTEXITCODE -ne 0){throw 'Supported Node runtime required.'}
  $OutputEncoding=[Text.UTF8Encoding]::new($false)
  [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
  $secure=Read-Host 'Backup passphrase (16+ characters; do not reuse)' -AsSecureString
  $passphrase=[Net.NetworkCredential]::new('',$secure).Password
  if($Action -eq 'export') {
    $repeat=Read-Host 'Repeat backup passphrase' -AsSecureString
    if($passphrase -cne [Net.NetworkCredential]::new('',$repeat).Password){throw 'Passphrases differ.'}
  }
  $payload=@{passphrase=$passphrase}
  $nodeArguments=@((Join-Path $PSScriptRoot 'kit-encrypted-backup.mjs'),$Action,$File)
  if($Action -eq 'restore'){$nodeArguments+=$Confirmation}
  $payload | ConvertTo-Json -Compress | & node @nodeArguments
  if($LASTEXITCODE -ne 0){throw 'Backup operation did not complete.'}
} finally {
  $OutputEncoding=$priorEncoding
  [Console]::OutputEncoding=$priorConsoleEncoding
  if($secure){$secure.Dispose()};if($repeat){$repeat.Dispose()}
  $passphrase=$null;$payload=$null
}
