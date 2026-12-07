# OpsBeacon data repo

**Keep this repository private.** It holds the tickets, device telemetry and scripts for your
[OpsBeacon](https://github.com/CharlesPhillips3/opsbeacon) console.

| Path | What it is |
|---|---|
| Issues | Tickets (labels: `ob:ticket`, `priority:*`, `status:*`, `type:*`, `client:*`) |
| `config.json` | Clients, technicians, SLA targets, business hours, alert settings, monitoring policy — edit it from the console's Settings |
| `devices/<id>.json` | Latest check-in from each agent (health, alerts, 4 h of metrics) |
| `inventory/<id>.json` | Daily hardware + software inventory |
| `jobs/<id>/*.json` | Script runs queued from the console and their output |
| `scripts/windows`, `scripts/linux` | Script library agents are allowed to run |
| `kb/*.md` | Knowledge base |
| `.github/workflows/monitor.yml` | Alert → ticket automation and SLA checks (every 30 min, or "Run now" in the console) |

Anyone with write access here can queue library scripts on devices that have jobs enabled —
treat write access like admin access to those machines.
