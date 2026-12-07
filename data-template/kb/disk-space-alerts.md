# Responding to disk space alerts

- Warning at **85%**, critical at **92%** — change it per client or per device in the console
  (device → *Settings* → *Monitoring*).
- The device page shows a **"full in ~N days"** forecast based on the last 30 days.
- Run **disk-cleanup.ps1** (Windows) or **disk-usage.sh** (Linux) from the device's *Scripts* tab.
- Data drives: look for runaway backups, logs, or a full recycle bin.
- Above 95%: raise the ticket to P1 and call the client.

> Alert tickets nobody has picked up close themselves when usage drops below the threshold.
