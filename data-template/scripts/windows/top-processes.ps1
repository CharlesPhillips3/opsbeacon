# Top 15 processes by CPU time and memory.
Get-Process | Sort-Object CPU -Descending | Select-Object -First 15 Name, Id, @{n='CPU(s)';e={[math]::Round($_.CPU,1)}}, @{n='RAM(MB)';e={[math]::Round($_.WS/1MB)}} | Format-Table -AutoSize
