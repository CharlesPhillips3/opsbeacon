<p align="center"><img src="docs/img/logo.svg" width="72" alt="OpsBeacon logo"></p>

<h1 align="center">OpsBeacon</h1>
<p align="center"><b>A help desk (PSA) and device monitoring (RMM) platform that runs entirely on GitHub.</b><br>
Tickets are GitHub Issues · monitoring runs in GitHub Actions · the console is a GitHub Pages app you can install on your phone · no servers, no database.</p>

<p align="center">
  <a href="https://charlesphillips3.github.io/opsbeacon/"><b>▶ Try the live demo</b></a> ·
  <a href="#set-it-up-10-minutes-phone-friendly">Set it up</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="CHANGELOG.md">What's new in v2</a>
</p>

![Dashboard](docs/img/screens/dashboard.png)

## Why

IT teams and MSPs usually pay for two products: a **help desk** for tickets, SLAs and billing, and an
**RMM** for watching and fixing computers. Then they pay again to glue them together. OpsBeacon does
both in one place and runs on something you already have: a GitHub account. Your data stays in a
**private repo you own**, and the code is open source.

The [live demo](https://charlesphillips3.github.io/opsbeacon/) runs on fictional sample data. Open a
ticket, start a timer, run a script on a Raspberry Pi, or print a client report.

![On a phone](docs/img/screens/phone.png)

## Features

### Help desk
- **Tickets**: priorities, statuses, types, owners, client contacts and linked devices. Built-in views: *Open, Mine, Unassigned, At risk, Waiting, Alerts*. Sort by most urgent, change many tickets at once, export to CSV.
- **SLA clocks** for first reply and fix time. They **pause while a ticket is waiting on the client**, can count **business hours only** (with holidays), and warn you before a deadline is missed.
- Ticket screen: edit in place, **quick replies**, a **start/stop work timer**, log time (billable or not), and **Resolve with a note**. Resolved tickets close themselves after a few days.
- **Ticket templates** for repeat work (new hire, offboarding, planned change).
- **Clients**: contacts with tap-to-call and tap-to-email, notes, plans, hourly rates.
- **Time & billing**: hours and dollar totals by client and technician, plus CSV exports for invoicing.
- **Monthly client reports**: tickets, SLA performance, hours, device health and your notes. Print or save as PDF.
- **Knowledge base** with a live-preview editor and search.

### Monitoring and management
- Agents for **Windows 10/11 and Server** (built-in PowerShell, nothing to install) and **Raspberry Pi / Linux** (Python standard library only). They check in every 5 minutes.
- Health: CPU, memory, disks with a **"full in ~N days" forecast**, uptime, signed-in user, pending updates **with their names**, pending reboot, watched services, temperature.
- Security and hardware: Defender or third-party antivirus, out-of-date definitions, firewall, **BitLocker**, **disk health**, **software RAID** (mdadm) and **Raspberry Pi under-voltage**.
- **Network checks**: any agent can watch routers, cameras, printers or a NAS by ping or port, and alert when one goes down.
- **Central settings**: change thresholds and watched services globally, per client or per device from the console. Agents pick up changes on their next check-in.
- **Daily inventory** of hardware (model, serial, disks, network adapters) and installed software.
- **Scripts**: an editable library of fixes you can run on one device or many. Output appears in the console. Includes Windows updates, restarts, cleanups, network diagnostics, RAID status and **agent self-update**.
- **Maintenance mode** to mute a device during planned work, and **retire/delete** for devices that are gone.

### Automation (GitHub Actions)
- One ticket per alert, with no duplicates. Tickets **close themselves** when the problem clears and **reopen** if it comes back. **Priority goes up** when an alert gets worse.
- Optional **auto-assign** and **@mentions**, so alerts reach your phone through the GitHub mobile app.
- SLA breaches get labelled and noted automatically. You can run the monitor on demand from the console.

### Easy to live with
- **Setup wizard with no PC needed.** It opens GitHub with the repo and access token already filled in, then builds your private data repo for you. You can update that repo later with one click.
- **Add device** builds a ready-to-paste one-line install command for Windows or Linux.
- Phone-friendly: bottom tab bar, card lists, installable as a home-screen app, with a prompt when an update is available.
- Global search, keyboard shortcuts (`?`), [light](docs/img/screens/light.png) and dark themes, plain-language error messages, and a health check for the data repo.

| | |
|---|---|
| ![Tickets](docs/img/screens/tickets.png) | ![Ticket](docs/img/screens/ticket.png) |
| ![Devices](docs/img/screens/devices.png) | ![Device](docs/img/screens/device.png) |
| ![Client](docs/img/screens/client.png) | ![Monthly report](docs/img/screens/report.png) |
| ![Network checks](docs/img/screens/device-probes.png) | ![Setup wizard](docs/img/screens/setup.png) |

## Set it up (10 minutes, phone-friendly)

1. Open the console: <https://charlesphillips3.github.io/opsbeacon/> → **Set up your own**.
2. **Create the private data repo.** The button opens GitHub with everything filled in; press *Create repository*.
3. **Create an access token.** Permissions are already ticked. Under *Repository access* pick **Only select repositories → opsbeacon-data**, then *Generate token*.
4. **Connect**, then press **Set it up now**. The console adds the alert monitor, scripts, knowledge base, ticket labels and default settings.
5. **Add your clients**, then **Devices → Add device** for each computer and paste the one-line command it gives you.

<details><summary>Prefer the command line?</summary>

```bash
git clone https://github.com/CharlesPhillips3/opsbeacon && cd opsbeacon
sh tools/setup-data-repo.sh YOUR-USER/opsbeacon-data     # needs the GitHub CLI (gh)
```
</details>

## How it works

```
 ┌──────── public repo: opsbeacon (this one) ────────┐       ┌──────── private repo: opsbeacon-data ─────────┐
 │ docs/        GitHub Pages console (no build step) │─API──▶│ Issues            tickets, timeline, time     │
 │ agents/      Windows + Linux agents & installers  │       │ config.json       clients, team, SLA, alerts, │
 │ data-template/  starter files for your data repo  │       │                   monitoring policy           │
 └───────────────────────────────────────────────────┘       │ devices/*.json    latest check-in per device  │
                                                             │ inventory/*.json  daily hardware + software   │
   Windows PC ─┐  every 5 min: read settings, write check-in │ jobs/<id>/*.json  scripts queued / finished   │
   Pi / Linux ─┴─ and run queued scripts ───────────────────▶│ scripts/, kb/     library + knowledge base    │
                                                             │ Actions monitor   alerts → tickets, SLA       │
                                                             └───────────────────────────────────────────────┘
```

- **The code is public; your data is private.** The console talks straight to GitHub from your browser. There is no OpsBeacon server.
- **Tickets are ordinary GitHub Issues.** Fields are stored in labels plus one hidden comment, so tickets still read well on github.com and in GitHub's mobile app.
- **Least privilege:** each agent token can only write files in the data repo. Agents never touch Issues. The monitor uses the workflow's own token.
- **Same answers everywhere:** the SLA engine exists in JavaScript (console) and Python (monitor). A parity test runs both on hundreds of random tickets across time zones and daylight-saving changes and requires identical results.

## Security notes
- Keep the data repo **private**. *Settings → Connection* flags it as **PUBLIC** if it isn't.
- Agents only run scripts from your library, and only on devices installed with **Allow scripts**. Anyone with write access to the data repo can queue them, so treat that access like admin rights.
- Tokens stay in your browser and are only ever sent to `api.github.com`. On a shared computer, untick *Remember on this device* so the token is forgotten when the tab closes.

## Limits and trade-offs
- **GitHub Actions cost:** the monitor runs in your private data repo, so it uses your account's free monthly Actions allowance. As of December 2026, GitHub Free includes $12 of compute a month, which is about 2,000 minutes on standard Linux runners. GitHub rounds each run up to a whole minute, so checking every 30 minutes uses about 1,440 minutes (roughly $8.60) a month. If your other private repos use Actions too, change the schedule in `.github/workflows/monitor.yml` to hourly. The console works out online/offline status live, so it stays current between runs, and *Run monitor now* is there when you need it.
- **Scale:** comfortable for tens of devices and a few thousand tickets per data repo. Each check-in is a small commit.
- SLA "waiting" pauses come from status changes made in the console (changes made directly on github.com don't record the pause).

## Development

```bash
npm run serve   # console at http://localhost:8080 (demo mode)
npm test        # JS + Python unit tests, JS↔Python SLA parity, consistency checks
npm run e2e     # full loop in a real browser against a fake GitHub API: setup wizard on an empty repo →
                # settings → agent → monitor → tickets → jobs → maintenance → flapping → delete
npm run test:ui # every page at desktop and phone sizes (down to 320px): no errors, nothing wider than the screen
npm run build   # rebuild docs/js/template-bundle.js after editing data-template/
```

```
docs/            console: index.html, sw.js, css/, js/ (model, calendar, store, backends), js/views/
agents/          windows/ (PowerShell 5.1) and linux/ (Python 3) agents, installers, uninstallers
data-template/   config.json, scripts/, kb/, .github/workflows/monitor.yml, .github/opsbeacon/monitor.py
tests/           unit, parity, static, fake GitHub API, end-to-end
tools/           template bundler, command-line setup
```

---

ConnectWise, ServiceNow, NinjaOne, Datto and GitHub are trademarks of their respective owners. OpsBeacon is an independent open-source project and is not affiliated with any of them. Released under the [MIT License](LICENSE).
