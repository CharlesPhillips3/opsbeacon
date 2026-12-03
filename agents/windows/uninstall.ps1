# Removes the OpsBeacon agent. Device history stays in the data repo.
$ErrorActionPreference = 'Stop'
Unregister-ScheduledTask -TaskName 'OpsBeacon Agent' -Confirm:$false -ErrorAction SilentlyContinue
Remove-Item (Join-Path $env:ProgramData 'OpsBeacon') -Recurse -Force -ErrorAction SilentlyContinue
Write-Host 'OpsBeacon agent removed. Delete devices/<id>.json from the data repo to drop it from the console.'
