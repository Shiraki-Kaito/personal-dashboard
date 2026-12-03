param(
  [Parameter(Mandatory=$true)][ValidateSet('export','verify')][string]$Action,
  [Parameter(Mandatory=$true)][string]$File,
  [string]$BackupFile
)
# Windows PowerShell 5.1で日本語を正しく読むため、UTF-8 BOM付きで保存する。
$ErrorActionPreference='Stop'
$previousOutputEncoding=$OutputEncoding
$previousConsoleEncoding=[Console]::OutputEncoding
$keyBytes=$null
$passphrase=$null
$confirmation=$null
$securePassphrase=$null
$secureConfirmation=$null
$payload=$null
try {
  # 5.1の既定ASCIIパイプで、日本語パスフレーズが別の値に変わることを防ぐ。
  $OutputEncoding=[System.Text.UTF8Encoding]::new($false)
  [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
  if($Action -eq 'verify' -and -not $BackupFile){throw 'verifyには-BackupFileを指定してください。'}
  if($Action -eq 'export' -and $BackupFile){throw 'exportには-BackupFileを指定しません。'}
  if($Action -eq 'export' -and (Test-Path -LiteralPath $File)){throw '既存の出力ファイルは上書きしません。'}
  & node (Join-Path $PSScriptRoot 'check-runtime.mjs')
  if($LASTEXITCODE -ne 0){throw '対応するNode 24を利用してください。'}
  $securePassphrase=Read-Host '鍵保管用パスフレーズ（16文字以上、再利用しない）' -AsSecureString
  $passphrase=[System.Net.NetworkCredential]::new('',$securePassphrase).Password
  if($passphrase.Length -lt 16 -or $passphrase.Length -gt 1024){throw 'パスフレーズは16〜1024文字で入力してください。'}
  $payload=@{passphrase=$passphrase}
  if($Action -eq 'export'){
    $secureConfirmation=Read-Host '同じパスフレーズをもう一度入力' -AsSecureString
    $confirmation=[System.Net.NetworkCredential]::new('',$secureConfirmation).Password
    if($passphrase -cne $confirmation){throw 'パスフレーズが一致しません。'}
    Add-Type -AssemblyName System.Security
    $keyFile=Join-Path $PSScriptRoot '..\.security-tools\backup-private\backup-key.dpapi'
    $keyBytes=[System.Security.Cryptography.ProtectedData]::Unprotect([System.IO.File]::ReadAllBytes($keyFile),$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $payload.key=[Convert]::ToBase64String($keyBytes)
  }
  $arguments=@((Join-Path $PSScriptRoot 'portable-backup-key.mjs'),$Action,$File)
  if($BackupFile){$arguments+=$BackupFile}
  $payload | ConvertTo-Json -Compress | & node @arguments
  if($LASTEXITCODE -ne 0){throw '鍵ファイルの処理は成功していません。上の案内を確認してください。'}
}finally{
  $OutputEncoding=$previousOutputEncoding
  [Console]::OutputEncoding=$previousConsoleEncoding
  if($keyBytes){[Array]::Clear($keyBytes,0,$keyBytes.Length)}
  if($securePassphrase){$securePassphrase.Dispose()}
  if($secureConfirmation){$secureConfirmation.Dispose()}
  $passphrase=$null;$confirmation=$null;$payload=$null
}
