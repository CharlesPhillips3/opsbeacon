# Updates signatures and runs a Defender quick scan.
Update-MpSignature
Start-MpScan -ScanType QuickScan
Get-MpThreatDetection | Select-Object -First 10 | Format-Table -AutoSize
"Quick scan complete."
