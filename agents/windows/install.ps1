<#
.SYNOPSIS
  Installs the OpsBeacon agent on Windows 10/11 or Windows Server.

.EXAMPLE
  # In an elevated PowerShell:
  irm https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main/agents/windows/install.ps1 -OutFile install.ps1
  .\install.ps1 -Repo hardwaremack-prog/opsbeacon-data -Client maple-ridge-dental -Token github_pat_xxx

.PARAMETER Repo
  Private data repo (owner/name) the agent reports to.
.PARAMETER Token
  Fine-grained PAT with Contents read/write on that repo only.
.PARAMETER Client
  Client slug from config.json in the data repo.
.PARAMETER DeviceId
  Defaults to the computer name.
.PARAMETER Services
  Windows services to watch (default: Spooler, WinDefend).
.PARAMETER AllowJobs
  Allow this device to run scripts from scripts/windows/ in the data repo.
.PARAMETER IntervalMinutes
  Check-in interval (default 5).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[\w.-]+/[\w.-]+$')][string]$Repo,
  [Parameter(Mandatory)][string]$Token,
  [string]$Client,
  [ValidatePattern('^[A-Za-z0-9._-]*$')][string]$DeviceId = $env:COMPUTERNAME.ToUpper(),
  [string[]]$Services = @('Spooler', 'WinDefend'),
  [switch]$AllowJobs,
  [ValidateRange(1, 1440)][int]$IntervalMinutes = 5,
  [string]$Base = 'https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main'
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { throw 'Run this from an elevated (Administrator) PowerShell.' }

$dir = Join-Path $env:ProgramData 'OpsBeacon'
Write-Host "==> Installing OpsBeacon agent as $DeviceId -> $Repo"
New-Item -ItemType Directory -Path $dir -Force | Out-Null

# Lock the folder down: the config holds a token.
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($id in 'SYSTEM', 'Administrators') {
  $sid = if ($id -eq 'SYSTEM') { New-Object Security.Principal.SecurityIdentifier 'S-1-5-18' } else { New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544' }
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
}
Set-Acl -Path $dir -AclObject $acl

$agent = Join-Path $dir 'opsbeacon-agent.ps1'
$local = Join-Path $PSScriptRoot 'opsbeacon-agent.ps1'
if ($PSScriptRoot -and (Test-Path $local)) { Copy-Item $local $agent -Force }
else { Invoke-WebRequest "$Base/agents/windows/opsbeacon-agent.ps1" -OutFile $agent -UseBasicParsing }

[ordered]@{
  repo           = $Repo
  token          = $Token
  client         = $(if ($Client) { $Client } else { $null })
  device_id      = $DeviceId
  watch_services = $Services
  allow_jobs     = [bool]$AllowJobs
  thresholds     = @{}
} | ConvertTo-Json | Set-Content -Path (Join-Path $dir 'config.json') -Encoding UTF8

$taskName = 'OpsBeacon Agent'
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$agent`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
$boot = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger, $boot -Settings $settings -Principal $principal `
  -Description 'OpsBeacon RMM agent check-in (https://github.com/hardwaremack-prog/opsbeacon)' -Force | Out-Null

Write-Host '==> First check-in…'
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $agent
if ($LASTEXITCODE -eq 0) {
  Write-Host "==> Done. $DeviceId should appear under Devices in the console." -ForegroundColor Green
} else {
  Write-Warning "First check-in failed. See $dir\agent.log"
}
Write-Host "   Task:      Task Scheduler > '$taskName' (every $IntervalMinutes min, runs as SYSTEM)"
Write-Host "   Log:       $dir\agent.log"
Write-Host '   Uninstall: .\uninstall.ps1'
