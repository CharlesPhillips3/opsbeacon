# Shows physical disk health and reliability counters (SMART-style wear and errors).
Get-PhysicalDisk | Format-Table FriendlyName, MediaType, @{n = 'Size(GB)'; e = { [math]::Round($_.Size / 1GB) } }, HealthStatus, OperationalStatus -AutoSize
Get-PhysicalDisk | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue |
  Format-Table DeviceId, Temperature, Wear, ReadErrorsTotal, WriteErrorsTotal, PowerOnHours -AutoSize
