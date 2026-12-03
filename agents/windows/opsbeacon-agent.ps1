<#
.SYNOPSIS
  OpsBeacon agent for Windows 10/11 and Windows Server. One run = one check-in.

.DESCRIPTION
  Installed by install.ps1 as a SYSTEM scheduled task that runs every 5 minutes.
  Works on the built-in Windows PowerShell 5.1 - nothing extra to install.

  Each run:
    1. Collects health: CPU, memory, disks, uptime, IPs, logged-in user,
       Defender + firewall state, pending reboot, pending Windows updates (cached 6h),
       watched services.
    2. Evaluates checks against thresholds -> alerts.
    3. Writes devices/<id>.json to the data repo (keeps ~4h of history).
    4. If AllowJobs is on, runs queued jobs from jobs/<id>/ using scripts from
       scripts/windows/ in the same repo and writes results back.

  Config: C:\ProgramData\OpsBeacon\config.json (ACL: SYSTEM + Administrators only).
#>
[CmdletBinding()]
param(
  [string]$ConfigPath = "$env:ProgramData\OpsBeacon\config.json",
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$Version = '1.0.0'
$StateDir = Split-Path $ConfigPath
$StatePath = Join-Path $StateDir 'state.json'
$LogPath = Join-Path $StateDir 'agent.log'
$HistoryPoints = 48
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Write-Log([string]$msg) {
  $line = "{0:u} {1}" -f (Get-Date), $msg
  Write-Host $line
  try {
    if ((Test-Path $LogPath) -and (Get-Item $LogPath).Length -gt 1MB) { Move-Item $LogPath "$LogPath.1" -Force }
    Add-Content -Path $LogPath -Value $line
  } catch { }
}

function Get-IsoNow { (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }

# ------------------------------------------------------------------ GitHub API
function Invoke-GitHub {
  param([string]$Method, [string]$Path, $Body = $null, [switch]$Allow404)
  $headers = @{
    Authorization          = "Bearer $($script:Config.token)"
    Accept                 = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
    'User-Agent'           = "opsbeacon-agent/$Version"
  }
  $uri = "https://api.github.com$Path"
  try {
    if ($null -ne $Body) {
      $json = $Body | ConvertTo-Json -Depth 10 -Compress
      return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($json)) -ContentType 'application/json; charset=utf-8' -UseBasicParsing
    }
    return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers -UseBasicParsing
  } catch {
    $code = $null
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    if ($Allow404 -and $code -eq 404) { return $null }
    throw "GitHub $code on $Method ${Path}: $($_.Exception.Message)"
  }
}

function Read-RepoText([string]$Path) {
  $f = Invoke-GitHub -Method GET -Path "/repos/$($script:Config.repo)/contents/$Path" -Allow404
  if (-not $f -or $f -is [array]) { return $null }
  $bytes = [Convert]::FromBase64String(($f.content -replace '\s', ''))
  return [pscustomobject]@{ Text = [Text.Encoding]::UTF8.GetString($bytes); Sha = $f.sha }
}

function Write-RepoText([string]$Path, [string]$Text, [string]$Message, [string]$Sha) {
  $body = @{ message = $Message; content = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Text)) }
  if ($Sha) { $body.sha = $Sha }
  try {
    Invoke-GitHub -Method PUT -Path "/repos/$($script:Config.repo)/contents/$Path" -Body $body | Out-Null
  } catch {
    if ("$_" -match 'GitHub (409|422)') {
      # sha went stale -> refetch once and retry
      $fresh = Read-RepoText $Path
      if ($fresh) { $body.sha = $fresh.Sha } else { $body.Remove('sha') }
      Invoke-GitHub -Method PUT -Path "/repos/$($script:Config.repo)/contents/$Path" -Body $body | Out-Null
    } else { throw }
  }
}

# ------------------------------------------------------------------ collectors
function Get-CpuPercent {
  try {
    $s = Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average
    if ($null -ne $s.Average) { return [math]::Round($s.Average, 1) }
  } catch { }
  try { return [math]::Round((Get-Counter '\Processor(_Total)\% Processor Time' -SampleInterval 1 -MaxSamples 1).CounterSamples[0].CookedValue, 1) } catch { return 0 }
}

function Get-Disks {
  Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object { $_.Size -gt 512MB } | ForEach-Object {
    $used = $_.Size - $_.FreeSpace
    [ordered]@{
      mount    = $_.DeviceID
      fs       = $_.FileSystem
      label    = $_.VolumeName
      total_gb = [math]::Round($_.Size / 1e9, 1)
      used_gb  = [math]::Round($used / 1e9, 1)
      free_gb  = [math]::Round($_.FreeSpace / 1e9, 1)
      percent  = [math]::Round(100 * $used / $_.Size, 1)
    }
  }
}

function Get-Ips {
  try {
    @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
      Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
      Select-Object -ExpandProperty IPAddress)
  } catch {
    @(Get-CimInstance Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' | ForEach-Object { $_.IPAddress } | Where-Object { $_ -match '^\d+\.' })
  }
}

function Test-PendingReboot {
  $keys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending',
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'
  )
  foreach ($k in $keys) { if (Test-Path $k) { return $true } }
  try {
    $p = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction Stop
    if ($p.PendingFileRenameOperations) { return $true }
  } catch { }
  return $false
}

function Get-PendingUpdates($state) {
  # The Windows Update COM search is slow, so only run it every 6 hours.
  if ($state.updates -and ((Get-Date) - [datetime]$state.updates._ts).TotalHours -lt 6) {
    return [ordered]@{ pending = $state.updates.pending; checked_at = $state.updates.checked_at }
  }
  $pending = $null
  try {
    $searcher = (New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
    $pending = $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'").Updates.Count
  } catch { Write-Log "update scan failed: $($_.Exception.Message)" }
  $now = Get-IsoNow
  $state.updates = [ordered]@{ pending = $pending; checked_at = $now; _ts = (Get-Date).ToString('o') }
  return [ordered]@{ pending = $pending; checked_at = $now }
}

function Get-Security {
  $av = $null; $fw = $null
  try { $mp = Get-MpComputerStatus -ErrorAction Stop; $av = [bool]($mp.AntivirusEnabled -and $mp.RealTimeProtectionEnabled) } catch { }
  try { $fw = [bool](@(Get-NetFirewallProfile -ErrorAction Stop | Where-Object { $_.Enabled }).Count -eq 3) } catch { }
  [ordered]@{ av_enabled = $av; firewall_enabled = $fw }
}

function Get-WatchedServices($names) {
  foreach ($n in $names) {
    $s = Get-Service -Name $n -ErrorAction SilentlyContinue
    [ordered]@{ name = $n; status = $(if ($s) { "$($s.Status)".ToLower() } else { 'not installed' }) }
  }
}

# ------------------------------------------------------------------ checks
function Get-Alerts($dev, $history, $th) {
  $alerts = New-Object System.Collections.ArrayList
  $recent = @($history | Select-Object -Last $th.cpu_samples | ForEach-Object { $_.cpu })
  if ($recent.Count -ge $th.cpu_samples -and ($recent | Measure-Object -Minimum).Minimum -ge $th.cpu_percent) {
    [void]$alerts.Add([ordered]@{ check = 'cpu'; severity = 'warning'; message = "CPU above $($th.cpu_percent)% for $($th.cpu_samples) consecutive check-ins" })
  }
  if ($dev.memory.percent -ge $th.memory_percent) {
    [void]$alerts.Add([ordered]@{ check = 'memory'; severity = 'warning'; message = "Memory at $($dev.memory.percent)%" })
  }
  foreach ($d in $dev.disks) {
    $sev = $null
    if ($d.percent -ge $th.disk_crit_percent) { $sev = 'critical' } elseif ($d.percent -ge $th.disk_warn_percent) { $sev = 'warning' }
    if ($sev) { [void]$alerts.Add([ordered]@{ check = "disk:$($d.mount)"; severity = $sev; message = "Disk $($d.mount) is $([math]::Round($d.percent))% full ($($d.free_gb) GB free)" }) }
  }
  if ($dev.security.av_enabled -eq $false) {
    [void]$alerts.Add([ordered]@{ check = 'av'; severity = 'critical'; message = 'Microsoft Defender real-time protection is OFF' })
  }
  if ($dev.security.firewall_enabled -eq $false) {
    [void]$alerts.Add([ordered]@{ check = 'firewall'; severity = 'warning'; message = 'Windows Firewall is off on one or more profiles' })
  }
  foreach ($s in $dev.services) {
    if ($s.status -ne 'running') { [void]$alerts.Add([ordered]@{ check = "service:$($s.name)"; severity = 'critical'; message = "Service $($s.name) is $($s.status)" }) }
  }
  if ($dev.reboot_required -and $dev.uptime_sec -gt ($th.reboot_days * 86400)) {
    [void]$alerts.Add([ordered]@{ check = 'reboot'; severity = 'warning'; message = "Reboot pending; up $([math]::Floor($dev.uptime_sec / 86400)) days" })
  }
  return $alerts.ToArray()
}

# ------------------------------------------------------------------ jobs
function Invoke-Jobs($deviceId) {
  $listing = Invoke-GitHub -Method GET -Path "/repos/$($script:Config.repo)/contents/jobs/$deviceId" -Allow404
  if (-not $listing) { return 0 }
  $ran = 0
  foreach ($f in ($listing | Where-Object { $_.name -like '*.json' } | Sort-Object name)) {
    $file = Read-RepoText $f.path
    if (-not $file) { continue }
    try { $job = $file.Text | ConvertFrom-Json } catch { continue }
    if ($job.status -ne 'queued') { continue }
    $out = [ordered]@{}
    $job.PSObject.Properties | ForEach-Object { $out[$_.Name] = $_.Value }
    $out.started_at = Get-IsoNow
    $scriptName = "$($job.script)"
    if ($scriptName -notmatch '^[A-Za-z0-9._-]+\.ps1$') {
      $out.status = 'failed'; $out.exit_code = -1; $out.output = "Rejected script name: $scriptName"
    } else {
      $src = Read-RepoText "scripts/windows/$scriptName"
      if (-not $src) {
        $out.status = 'failed'; $out.exit_code = -1; $out.output = "scripts/windows/$scriptName not found in repo"
      } else {
        Write-Log "running job $($job.id) ($scriptName)"
        $tmp = Join-Path $StateDir "job-$([guid]::NewGuid().ToString('N')).ps1"
        Set-Content -Path $tmp -Value $src.Text -Encoding UTF8
        $timeout = if ($script:Config.job_timeout_sec) { [int]$script:Config.job_timeout_sec } else { 300 }
        $outFile = "$tmp.out"; $errFile = "$tmp.err"
        $p = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
          -ArgumentList '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$tmp`"" `
          -RedirectStandardOutput $outFile -RedirectStandardError $errFile -PassThru
        $null = $p.Handle  # PS 5.1: cache the handle so ExitCode is populated
        if (-not $p.WaitForExit($timeout * 1000)) {
          try { $p.Kill() } catch { }
          $code = -1; $text = "Timed out after ${timeout}s"
        } else {
          $code = $p.ExitCode
          $text = (Get-Content $outFile -Raw -ErrorAction SilentlyContinue) + (Get-Content $errFile -Raw -ErrorAction SilentlyContinue)
        }
        Remove-Item $tmp, $outFile, $errFile -Force -ErrorAction SilentlyContinue
        if ($null -eq $text) { $text = '' }
        if ($text.Length -gt 20000) { $text = $text.Substring($text.Length - 20000) }
        $out.status = $(if ($code -eq 0) { 'done' } else { 'failed' }); $out.exit_code = $code; $out.output = $text
      }
    }
    $out.finished_at = Get-IsoNow
    $out.agent_version = $Version
    Write-RepoText $f.path ($out | ConvertTo-Json -Depth 5) "Job $($job.id) $($out.status) on $deviceId" $file.Sha
    $ran++
  }
  return $ran
}

# ------------------------------------------------------------------ main
try {
  $script:Config = Get-Content $ConfigPath -Raw | ConvertFrom-Json
  $deviceId = if ($Config.device_id) { $Config.device_id } else { $env:COMPUTERNAME.ToUpper() }

  $state = @{}
  if (Test-Path $StatePath) {
    try { (Get-Content $StatePath -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $state[$_.Name] = $_.Value } } catch { }
  }

  $th = @{ cpu_percent = 90; cpu_samples = 3; memory_percent = 95; disk_warn_percent = 85; disk_crit_percent = 92; reboot_days = 7 }
  if ($Config.thresholds) { $Config.thresholds.PSObject.Properties | ForEach-Object { $th[$_.Name] = $_.Value } }

  $os = Get-CimInstance Win32_OperatingSystem
  $cs = Get-CimInstance Win32_ComputerSystem
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  $boot = $os.LastBootUpTime.ToUniversalTime()
  $totalMb = [math]::Round($os.TotalVisibleMemorySize / 1024)
  $freeMb = [math]::Round($os.FreePhysicalMemory / 1024)
  $osName = "$($os.Caption)".Replace('Microsoft ', '')
  try { $dv = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop).DisplayVersion; if ($dv) { $osName = "$osName $dv" } } catch { }

  $dev = [ordered]@{
    id              = $deviceId
    hostname        = $env:COMPUTERNAME
    client          = $Config.client
    platform        = 'windows'
    os              = $osName
    os_build        = $os.BuildNumber
    model           = "$($cs.Manufacturer) $($cs.Model)".Trim()
    serial          = (Get-CimInstance Win32_BIOS).SerialNumber
    agent_version   = $Version
    last_seen       = Get-IsoNow
    boot_time       = $boot.ToString('yyyy-MM-ddTHH:mm:ssZ')
    uptime_sec      = [int]((Get-Date).ToUniversalTime() - $boot).TotalSeconds
    logged_in_user  = $(if ($cs.UserName) { ($cs.UserName -split '\\')[-1] } else { $null })
    cpu             = [ordered]@{ model = "$($cpu.Name)".Trim(); cores = [int]$cs.NumberOfLogicalProcessors; percent = Get-CpuPercent }
    memory          = [ordered]@{ total_mb = $totalMb; used_mb = $totalMb - $freeMb; percent = [math]::Round(100 * ($totalMb - $freeMb) / $totalMb, 1) }
    disks           = @(Get-Disks)
    network         = [ordered]@{ ips = @(Get-Ips) }
    temperature_c   = $null
    updates         = Get-PendingUpdates $state
    reboot_required = Test-PendingReboot
    services        = @(Get-WatchedServices @($Config.watch_services | Where-Object { $_ }))
    security        = Get-Security
    allow_jobs      = [bool]$Config.allow_jobs
  }

  $history = @()
  if ($state.history) { $history = @($state.history) }
  $maxDisk = ($dev.disks | ForEach-Object { $_.percent } | Measure-Object -Maximum).Maximum
  $history += [ordered]@{ t = $dev.last_seen; cpu = $dev.cpu.percent; mem = $dev.memory.percent; disk = [double]$maxDisk }
  $history = @($history | Select-Object -Last $HistoryPoints)
  $state.history = $history
  $dev.history = $history
  $dev.alerts = @(Get-Alerts $dev $history $th)

  $json = $dev | ConvertTo-Json -Depth 6
  if ($DryRun) {
    $json
  } else {
    $path = "devices/$deviceId.json"
    $existing = Read-RepoText $path
    Write-RepoText $path $json "Check-in $deviceId" $(if ($existing) { $existing.Sha } else { $null })
    Write-Log "checked in: cpu $($dev.cpu.percent)% mem $($dev.memory.percent)% alerts $($dev.alerts.Count)"
    if ($Config.allow_jobs) {
      $n = Invoke-Jobs $deviceId
      if ($n) { Write-Log "ran $n job(s)" }
    }
  }
  $state | ConvertTo-Json -Depth 6 | Set-Content -Path $StatePath -Encoding UTF8
  exit 0
} catch {
  Write-Log "error: $($_.Exception.Message)"
  exit 1
}
