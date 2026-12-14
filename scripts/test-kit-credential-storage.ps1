$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'kit-credential-storage.ps1')
$testRoot=Join-Path ([IO.Path]::GetTempPath()) ('kit-acl-fixture-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
  $owner=(Get-Acl -LiteralPath $testRoot).Owner
  Protect-KitCredentialDirectory -Path $testRoot
  Protect-KitCredentialDirectory -Path $testRoot
  if((Get-Acl -LiteralPath $testRoot).Owner -ne $owner){throw 'Owner changed'}
  $file=Join-Path $testRoot 'fixture.txt'
  [IO.File]::WriteAllText($file,'synthetic-no-secret')
  if([IO.File]::ReadAllText($file) -ne 'synthetic-no-secret'){throw 'Write/read failed'}
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
  $rules=@((Get-Acl -LiteralPath $file).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid){throw 'File inheritance failed'}
  Write-Host 'PASS: DACL-only update, repeated setup, unchanged owner, protected file inheritance.'
} finally {
  $resolved=[IO.Path]::GetFullPath($testRoot)
  $temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
  if(!$resolved.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($resolved) -notmatch '^kit-acl-fixture-[a-f0-9]{32}$'){throw 'Unsafe fixture cleanup'}
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
