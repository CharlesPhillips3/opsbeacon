# Clears temp folders and the Windows Update download cache, then shows free space.
$paths = "$env:TEMP\*", "C:\Windows\Temp\*", "C:\Windows\SoftwareDistribution\Download\*"
$before = (Get-PSDrive C).Free
foreach ($p in $paths) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue }
$after = (Get-PSDrive C).Free
"Freed {0:N1} GB. C: now has {1:N1} GB free." -f (($after - $before) / 1GB), ($after / 1GB)
