# Changelog

## 2.0.0 — 2026-12-07

A full review focused on being friendlier day to day, especially on a phone, and on filling the gaps
real help desks rely on.

**Easier to use**
- Phone-first layout: bottom tab bar, card lists, sheet-style dialogs and a floating "new ticket" button. Installable as a home-screen app, with a prompt when an update is ready.
- Setup wizard that needs no PC or command line: pre-filled links for the private repo and the access token, then one button builds the data repo. *Settings → Data repo* re-checks and upgrades it later.
- Everything in `config.json` can now be edited in the console: clients and contacts, technicians, SLA targets, business hours and holidays, alert behaviour, monitoring defaults, quick replies and ticket templates.
- Search across tickets, devices, clients and articles. Keyboard shortcuts (`?` lists them), light/dark/auto theme, plain-language error messages, a health check, and a getting-started checklist.
- The install commands follow whichever GitHub account hosts the console.
- Dialogs close when you navigate away, for example with a phone's back gesture.

**Help desk**
- Ticket views (Open, Mine, Unassigned, At risk, Waiting, Alerts, Resolved, Closed), "most urgent" sorting, bulk assign/status/priority, CSV export.
- Edit titles and descriptions, quick replies, a work timer, Resolve with a note, and post-and-set-status in one step. Status changes read naturally in the timeline.
- SLA clocks pause while a ticket is Waiting, can count business hours and holidays only, and show a warning before deadlines.
- Ticket templates, client contacts (tap to call or email), hourly rates and dollar totals, billing CSVs, and a printable monthly client report.
- Resolved tickets close automatically after 3 quiet days (configurable).

**Monitoring**
- Central monitoring policy (global → client → device), read by agents on every check-in.
- Network checks (ping or TCP port) from any agent, with an alert after N failures in a row.
- Software RAID health, Raspberry Pi under-voltage/throttling, Windows disk health, BitLocker, Defender definition age, third-party antivirus recognised.
- Daily hardware and software inventory, a 30-day disk trend with a "full in ~N days" forecast, and the names of pending updates.
- Maintenance mode, retire and delete devices, run a script on many devices at once, an editable script library, and agent self-update from the console.
- New library scripts: install Windows updates, restart, update the agent, flush DNS, network diagnostics, event-log errors, disk health, RAID status, reboot.

**Monitor (GitHub Action)**
- Respects maintenance mode and retired devices. Reopens recently closed alert tickets instead of duplicating them, raises priority when an alert escalates, optionally auto-assigns and @mentions technicians, and has a "Run now" button in the console.

**Under the hood**
- Console split into modules, with a shared calendar/SLA engine mirrored in Python and checked by a randomized JS↔Python parity test.
- Multi-file changes are saved as a single commit through the Git Data API.
- New tests: parity, consistency checks, an expanded fake GitHub API, a 32-step end-to-end test that starts from an empty repo, and a UI check that loads every page at desktop and phone sizes (down to 320px wide) to catch errors and sideways scrolling.

## 1.0.0 — 2026-12-02
- First release: tickets on GitHub Issues with SLA clocks and time tracking, Windows and Linux agents, the alert monitor workflow, and the console with a demo mode.
