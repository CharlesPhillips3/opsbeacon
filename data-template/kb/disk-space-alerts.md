# Responding to disk space alerts

- Warning at **85%**, critical at **92%** (change per device in the agent's `thresholds`).
- Run **disk-cleanup.ps1** (Windows) or **disk-usage.sh** (Linux) from the device page.
- Data drives: look for runaway backups, logs, or a full recycle bin.
- Above 95%: raise the ticket to P1 and call the client.

> Alert tickets that nobody has picked up close themselves when usage drops below the threshold.
