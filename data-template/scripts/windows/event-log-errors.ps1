# Lists the 25 most recent errors from the System and Application logs (last 24 hours).
$since = (Get-Date).AddHours(-24)
Get-WinEvent -FilterHashtable @{ LogName = 'System', 'Application'; Level = 1, 2; StartTime = $since } -MaxEvents 25 -ErrorAction SilentlyContinue |
  Select-Object TimeCreated, LogName, ProviderName, Id, @{n = 'Message'; e = { ($_.Message -split "`n")[0] } } |
  Format-Table -AutoSize -Wrap | Out-String -Width 220
