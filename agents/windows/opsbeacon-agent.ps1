<#
.SYNOPSIS
  OpsBeacon agent for Windows 10/11 and Windows Server. One run = one check-in.

.DESCRIPTION
  Installed by install.ps1 as a SYSTEM scheduled task that runs every 5 minutes.
  Works on the built-in Windows PowerShell 5.1 - nothing extra to install.

  Each run:
    1. Reads its monitoring settings (thresholds, watched services, network checks)
       from config.json in the data repo - managed from the OpsBeacon console.
    2. Collects health: CPU, memory, disks + disk health, uptime, IPs, signed-in user,
       antivirus (Defender or third-party), firewall, BitLocker, pending reboot,
       pending Windows updates with names (cached 6h), watched services, network checks.
    3. Evaluates checks against thresholds -> alerts.
    4. Writes devices/<id>.json (4 h of metrics + 30-day disk trend).
    5. Once a day writes inventory/<id>.json (hardware + installed software).
    6. If AllowJobs is on, runs queued jobs from jobs/<id>/ using scripts from
       scripts/windows/ in the same repo and writes the results back.

  Config: C:\ProgramData\OpsBeacon\config.json (ACL: SYSTEM + Administrators only).
#>
[CmdletBinding()]
param(
  [string]$ConfigPath = "$env:ProgramData\OpsBeacon\config.json",
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$Version = '2.0.0'
$StateDir = Split-Path $ConfigPath
$StatePath = Join-Path $StateDir 'state.json'
$LogPath = Join-Path $StateDir 'agent.log'
$HistoryPoints = 48
$TrendDays = 30
$DefaultThresholds = @{ cpu_percent = 90; cpu_samples = 3; memory_percent = 95; disk_warn_percent = 85; disk_crit_percent = 92;
  temp_warn_c = 75; temp_crit_c = 82; reboot_days = 7; av_signature_days = 3; probe_failures = 2 }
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

function ConvertTo-Hash($o) {
  if ($o -is [hashtable]) { return $o }
  $h = @{}
  if ($o) { $o.PSObject.Properties | ForEach-Object { $h[$_.Name] = $_.Value } }
  return $h
}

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
      $json = $Body | ConvertTo-Json -Depth 12 -Compress
      return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($json)) -ContentType 'application/json; charset=utf-8' -UseBasicParsing
    }
    return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers -UseBasicParsing
  } catch {
    $code = $null
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    if ($Allow404 -and $code -eq 404) { return $null }
    $hint = ''
    if ($code -eq 401) { $hint = ' (the agent token was rejected - it may have expired or been deleted)' }
    throw "GitHub $code on $Method ${Path}${hint}: $($_.Exception.Message)"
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

# ------------------------------------------------------------------ central settings
function Merge-Policy($local, $repoCfg, [string]$deviceId, [string]$client) {
  $th = @{}
  foreach ($k in $DefaultThresholds.Keys) { $th[$k] = $DefaultThresholds[$k] }
  $apply = { param($obj) if ($obj) { $obj.PSObject.Properties | ForEach-Object { $th[$_.Name] = $_.Value } } }
  & $apply $local.thresholds
  $pol = $null; $cl = $null; $own = $null
  if ($repoCfg) { $pol = $repoCfg.policy }
  if ($pol) {
    & $apply $pol.thresholds
    if ($pol.clients -and $client) { $cl = $pol.clients.$client }
    if ($pol.devices) { $own = $pol.devices.$deviceId }
  }
  if ($cl) { & $apply $cl.thresholds }
  if ($own) { & $apply $own.thresholds }
  $svc = New-Object System.Collections.ArrayList
  $add = { param($list) foreach ($s in @($list)) { if ($s -and -not $svc.Contains([string]$s)) { [void]$svc.Add([string]$s) } } }
  & $add $local.watch_services
  if ($pol -and $pol.watch_services) { & $add $pol.watch_services.windows }
  if ($cl -and $cl.watch_services) { & $add $cl.watch_services.windows }
  if ($own) { & $add $own.watch_services }
  $probes = @()
  if ($own -and $own.probes) { $probes = @($own.probes | Where-Object { $_.host -and ("$($_.host)" -match '^[A-Za-z0-9.:_-]{1,253}$') }) }
  return [pscustomobject]@{ thresholds = $th; services = @($svc); probes = $probes }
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

function Get-DiskHealth {
  $out = @()
  try {
    $out += @(Get-PhysicalDisk -ErrorAction Stop | ForEach-Object {
        [ordered]@{ name = "$($_.FriendlyName)".Trim(); media = "$($_.MediaType)"; health = "$($_.HealthStatus)"; size_gb = [math]::Round($_.Size / 1e9, 1) } })
    $out += @(Get-VirtualDisk -ErrorAction SilentlyContinue | ForEach-Object {
        [ordered]@{ name = "Storage space $($_.FriendlyName)"; media = 'Virtual'; health = "$($_.HealthStatus)"; size_gb = [math]::Round($_.Size / 1e9, 1) } })
  } catch { }
  return $out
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
  # The Windows Update search is slow, so only run it every 6 hours.
  $cached = $state.updates
  if ($cached -and $cached._ts) {
    try {
      if (((Get-Date) - [datetime]$cached._ts).TotalHours -lt 6) {
        $t = @()
        if ($cached.titles) { $t = @($cached.titles) }
        return [ordered]@{ pending = $cached.pending; titles = $t; checked_at = $cached.checked_at }
      }
    } catch { }
  }
  $pending = $null; $titles = @()
  try {
    $searcher = (New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
    $res = $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'")
    $pending = $res.Updates.Count
    $titles = @($res.Updates | Select-Object -First 30 | ForEach-Object { "$($_.Title)" })
  } catch { Write-Log "update scan failed: $($_.Exception.Message)" }
  $now = Get-IsoNow
  $state.updates = [ordered]@{ pending = $pending; titles = $titles; checked_at = $now; _ts = (Get-Date).ToString('o') }
  return [ordered]@{ pending = $pending; titles = $titles; checked_at = $now }
}

function Get-Security {
  $defender = $null; $sigAge = $null; $fw = $null; $bl = $null
  $others = New-Object System.Collections.ArrayList
  try {
    $mp = Get-MpComputerStatus -ErrorAction Stop
    $defender = [bool]($mp.AntivirusEnabled -and $mp.RealTimeProtectionEnabled)
    $sigAge = [int]$mp.AntivirusSignatureAge
  } catch { }
  try {
    # Third-party antivirus registered with Windows Security Center (workstations only).
    foreach ($p in @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName AntiVirusProduct -ErrorAction Stop)) {
      if ("$($p.displayName)" -match 'Defender') { continue }
      $hex = '{0:x6}' -f [int]$p.productState
      [void]$others.Add([pscustomobject]@{ name = "$($p.displayName)"; enabled = ($hex.Substring(2, 2) -eq '10' -or $hex.Substring(2, 2) -eq '11') })
    }
  } catch { }
  $thirdParty = @($others | Where-Object { $_.enabled }).Count -gt 0
  $av = $defender
  if ($thirdParty) { $av = $true }
  try { $fw = [bool](@(Get-NetFirewallProfile -ErrorAction Stop | Where-Object { $_.Enabled }).Count -eq 3) } catch { }
  try { $bl = "$((Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction Stop).ProtectionStatus)" } catch { }
  return [ordered]@{
    av_enabled = $av; defender_enabled = $defender; third_party_av = $thirdParty
    av_products = @($others | ForEach-Object { $_.name }); av_signature_age_days = $sigAge
    firewall_enabled = $fw; bitlocker = $bl
  }
}

function Get-WatchedServices($names) {
  foreach ($n in $names) {
    $s = Get-Service -Name $n -ErrorAction SilentlyContinue
    $st = 'not installed'
    if ($s) { $st = "$($s.Status)".ToLower() }
    [ordered]@{ name = $n; status = $st }
  }
}

# ------------------------------------------------------------------ network checks
function Test-Probe($p) {
  $target = "$($p.host)"
  if ($p.port) {
    $c = New-Object System.Net.Sockets.TcpClient
    try {
      $sw = [Diagnostics.Stopwatch]::StartNew()
      $task = $c.ConnectAsync($target, [int]$p.port)
      if ($task.Wait(3000) -and $c.Connected) { return @($true, [math]::Round($sw.Elapsed.TotalMilliseconds, 1), $null) }
      return @($false, $null, 'timed out')
    } catch { return @($false, $null, 'connection refused') } finally { $c.Close() }
  }
  try {
    $r = (New-Object System.Net.NetworkInformation.Ping).Send($target, 2000)
    if ($r.Status -eq 'Success') { return @($true, [double]$r.RoundtripTime, $null) }
    return @($false, $null, "$($r.Status)")
  } catch { return @($false, $null, 'name not found') }
}

function Invoke-Probes($probes, $state) {
  $fails = ConvertTo-Hash $state.probe_fails
  $results = @()
  foreach ($p in @($probes | Select-Object -First 25)) {
    $name = "$($p.name)"
    if (-not $name) { $name = "$($p.host)" }
    $r = Test-Probe $p
    if ($r[0]) { $fails[$name] = 0 } else { $fails[$name] = [int]$fails[$name] + 1 }
    $target = "$($p.host)"
    if ($p.port) { $target = "$($p.host):$($p.port)" }
    $item = [ordered]@{ name = $name; target = $target; ok = [bool]$r[0]; latency_ms = $r[1]; fails = [int]$fails[$name] }
    if ($r[2]) { $item.error = $r[2] }
    $results += $item
  }
  $keep = @{}
  foreach ($r in $results) { $keep[$r.name] = $fails[$r.name] }
  $state.probe_fails = $keep
  return $results
}

# ------------------------------------------------------------------ checks
function Get-Alerts($dev, $history, $th) {
  $alerts = New-Object System.Collections.ArrayList
  $recent = @($history | Select-Object -Last ([int]$th.cpu_samples) | ForEach-Object { $_.cpu })
  if ($recent.Count -ge $th.cpu_samples -and ($recent | Measure-Object -Minimum).Minimum -ge $th.cpu_percent) {
    [void]$alerts.Add([ordered]@{ check = 'cpu'; severity = 'warning'; message = "CPU above $($th.cpu_percent)% for $($th.cpu_samples) check-ins in a row" })
  }
  if ($dev.memory.percent -ge $th.memory_percent) {
    [void]$alerts.Add([ordered]@{ check = 'memory'; severity = 'warning'; message = "Memory at $($dev.memory.percent)%" })
  }
  foreach ($d in $dev.disks) {
    $sev = $null
    if ($d.percent -ge $th.disk_crit_percent) { $sev = 'critical' } elseif ($d.percent -ge $th.disk_warn_percent) { $sev = 'warning' }
    if ($sev) { [void]$alerts.Add([ordered]@{ check = "disk:$($d.mount)"; severity = $sev; message = "Disk $($d.mount) is $([math]::Round($d.percent))% full ($($d.free_gb) GB free)" }) }
  }
  foreach ($h in $dev.disk_health) {
    if ($h.health -and $h.health -ne 'Healthy') { [void]$alerts.Add([ordered]@{ check = "disk-health:$($h.name)"; severity = 'critical'; message = "Disk $($h.name) health is $($h.health) - back up and plan a replacement" }) }
  }
  if ($dev.security.av_enabled -eq $false) {
    [void]$alerts.Add([ordered]@{ check = 'av'; severity = 'critical'; message = 'Microsoft Defender real-time protection is OFF' })
  } elseif ($dev.security.defender_enabled -and -not $dev.security.third_party_av -and $null -ne $dev.security.av_signature_age_days -and $dev.security.av_signature_age_days -gt $th.av_signature_days) {
    [void]$alerts.Add([ordered]@{ check = 'av-signatures'; severity = 'warning'; message = "Defender definitions are $($dev.security.av_signature_age_days) days old" })
  }
  if ($dev.security.firewall_enabled -eq $false) {
    [void]$alerts.Add([ordered]@{ check = 'firewall'; severity = 'warning'; message = 'Windows Firewall is off on one or more profiles' })
  }
  foreach ($s in $dev.services) {
    if ($s.status -ne 'running') { [void]$alerts.Add([ordered]@{ check = "service:$($s.name)"; severity = 'critical'; message = "Service $($s.name) is $($s.status)" }) }
  }
  foreach ($p in $dev.probes) {
    if (-not $p.ok -and $p.fails -ge $th.probe_failures) { [void]$alerts.Add([ordered]@{ check = "probe:$($p.name)"; severity = 'critical'; message = "$($p.name) ($($p.target)) is not responding - $($p.fails) checks in a row" }) }
  }
  if ($dev.reboot_required -and $dev.uptime_sec -gt ($th.reboot_days * 86400)) {
    [void]$alerts.Add([ordered]@{ check = 'reboot'; severity = 'warning'; message = "Reboot pending; up $([math]::Floor($dev.uptime_sec / 86400)) days" })
  }
  return $alerts.ToArray()
}

# ------------------------------------------------------------------ inventory + disk trend
function Get-Inventory($dev) {
  $keys = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  $sw = @(Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and -not $_.SystemComponent -and -not $_.ParentKeyName } |
    Sort-Object DisplayName -Unique | Select-Object -First 600 | ForEach-Object {
      [ordered]@{ name = "$($_.DisplayName)".Trim(); version = "$($_.DisplayVersion)"; publisher = "$($_.Publisher)" } })
  $cs = Get-CimInstance Win32_ComputerSystem
  $bios = Get-CimInstance Win32_BIOS
  $os = Get-CimInstance Win32_OperatingSystem
  $disks = @(Get-CimInstance Win32_DiskDrive | ForEach-Object {
      [ordered]@{ name = ($_.DeviceID -replace '^\\\\\.\\', ''); model = "$($_.Model)".Trim(); size_gb = [math]::Round($_.Size / 1e9, 1); type = "$($_.MediaType)" } })
  $nics = @()
  try { $nics = @(Get-NetAdapter -Physical -ErrorAction Stop | ForEach-Object { [ordered]@{ name = $_.Name; mac = $_.MacAddress; state = "$($_.Status)" } }) } catch { }
  $installed = $null
  try { $installed = $os.InstallDate.ToString('yyyy-MM-dd') } catch { }
  return [ordered]@{
    id       = $dev.id
    hardware = [ordered]@{ manufacturer = "$($cs.Manufacturer)"; model = "$($cs.Model)"; serial = "$($bios.SerialNumber)"; bios = "$($bios.SMBIOSBIOSVersion)"
      cpu = $dev.cpu.model; cores = $dev.cpu.cores; memory_gb = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1); disks = $disks; nics = $nics }
    os       = [ordered]@{ name = $dev.os; version = "$($os.Version)"; build = "$($os.BuildNumber)"; install_date = $installed }
    software = $sw
    software_count = $sw.Count
  }
}

function Update-Trend($state, $dev) {
  $day = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
  $v = [ordered]@{}
  foreach ($d in $dev.disks) { $v[$d.mount] = $d.percent }
  $trend = @()
  if ($state.disk_trend) { $trend = @($state.disk_trend | Where-Object { $_.d -ne $day }) }
  $trend += [ordered]@{ d = $day; v = $v }
  $trend = @($trend | Select-Object -Last $TrendDays)
  $state.disk_trend = $trend
  return $trend
}

function Write-InventoryIfDue($dev, $state) {
  $now = Get-Date
  if ($state.inventory_try) { try { if (($now - [datetime]$state.inventory_try).TotalHours -lt 24) { return $state.inventory_at } } catch { } }
  $state.inventory_try = $now.ToString('o')
  $inv = Get-Inventory $dev
  $json = $inv | ConvertTo-Json -Depth 6 -Compress
  $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($json))) -replace '-', ''
  $recent = $false
  if ($state.inventory_written) { try { $recent = (($now - [datetime]$state.inventory_written).TotalDays -lt 7) } catch { } }
  if ($hash -eq $state.inventory_hash -and $recent) { return $state.inventory_at }
  $inv.collected_at = Get-IsoNow
  $path = "inventory/$($dev.id).json"
  $existing = Read-RepoText $path
  $sha = $null
  if ($existing) { $sha = $existing.Sha }
  Write-RepoText $path ($inv | ConvertTo-Json -Depth 6) "Inventory $($dev.id)" $sha
  $state.inventory_hash = $hash
  $state.inventory_written = $now.ToString('o')
  $state.inventory_at = $inv.collected_at
  Write-Log "inventory written ($($inv.software_count) programs)"
  return $inv.collected_at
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
        $timeout = 600
        if ($script:Config.job_timeout_sec) { $timeout = [int]$script:Config.job_timeout_sec }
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
        $st = 'failed'
        if ($code -eq 0) { $st = 'done' }
        $out.status = $st; $out.exit_code = $code; $out.output = $text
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
  $deviceId = $env:COMPUTERNAME.ToUpper()
  if ($Config.device_id) { $deviceId = "$($Config.device_id)" }

  $state = @{}
  if (Test-Path $StatePath) {
    try { (Get-Content $StatePath -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $state[$_.Name] = $_.Value } } catch { }
  }

  $repoCfg = $null
  if (-not $DryRun) {
    try {
      $f = Read-RepoText 'config.json'
      if ($f) { $repoCfg = $f.Text | ConvertFrom-Json; $state.repo_cfg = $repoCfg }
    } catch { Write-Log "using cached settings: $($_.Exception.Message)"; $repoCfg = $state.repo_cfg }
  }
  $policy = Merge-Policy $Config $repoCfg $deviceId "$($Config.client)"
  $th = $policy.thresholds

  $os = Get-CimInstance Win32_OperatingSystem
  $cs = Get-CimInstance Win32_ComputerSystem
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  $boot = $os.LastBootUpTime.ToUniversalTime()
  $totalMb = [math]::Round($os.TotalVisibleMemorySize / 1024)
  $freeMb = [math]::Round($os.FreePhysicalMemory / 1024)
  $osName = "$($os.Caption)".Replace('Microsoft ', '')
  try { $dv = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop).DisplayVersion; if ($dv) { $osName = "$osName $dv" } } catch { }
  $user = $null
  if ($cs.UserName) { $user = ($cs.UserName -split '\\')[-1] }

  $dev = [ordered]@{
    id              = $deviceId
    hostname        = $env:COMPUTERNAME
    client          = $Config.client
    platform        = 'windows'
    os              = $osName
    os_build        = $os.BuildNumber
    model           = "$($cs.Manufacturer) $($cs.Model)".Trim()
    serial          = "$((Get-CimInstance Win32_BIOS).SerialNumber)"
    agent_version   = $Version
    last_seen       = Get-IsoNow
    boot_time       = $boot.ToString('yyyy-MM-ddTHH:mm:ssZ')
    uptime_sec      = [int]((Get-Date).ToUniversalTime() - $boot).TotalSeconds
    logged_in_user  = $user
    cpu             = [ordered]@{ model = "$($cpu.Name)".Trim(); cores = [int]$cs.NumberOfLogicalProcessors; percent = Get-CpuPercent }
    memory          = [ordered]@{ total_mb = $totalMb; used_mb = $totalMb - $freeMb; percent = [math]::Round(100 * ($totalMb - $freeMb) / $totalMb, 1) }
    disks           = @(Get-Disks)
    disk_health     = @(Get-DiskHealth)
    network         = [ordered]@{ ips = @(Get-Ips) }
    temperature_c   = $null
    power           = $null
    raid            = $null
    updates         = Get-PendingUpdates $state
    reboot_required = Test-PendingReboot
    services        = @(Get-WatchedServices @($policy.services))
    probes          = @(Invoke-Probes $policy.probes $state)
    security        = Get-Security
    allow_jobs      = [bool]$Config.allow_jobs
    source          = $Config.source
    policy          = [ordered]@{ thresholds = $th; services = @($policy.services); probes = @($policy.probes | ForEach-Object { "$($_.name)" }) }
  }

  $history = @()
  if ($state.history) { $history = @($state.history) }
  $maxDisk = ($dev.disks | ForEach-Object { $_.percent } | Measure-Object -Maximum).Maximum
  $history += [ordered]@{ t = $dev.last_seen; cpu = $dev.cpu.percent; mem = $dev.memory.percent; disk = [double]$maxDisk }
  $history = @($history | Select-Object -Last $HistoryPoints)
  $state.history = $history
  $dev.history = $history
  $dev.disk_trend = @(Update-Trend $state $dev)
  $dev.alerts = @(Get-Alerts $dev $history $th)

  if ($DryRun) {
    $dev | ConvertTo-Json -Depth 8
  } else {
    try { $dev.inventory_at = Write-InventoryIfDue $dev $state } catch { Write-Log "inventory skipped: $($_.Exception.Message)"; $dev.inventory_at = $state.inventory_at }
    $path = "devices/$deviceId.json"
    $existing = Read-RepoText $path
    $sha = $null
    if ($existing) { $sha = $existing.Sha }
    Write-RepoText $path ($dev | ConvertTo-Json -Depth 8) "Check-in $deviceId" $sha
    Write-Log "checked in: cpu $($dev.cpu.percent)% mem $($dev.memory.percent)% alerts $($dev.alerts.Count)"
    if ($Config.allow_jobs) {
      $n = Invoke-Jobs $deviceId
      if ($n) { Write-Log "ran $n job(s)" }
    }
  }
  $state | ConvertTo-Json -Depth 12 | Set-Content -Path $StatePath -Encoding UTF8
  exit 0
} catch {
  Write-Log "error: $($_.Exception.Message)"
  exit 1
}
