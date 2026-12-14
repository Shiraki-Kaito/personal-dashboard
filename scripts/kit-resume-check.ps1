param([Parameter(Mandatory=$true)][string]$NodePath,[Parameter(Mandatory=$true)][string]$BaselineFile)
$ErrorActionPreference='Stop'
if($BaselineFile -notmatch '^sleep-baseline-\d{8}-\d{6}\.json$'){throw 'Invalid baseline filename'}
$root=Join-Path $env:LOCALAPPDATA 'personal-dashboard-kit'
$baseline=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root $BaselineFile) | ConvertFrom-Json
$start=[DateTimeOffset]::Parse($baseline.RecordedAt).LocalDateTime
$evidence=@{events=@()}
# Read timestamps only. Do not print event messages or device/session details.
try {
  $events=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName=@('Microsoft-Windows-Kernel-Power','Microsoft-Windows-Power-Troubleshooter');Id=1,42,506,507;StartTime=$start} -MaxEvents 64 -ErrorAction Stop
  $evidence.events=@($events | Where-Object {$_.ProviderName -in @('Microsoft-Windows-Kernel-Power','Microsoft-Windows-Power-Troubleshooter')} | ForEach-Object {
    @{provider=$_.ProviderName;id=$_.Id;at=$_.TimeCreated.ToUniversalTime().ToString('o')}
  })
} catch {
  # Unsupported power modes and inaccessible logs remain unconfirmed.
  Write-Warning 'Sleep/resume event timestamps unavailable; do not claim verification.'
}
$evidence | ConvertTo-Json -Compress | & $NodePath (Join-Path $PSScriptRoot 'kit-resume-check.mjs') $BaselineFile
exit $LASTEXITCODE
