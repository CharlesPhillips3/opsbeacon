# OpsBeacon data repo

**Keep this repository private.** It holds your tickets, device telemetry and scripts for
[OpsBeacon](https://github.com/hardwaremack-prog/opsbeacon).

| Path | What it is |
|---|---|
| Issues | Tickets (labels: `ob:ticket`, `priority:*`, `status:*`, `type:*`, `client:*`) |
| `config.json` | Companies, technicians, SLA targets, alert priorities |
| `devices/<id>.json` | Latest check-in from each agent |
| `jobs/<id>/*.json` | Script runs queued from the console and their output |
| `scripts/windows`, `scripts/linux` | Script library agents are allowed to run |
| `kb/*.md` | Knowledge base |
| `.github/workflows/monitor.yml` | Opens/auto-resolves alert tickets, flags SLA breaches (every 30 min) |

Anyone with write access here can queue scripts on devices that have jobs enabled — treat
write access like admin access to those machines.
