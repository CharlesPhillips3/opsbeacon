# Updates the OpsBeacon agent on this device to the latest version.
$dir = Join-Path $env:ProgramData 'OpsBeacon'
$cfg = Get-Content (Join-Path $dir 'config.json') -Raw | ConvertFrom-Json
$base = if ($cfg.source) { $cfg.source } else { 'https://raw.githubusercontent.com/CharlesPhillips3/opsbeacon/main' }
$agent = Join-Path $dir 'opsbeacon-agent.ps1'
$old = (Select-String -Path $agent -Pattern "^\`$Version = '(.+)'" | Select-Object -First 1).Matches.Groups[1].Value
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$tmp = "$agent.new"
Invoke-WebRequest "$base/agents/windows/opsbeacon-agent.ps1" -OutFile $tmp -UseBasicParsing
$errs = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($tmp, [ref]$null, [ref]$errs)
if ($errs) { Remove-Item $tmp; throw "Downloaded agent failed a syntax check; keeping version $old." }
Move-Item $tmp $agent -Force
$new = (Select-String -Path $agent -Pattern "^\`$Version = '(.+)'" | Select-Object -First 1).Matches.Groups[1].Value
"Agent updated: $old -> $new (takes effect on the next check-in)."
