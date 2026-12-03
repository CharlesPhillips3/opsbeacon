# Lists installed software (64- and 32-bit uninstall keys).
$keys = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object DisplayName | Sort-Object DisplayName |
  Select-Object DisplayName, DisplayVersion, Publisher | Format-Table -AutoSize | Out-String -Width 200
