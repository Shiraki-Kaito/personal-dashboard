# Update only the DACL. Set-Acl may also attempt owner/group writes.
function Protect-KitCredentialDirectory {
  param([Parameter(Mandatory=$true)][string]$Path)
  $directory=Get-Item -LiteralPath $Path -ErrorAction Stop
  if(!$directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid credential directory'}
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl=New-Object Security.AccessControl.DirectorySecurity($directory.FullName,[Security.AccessControl.AccessControlSections]::Access)
  $acl.SetAccessRuleProtection($true,$false)
  foreach($rule in @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))){[void]$acl.RemoveAccessRuleSpecific($rule)}
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
  $directory.SetAccessControl($acl)
  $verified=New-Object Security.AccessControl.DirectorySecurity($directory.FullName,[Security.AccessControl.AccessControlSections]::Access)
  $rules=@($verified.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if(!$verified.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl'){
    throw 'Credential directory protection verification failed'
  }
}
