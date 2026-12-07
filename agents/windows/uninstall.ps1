# Removes the OpsBeacon agent. Device history stays in the data repo.
# Run from an elevated window: & "$env:ProgramData\OpsBeacon\uninstall.ps1"
$ErrorActionPreference = 'Stop'
Unregister-ScheduledTask -TaskName 'OpsBeacon Agent' -Confirm:$false -ErrorAction SilentlyContinue
$dir = Join-Path $env:ProgramData 'OpsBeacon'
Get-ChildItem $dir -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'uninstall.ps1' } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Write-Host 'OpsBeacon agent removed. In the console, open the device -> Settings -> Delete to remove its history.'
Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
