param([Parameter(Mandatory=$true)][string]$PrivateDirectory)
$ErrorActionPreference='Stop'
# CurrentUser DPAPIで保護し、平文の鍵を引数・ログ・ファイルへ出さない。
# このコピーはWindowsアカウント/端末依存。端末喪失にも備える別保管は別途必要。
Add-Type -AssemblyName System.Security
if (-not (Test-Path -LiteralPath $PrivateDirectory)) { [void](New-Item -ItemType Directory -Path $PrivateDirectory) }
$account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$acl=Get-Acl -LiteralPath $PrivateDirectory
$acl.SetAccessRuleProtection($true,$false)
$acl.SetAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($account,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
Set-Acl -LiteralPath $PrivateDirectory -AclObject $acl
$keyPath=Join-Path $PrivateDirectory 'backup-key.dpapi'
if(Test-Path -LiteralPath $keyPath){throw '既存の鍵を上書きしません。'}
$keyBytes=[System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
try {
  $protected=[System.Security.Cryptography.ProtectedData]::Protect($keyBytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $stream=[System.IO.File]::Open($keyPath,[System.IO.FileMode]::CreateNew)
  try {$stream.Write($protected,0,$protected.Length)} finally {$stream.Dispose()}
  [Convert]::ToBase64String($keyBytes) | & npx.cmd wrangler secret put BACKUP_ENCRYPTION_KEY
  if($LASTEXITCODE -ne 0){throw '登録に失敗しました。保護済みの鍵は保持しました。再生成せず、同じ鍵で再試行してください。'}
} finally {[Array]::Clear($keyBytes,0,$keyBytes.Length)}
