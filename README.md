<p align="center"><img src="docs/img/logo.svg" width="72" alt="OpsBeacon logo"></p>

<h1 align="center">OpsBeacon</h1>
<p align="center"><b>A service desk (PSA) and remote monitoring &amp; management (RMM) platform that runs entirely on GitHub.</b><br>
Tickets are GitHub Issues · monitoring runs in GitHub Actions · the console is served by GitHub Pages · no servers, no database.</p>

<p align="center">
  <a href="https://hardwaremack-prog.github.io/opsbeacon/"><b>▶ Live demo</b></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#agents">Agents</a>
</p>

![Dashboard](docs/img/screens/dashboard.png)

## Why

Managed service providers usually run two expensive products side by side: a **PSA** for
tickets, SLAs, and billing, and an **RMM** for watching and fixing endpoints. They then pay
for an integration to connect the two. OpsBeacon does both in one place, and it runs on
infrastructure most teams already have: a GitHub account.

The live demo runs entirely in your browser on fictional sample data. Click around, open a
ticket, log time, or queue a script on a device.

## Features

**Service desk (PSA)**
- Tickets with priority (P1–P4), status, type (incident / request / problem / change / alert), client, owner, and linked device
- **SLA clocks** for first response and resolution per priority, with at-risk and breached indicators. Breaches are labelled automatically.
- Timeline with notes, status-change events, and **time entries** (billable or non-billable)
- **Time & Billing** reports by client and technician, with CSV export
- Client directory with open tickets, device health, and hours this month
- Markdown **knowledge base** you can edit from the console

**Monitoring & management (RMM)**
- Lightweight agents for **Windows 10/11 / Server** (built-in PowerShell 5.1) and **Raspberry Pi / Linux** (Python 3 standard library). Nothing extra to install.
- Health every 5 minutes: CPU, memory, disks, uptime, IPs, logged-in user, pending patches, pending reboot, watched services, Defender and firewall (Windows), and SoC temperature (Pi)
- Built-in checks with thresholds you can tune: sustained CPU, memory, disk warning/critical, AV off, firewall off, service down, overheating, reboot pending, offline
- **Alert → ticket automation:** the monitor opens one ticket per alert (no duplicates) and auto-resolves it when the condition clears. Tickets a tech has picked up get a "cleared" note instead of being closed out from under them.
- **Remote scripts** from a reviewed script library, queued from the console and picked up on the next check-in, with output captured in job history

| | |
|---|---|
| ![Tickets](docs/img/screens/tickets.png) | ![Ticket detail](docs/img/screens/ticket.png) |
| ![Devices](docs/img/screens/devices.png) | ![Device detail](docs/img/screens/device.png) |

## Architecture

```
 ┌────────────── public repo: opsbeacon ──────────────┐      ┌──────── private repo: opsbeacon-data ────────┐
 │ docs/      → GitHub Pages console (vanilla JS SPA) │─API─▶│ Issues            tickets + timeline + time   │
 │ agents/    → Windows + Linux agents & installers   │      │ config.json       clients, techs, SLA policy  │
 │ data-template/ → starter for your data repo        │      │ devices/*.json    latest check-in per device  │
 └────────────────────────────────────────────────────┘      │ jobs/<id>/*.json  queued / finished scripts   │
                                                             │ scripts/          script library              │
   Windows PC ─┐  every 5 min: PUT devices/<id>.json         │ kb/*.md           knowledge base              │
   Pi / Linux ─┴─ and run queued jobs  ─────────────────────▶│ Actions: monitor  alerts→tickets, SLA breach  │
                                                             └───────────────────────────────────────────────┘
```

- **The code is public. Your data is private.** Device telemetry and tickets live in a separate private repo. The console talks to it directly from your browser with a fine-grained token.
- **Tickets are ordinary GitHub Issues.** Structured fields are stored in labels plus one hidden HTML comment, so every ticket still reads well on github.com and works with GitHub's mobile app, notifications, and search.
- **Least privilege:** each agent gets its own token limited to `Contents` on the data repo. Agents never see Issues. The monitor uses the workflow's built-in `GITHUB_TOKEN`.
- **No build step.** The console is plain ES modules, so you can read every line of what runs.

## Quick start

1. **Try the demo:** <https://hardwaremack-prog.github.io/opsbeacon/>
2. **Create your private data repo** (requires the [GitHub CLI](https://cli.github.com)):
   ```bash
   git clone https://github.com/hardwaremack-prog/opsbeacon && cd opsbeacon
   sh tools/setup-data-repo.sh YOUR-USER/opsbeacon-data
   ```
   This copies `data-template/` into the new repo, creates the labels, and turns on the monitor workflow.
3. **Make a console token:** GitHub → Settings → Developer settings → Fine-grained tokens → *Only select repositories: opsbeacon-data* → **Contents: Read & write**, **Issues: Read & write**.
4. **Open the console** → *Settings* → enter `YOUR-USER/opsbeacon-data` and the token.
5. **Edit `config.json`** in the data repo to add your clients and technicians.
6. **Install agents** (below).

## Agents

Create a separate fine-grained token for agents with **Contents: Read & write** on the data repo only.

**Windows 10/11 or Server.** Run in an elevated PowerShell:
```powershell
irm https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main/agents/windows/install.ps1 -OutFile install.ps1
.\install.ps1 -Repo YOUR-USER/opsbeacon-data -Client example-client -Token github_pat_xxx
```
This installs a Task Scheduler task (`OpsBeacon Agent`) that runs as SYSTEM every 5 minutes. The config is saved at `C:\ProgramData\OpsBeacon\` and locked to SYSTEM and Administrators. The log is `agent.log` in the same folder.

**Raspberry Pi / Debian / Ubuntu:**
```bash
curl -fsSL https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main/agents/linux/install.sh -o install.sh
sudo sh install.sh --repo YOUR-USER/opsbeacon-data --client example-client --token github_pat_xxx --services ssh,smbd
```
This installs a systemd timer (`opsbeacon-agent.timer`). Logs are in `journalctl -u opsbeacon-agent`.

Add `-AllowJobs` / `--allow-jobs` to let a device run scripts from `scripts/windows` or `scripts/linux` in the data repo. Jobs are **off by default**. Script names are restricted to the library, so the agent never runs arbitrary command text. Uninstall with `uninstall.ps1` / `uninstall.sh`.

## Security model

- Keep the data repo **private**. The console shows a warning if it's public.
- Anyone with write access to the data repo can queue library scripts on devices that have jobs enabled. Treat that access like admin rights on those machines, and review changes to `scripts/` the same way you review code.
- Tokens are stored only in the browser (session storage by default, or local storage if you tick *Remember*) and are sent only to `api.github.com`.

## Limits and trade-offs

- **Actions minutes:** private repos get 2,000 free minutes a month, and each monitor run bills as 1 minute. The default schedule (every 30 min) uses about 1,440 minutes. The console still computes online/offline status live on every load.
- **Scale:** this is built for tens of devices and a few thousand tickets per data repo. Each check-in is one commit. That's fine for a small MSP or internal IT team, but it isn't a replacement for a large enterprise deployment.
- SLA clocks run 24x7 (business-hours calendars are on the roadmap).

## Development

```bash
npm run serve        # console at http://localhost:8080 (demo mode)
npm test             # JS model tests + Python agent/monitor tests
python3 tests/e2e.py # full loop: agent → fake GitHub API → monitor → console (Playwright) → job → auto-resolve
```

```
docs/                 GitHub Pages console (index.html, js/, css/)
agents/windows/       opsbeacon-agent.ps1, install.ps1, uninstall.ps1
agents/linux/         opsbeacon_agent.py, install.sh, uninstall.sh
data-template/        config.json, scripts/, kb/, .github/workflows/monitor.yml
tools/                setup-data-repo.sh
tests/                unit tests, fake GitHub API, end-to-end test
```

## Roadmap

- Business-hours SLA calendars and SLA pause while *waiting on client*
- Patch approval and deployment windows
- Email-to-ticket (via a GitHub Action)
- macOS agent

---

ConnectWise, ServiceNow, NinjaOne, and Datto are trademarks of their respective owners. OpsBeacon is an independent open-source project and is not affiliated with any of them. Released under the [MIT License](LICENSE).
