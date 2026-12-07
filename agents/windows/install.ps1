<#
.SYNOPSIS
  Installs the OpsBeacon agent on Windows 10/11 or Windows Server.

.DESCRIPTION
  Easiest: use Devices -> Add device in the OpsBeacon console. It builds a one-line
  command for an elevated PowerShell / Terminal (Admin) window, like:

  [Net.ServicePointManager]::SecurityProtocol='Tls12'; & ([scriptblock]::Create((irm https://raw.githubusercontent.com/CharlesPhillips3/opsbeacon/main/agents/windows/install.ps1))) -Repo OWNER/opsbeacon-data -Token github_pat_xxx -Client my-client -AllowJobs

.PARAMETER Repo
  Private data repo (owner/name) the agent reports to.
.PARAMETER Token
  Fine-grained token with Contents read/write on that repo only.
.PARAMETER Client
  Client short name from the console (e.g. maple-ridge-dental).
.PARAMETER DeviceId
  Defaults to the computer name.
.PARAMETER Services
  Extra Windows services to watch (more can be added centrally in the console).
.PARAMETER AllowJobs
  Allow this device to run scripts from scripts/windows/ in the data repo.
.PARAMETER IntervalMinutes
  Check-in interval (default 5).
.PARAMETER Base
  Where to download the agent from.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[\w.-]+/[\w.-]+$')][string]$Repo,
  [Parameter(Mandatory)][string]$Token,
  [string]$Client,
  [ValidatePattern('^[A-Za-z0-9._-]*$')][string]$DeviceId = $env:COMPUTERNAME.ToUpper(),
  [string[]]$Services = @(),
  [switch]$AllowJobs,
  [ValidateRange(1, 1440)][int]$IntervalMinutes = 5,
  [string]$Base = 'https://raw.githubusercontent.com/CharlesPhillips3/opsbeacon/main'
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Base = $Base.TrimEnd('/')

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { throw 'Run this from an elevated window: right-click Start -> Terminal (Admin).' }
if ($Token -like 'PASTE_AGENT_TOKEN*') { throw 'Paste your real agent token into the command first (Devices -> Add device in the console).' }
if (-not $DeviceId) { $DeviceId = $env:COMPUTERNAME.ToUpper() }

$dir = Join-Path $env:ProgramData 'OpsBeacon'
Write-Host "==> Installing OpsBeacon agent as $DeviceId -> $Repo"
New-Item -ItemType Directory -Path $dir -Force | Out-Null

# Lock the folder down: the config holds a token.
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($sidText in 'S-1-5-18', 'S-1-5-32-544') {
  $sid = New-Object Security.Principal.SecurityIdentifier $sidText
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
}
Set-Acl -Path $dir -AclObject $acl

$agent = Join-Path $dir 'opsbeacon-agent.ps1'
$local = $null
if ($PSScriptRoot) { $local = Join-Path $PSScriptRoot 'opsbeacon-agent.ps1' }
if ($local -and (Test-Path $local)) {
  Copy-Item $local $agent -Force
} else {
  $tmp = "$agent.new"
  Invoke-WebRequest "$Base/agents/windows/opsbeacon-agent.ps1" -OutFile $tmp -UseBasicParsing
  $errs = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($tmp, [ref]$null, [ref]$errs)
  if ($errs) { Remove-Item $tmp -Force; throw 'The downloaded agent failed a syntax check - nothing was installed.' }
  Move-Item $tmp $agent -Force
}
try { Invoke-WebRequest "$Base/agents/windows/uninstall.ps1" -OutFile (Join-Path $dir 'uninstall.ps1') -UseBasicParsing } catch { }

[ordered]@{
  repo           = $Repo
  token          = $Token
  client         = $(if ($Client) { $Client } else { $null })
  device_id      = $DeviceId
  watch_services = @($Services)
  allow_jobs     = [bool]$AllowJobs
  source         = $Base
  thresholds     = @{}
} | ConvertTo-Json | Set-Content -Path (Join-Path $dir 'config.json') -Encoding UTF8

$taskName = 'OpsBeacon Agent'
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$agent`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
$atBoot = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger, $atBoot -Settings $settings -Principal $principal `
  -Description 'OpsBeacon agent check-in (https://github.com/CharlesPhillips3/opsbeacon)' -Force | Out-Null

Write-Host '==> First check-in (takes 10-60 seconds the first time)...'
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $agent
if ($LASTEXITCODE -eq 0) {
  Write-Host "==> Done. $DeviceId should appear under Devices in the console within a minute." -ForegroundColor Green
} else {
  Write-Warning "First check-in failed. See $dir\agent.log"
}
Write-Host "   Task:      Task Scheduler > '$taskName' (every $IntervalMinutes min, runs as SYSTEM)"
Write-Host "   Log:       $dir\agent.log"
Write-Host "   Uninstall: & `"$dir\uninstall.ps1`""
