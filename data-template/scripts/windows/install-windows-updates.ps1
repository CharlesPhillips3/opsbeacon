# Installs all available Windows software updates (no drivers) and reports if a reboot is needed.
$session = New-Object -ComObject Microsoft.Update.Session
$search = $session.CreateUpdateSearcher().Search("IsInstalled=0 and IsHidden=0 and Type='Software'")
if ($search.Updates.Count -eq 0) { "No updates available."; exit 0 }
$todo = New-Object -ComObject Microsoft.Update.UpdateColl
foreach ($u in $search.Updates) {
  if (-not $u.EulaAccepted) { $u.AcceptEula() }
  [void]$todo.Add($u)
  "Queued: $($u.Title)"
}
$dl = $session.CreateUpdateDownloader(); $dl.Updates = $todo; [void]$dl.Download()
$inst = $session.CreateUpdateInstaller(); $inst.Updates = $todo
$result = $inst.Install()
"Result code: $($result.ResultCode) (2 = succeeded, 3 = succeeded with errors)"
if ($result.RebootRequired) { "REBOOT REQUIRED — run restart-computer.ps1 when convenient." }
