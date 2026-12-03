// OpsBeacon — demo backend. Same interface as GitHubBackend, fully in memory.
// Data is generated relative to "now" so SLA clocks and check-ins look live.
// All companies, people and devices are fictional.
import { ticketFromIssue, buildBody, labelsFor, DEFAULT_SLA } from './model.js';

const MIN = 60 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

// Deterministic pseudo-random so the demo looks the same each load.
let seed = 42;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

const CONFIG = {
  name: 'OpsBeacon Demo MSP',
  offline_minutes: 15,
  technicians: ['charles', 'jmorales', 'akim'],
  companies: [
    { slug: 'maple-ridge-dental', name: 'Maple Ridge Dental', contact: 'Dana Whitfield', phone: '(555) 201-4410', plan: 'Managed Pro' },
    { slug: 'great-lakes-freight', name: 'Great Lakes Freight Co.', contact: 'Owen Price', phone: '(555) 388-1022', plan: 'Managed Pro' },
    { slug: 'riverbend-cu', name: 'Riverbend Credit Union', contact: 'Priya Natarajan', phone: '(555) 640-7781', plan: 'Enterprise' },
    { slug: 'summit-arch', name: 'Summit Architecture', contact: 'Leo Brandt', phone: '(555) 912-3055', plan: 'Essentials' },
  ],
  sla: DEFAULT_SLA,
};

function history(base, spread, n = 48) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const wave = Math.sin((n - i) / 6) * spread * 0.5;
    out.push({
      t: iso(i * 5 * MIN),
      cpu: Math.max(1, Math.min(100, Math.round(base.cpu + wave + (rnd() - 0.5) * spread))),
      mem: Math.max(5, Math.min(100, Math.round(base.mem + (rnd() - 0.5) * 6))),
      disk: base.disk,
    });
  }
  return out;
}

function device(d) {
  const h = history({ cpu: d.cpu, mem: d.mem, disk: d.disk }, d.spread || 18);
  const last = h[h.length - 1];
  const win = d.platform === 'windows';
  return {
    id: d.id,
    hostname: d.id,
    client: d.client,
    platform: d.platform,
    os: d.os,
    model: d.model,
    agent_version: '1.0.0',
    last_seen: iso(d.seenAgo ?? Math.round(rnd() * 4 * MIN)),
    boot_time: iso((d.uptimeDays || 3) * 1440 * MIN),
    uptime_sec: (d.uptimeDays || 3) * 86400,
    logged_in_user: d.user || null,
    cpu: { model: d.cpuModel || (win ? 'Intel Core i5-12500' : 'Cortex-A76 (Raspberry Pi 5)'), cores: d.cores || (win ? 12 : 4), percent: last.cpu },
    memory: { total_mb: d.ramMb || (win ? 16384 : 8192), used_mb: Math.round((d.ramMb || (win ? 16384 : 8192)) * last.mem / 100), percent: last.mem },
    disks: d.disks || [{ mount: win ? 'C:' : '/', fs: win ? 'NTFS' : 'ext4', total_gb: win ? 476 : 117, used_gb: Math.round((win ? 476 : 117) * d.disk / 100), percent: d.disk }],
    network: { ips: [d.ip] },
    temperature_c: win ? null : d.temp || 52,
    updates: { pending: d.updates ?? 0, checked_at: iso(2 * 3600 * 1000) },
    reboot_required: !!d.reboot,
    services: d.services || (win
      ? [{ name: 'Spooler', status: 'running' }, { name: 'WinDefend', status: 'running' }, { name: 'wuauserv', status: 'running' }]
      : [{ name: 'ssh', status: 'active' }, { name: 'cron', status: 'active' }]),
    security: win ? { av_enabled: d.av !== false, firewall_enabled: true } : null,
    alerts: d.alerts || [],
    history: h,
  };
}

const DEVICES = [
  device({ id: 'MRD-FRONTDESK-01', client: 'maple-ridge-dental', platform: 'windows', os: 'Windows 11 Pro 23H2', model: 'Dell OptiPlex 7010', cpu: 14, mem: 48, disk: 61, ip: '10.10.1.21', user: 'frontdesk', updates: 3 }),
  device({ id: 'MRD-XRAY-02', client: 'maple-ridge-dental', platform: 'windows', os: 'Windows 11 Pro 23H2', model: 'HP Z2 G9', cpu: 22, mem: 63, disk: 88, ip: '10.10.1.40', user: 'imaging', updates: 7, reboot: true,
    alerts: [{ check: 'reboot', severity: 'warning', message: 'Reboot pending for 6 days (Windows Update)' }] }),
  device({ id: 'MRD-SRV-01', client: 'maple-ridge-dental', platform: 'windows', os: 'Windows Server 2022 Standard', model: 'Dell PowerEdge T350', cpu: 35, mem: 71, disk: 93, ip: '10.10.1.5', cpuModel: 'Intel Xeon E-2378', cores: 16, ramMb: 65536, uptimeDays: 41,
    disks: [{ mount: 'C:', fs: 'NTFS', total_gb: 238, used_gb: 151, percent: 63 }, { mount: 'D:', fs: 'NTFS', total_gb: 3726, used_gb: 3465, percent: 93 }],
    alerts: [{ check: 'disk:D:', severity: 'critical', message: 'Disk D: is 93% full (261 GB free)' }] }),
  device({ id: 'GLF-DISPATCH-01', client: 'great-lakes-freight', platform: 'windows', os: 'Windows 11 Pro 24H2', model: 'Lenovo ThinkCentre M70q', cpu: 9, mem: 42, disk: 47, ip: '192.168.20.31', user: 'dispatch1' }),
  device({ id: 'GLF-DISPATCH-02', client: 'great-lakes-freight', platform: 'windows', os: 'Windows 11 Pro 24H2', model: 'Lenovo ThinkCentre M70q', cpu: 91, mem: 87, disk: 52, ip: '192.168.20.32', user: 'dispatch2', spread: 6,
    alerts: [{ check: 'cpu', severity: 'warning', message: 'CPU above 90% for 3 consecutive check-ins' }] }),
  device({ id: 'GLF-YARD-PI-01', client: 'great-lakes-freight', platform: 'linux', os: 'Raspberry Pi OS 12 (bookworm)', model: 'Raspberry Pi 5 Model B', cpu: 18, mem: 34, disk: 29, ip: '192.168.20.60', temp: 58 }),
  device({ id: 'GLF-YARD-PI-02', client: 'great-lakes-freight', platform: 'linux', os: 'Raspberry Pi OS 12 (bookworm)', model: 'Raspberry Pi 5 Model B', cpu: 0, mem: 0, disk: 31, ip: '192.168.20.61', seenAgo: 97 * MIN }),
  device({ id: 'RBCU-TELLER-01', client: 'riverbend-cu', platform: 'windows', os: 'Windows 11 Enterprise 23H2', model: 'HP EliteDesk 800 G9', cpu: 11, mem: 52, disk: 44, ip: '172.16.4.11', user: 'teller01' }),
  device({ id: 'RBCU-TELLER-02', client: 'riverbend-cu', platform: 'windows', os: 'Windows 11 Enterprise 23H2', model: 'HP EliteDesk 800 G9', cpu: 13, mem: 55, disk: 46, ip: '172.16.4.12', user: 'teller02', av: false,
    alerts: [{ check: 'av', severity: 'critical', message: 'Microsoft Defender real-time protection is OFF' }] }),
  device({ id: 'RBCU-LOBBY-KIOSK', client: 'riverbend-cu', platform: 'linux', os: 'Ubuntu 24.04 LTS', model: 'Intel NUC 13', cpu: 7, mem: 29, disk: 22, ip: '172.16.4.80', cpuModel: 'Intel Core i3-1315U', cores: 8, ramMb: 8192, updates: 14 }),
  device({ id: 'SUMMIT-CAD-01', client: 'summit-arch', platform: 'windows', os: 'Windows 11 Pro 23H2', model: 'Dell Precision 3660', cpu: 46, mem: 77, disk: 58, ip: '10.0.0.15', user: 'lbrandt', cpuModel: 'Intel Core i9-13900', cores: 24, ramMb: 65536 }),
  device({ id: 'SUMMIT-NAS-PI', client: 'summit-arch', platform: 'linux', os: 'Raspberry Pi OS 12 (bookworm)', model: 'Raspberry Pi 5 Model B', cpu: 12, mem: 41, disk: 74, ip: '10.0.0.9', temp: 63, uptimeDays: 22,
    disks: [{ mount: '/', fs: 'ext4', total_gb: 58, used_gb: 21, percent: 36 }, { mount: '/mnt/raid', fs: 'ext4', total_gb: 1863, used_gb: 1379, percent: 74 }],
    services: [{ name: 'smbd', status: 'active' }, { name: 'ssh', status: 'active' }, { name: 'mdmonitor', status: 'active' }] }),
];

// ---- tickets ----
const users = { charles: { login: 'charles', type: 'User' }, jmorales: { login: 'jmorales', type: 'User' }, akim: { login: 'akim', type: 'User' }, bot: { login: 'github-actions[bot]', type: 'Bot' } };

const T = [
  // [title, priority, status, type, client, device, createdMinAgo, assignee, desc, comments[[minAgo,user,body]], closedMinAgo]
  ['Disk D: is 93% full on MRD-SRV-01', 'P2', 'new', 'alert', 'maple-ridge-dental', 'MRD-SRV-01', 38, null, 'Raised automatically by the OpsBeacon monitor.\n\n**Check:** disk:D:\n**Message:** Disk D: is 93% full (261 GB free)', [[38, 'bot', 'Alert opened by monitor run #812.']]],
  ['Microsoft Defender real-time protection is OFF on RBCU-TELLER-02', 'P1', 'in-progress', 'alert', 'riverbend-cu', 'RBCU-TELLER-02', 12, 'akim', 'Raised automatically by the OpsBeacon monitor.\n\n**Check:** av\n**Message:** Microsoft Defender real-time protection is OFF', [[12, 'bot', 'Alert opened by monitor run #815.'], [6, 'akim', 'Looking now — GPO change last night may have disabled it. Queued the Defender status script.']]],
  ['GLF-YARD-PI-02 is offline', 'P2', 'waiting', 'alert', 'great-lakes-freight', 'GLF-YARD-PI-02', 95, 'jmorales', 'Raised automatically by the OpsBeacon monitor.\n\n**Check:** offline', [[95, 'bot', 'Alert opened by monitor run #806.'], [70, 'jmorales', 'Called Owen — yard lost power during the storm. Waiting on site to confirm the Pi is back on UPS.']]],
  ['Dispatch PC 2 extremely slow', 'P2', 'in-progress', 'incident', 'great-lakes-freight', 'GLF-DISPATCH-02', 140, 'jmorales', 'Owen reports the second dispatch workstation takes minutes to open the TMS app. Started this morning.', [[118, 'jmorales', 'Confirmed CPU pinned at 90%+. Suspect the TMS updater stuck in a loop.']]],
  ['New hire laptop setup — 2 hygienists', 'P3', 'in-progress', 'request', 'maple-ridge-dental', null, 1300, 'charles', 'Dana needs two laptops imaged and joined before Monday. Standard clinical build + Dentrix client.', [[1250, 'charles', 'Ordered 2x Latitude 5450 — arriving Thursday.']]],
  ['Shared mailbox for loan officers', 'P4', 'new', 'request', 'riverbend-cu', null, 260, null, 'Priya requests a shared mailbox loans@ with access for 4 loan officers.', []],
  ['Printer in plan room jams on 24x36', 'P3', 'waiting', 'incident', 'summit-arch', null, 2900, 'akim', 'Large-format plotter jams on every 24x36 sheet since the roll change.', [[2800, 'akim', 'Walked Leo through re-seating the roll. Waiting on vendor for replacement guide.']]],
  ['Teller PCs prompt for reboot during business hours', 'P3', 'new', 'problem', 'riverbend-cu', null, 500, null, 'Multiple tellers saw restart prompts at 11:00. Need maintenance window policy for updates.', []],
  ['Upgrade Summit NAS Pi to RAID1 monitoring', 'P4', 'in-progress', 'change', 'summit-arch', 'SUMMIT-NAS-PI', 4000, 'charles', 'Planned change: install mdmonitor alerts and add RAID health to OpsBeacon checks.', [[3900, 'charles', 'Change approved by Leo. Scheduled for Friday 6pm.']]],
  ['X-ray workstation reboot pending 6 days', 'P3', 'new', 'alert', 'maple-ridge-dental', 'MRD-XRAY-02', 380, null, 'Raised automatically by the OpsBeacon monitor.\n\n**Check:** reboot', [[380, 'bot', 'Alert opened by monitor run #790.']]],
  ['VPN drops every hour for remote estimator', 'P2', 'closed', 'incident', 'great-lakes-freight', null, 3100, 'jmorales', 'Remote estimator loses VPN every ~60 minutes.', [[3060, 'jmorales', 'Rekey lifetime mismatch on the firewall. Fixed and monitored for 2h.']], 2900],
  ['Password reset — front desk', 'P3', 'closed', 'request', 'maple-ridge-dental', null, 1800, 'charles', 'Front desk user locked out.', [[1795, 'charles', 'Reset and unlocked. User confirmed.']], 1790],
  ['Wi-Fi dead zone in conference room B', 'P4', 'closed', 'incident', 'summit-arch', null, 7000, 'akim', 'No signal in conference room B.', [[6800, 'akim', 'Added a ceiling AP and adjusted channel plan.']], 6500],
  ['Core switch firmware update', 'P3', 'closed', 'change', 'riverbend-cu', null, 9000, 'charles', 'Scheduled firmware update for core switch stack.', [[8000, 'charles', 'Completed in maintenance window; no issues.']], 7900],
  ['Card printer offline at branch 2', 'P1', 'closed', 'incident', 'riverbend-cu', null, 5200, 'akim', 'Instant-issue card printer offline, members waiting.', [[5180, 'akim', 'Driver reinstalled remotely; printing again.']], 5150],
];

const timeLog = [
  // [ticketIndex, minutes, tech, minAgo, note, billable]
  [1, 25, 'akim', 5, 'Remote review of Defender policy', true],
  [3, 45, 'jmorales', 110, 'Investigated TMS updater loop', true],
  [4, 90, 'charles', 1200, 'Imaging prep and procurement', true],
  [6, 30, 'akim', 2790, 'Phone support with Leo', true],
  [8, 60, 'charles', 3850, 'Change planning', true],
  [10, 120, 'jmorales', 2950, 'Firewall troubleshooting', true],
  [11, 10, 'charles', 1792, 'Password reset', true],
  [12, 180, 'akim', 6550, 'Onsite AP install', true],
  [13, 150, 'charles', 7950, 'Firmware update window', true],
  [14, 40, 'akim', 5160, 'Card printer driver fix', true],
  [3, 20, 'jmorales', 30, 'Internal notes / research', false],
];

function buildIssues() {
  const issues = [];
  const comments = [];
  let cid = 1000;
  T.forEach((row, i) => {
    const [title, priority, status, type, client, dev, ago, assignee, desc, cmts, closedAgo] = row;
    const number = T.length - i + 100;
    const t = { labels: [], priority, status, type, client };
    const issue = {
      number, title,
      body: buildBody(desc, { client, device: dev, source: type === 'alert' ? 'monitor' : 'console', ...(type === 'alert' ? { alert_key: `${dev}:${desc.match(/\*\*Check:\*\* (\S+)/)?.[1] || 'x'}` } : {}) }),
      labels: labelsFor(t).map((name) => ({ name })),
      state: status === 'closed' ? 'closed' : 'open',
      assignees: assignee ? [{ login: assignee }] : [],
      user: type === 'alert' ? users.bot : users.charles,
      created_at: iso(ago * MIN), updated_at: iso(Math.min(ago, ...(cmts.map((c) => c[0]))) * MIN),
      closed_at: closedAgo ? iso(closedAgo * MIN) : null,
      comments: cmts.length,
      html_url: '#',
    };
    issues.push(issue);
    cmts.forEach(([mAgo, u, body]) => comments.push({ id: cid++, issue_number: number, user: users[u], body, created_at: iso(mAgo * MIN) }));
  });
  timeLog.forEach(([ti, minutes, tech, mAgo, note, billable]) => {
    comments.push({ id: cid++, issue_number: issues[ti].number, user: users[tech], created_at: iso(mAgo * MIN),
      body: `<!-- ob-time ${JSON.stringify({ minutes, billable, tech })} -->\n⏱ **${minutes} min** ${billable ? '' : '(non-billable) '}— ${note}` });
  });
  issues.forEach((iss) => { iss.comments = comments.filter((c) => c.issue_number === iss.number).length; });
  return { issues, comments };
}

const SCRIPTS = {
  windows: {
    'disk-cleanup.ps1': '# Clears temp folders and the Windows Update download cache\n$paths = "$env:TEMP\\*", "C:\\Windows\\Temp\\*", "C:\\Windows\\SoftwareDistribution\\Download\\*"\nforeach ($p in $paths) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue }\nGet-PSDrive C | Select-Object Used, Free',
    'defender-status.ps1': 'Get-MpComputerStatus | Select-Object AMServiceEnabled, AntivirusEnabled, RealTimeProtectionEnabled, AntivirusSignatureLastUpdated',
    'restart-spooler.ps1': 'Restart-Service -Name Spooler -Force\nGet-Service Spooler',
    'top-processes.ps1': 'Get-Process | Sort-Object CPU -Descending | Select-Object -First 10 Name, Id, CPU, WS',
  },
  linux: {
    'disk-usage.sh': '#!/bin/sh\ndf -h -x tmpfs -x devtmpfs',
    'apt-upgrade.sh': '#!/bin/sh\napt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get -y -q upgrade',
    'pi-health.sh': '#!/bin/sh\nvcgencmd measure_temp 2>/dev/null; vcgencmd get_throttled 2>/dev/null; uptime',
    'top-processes.sh': '#!/bin/sh\nps aux --sort=-%cpu | head -n 11',
  },
};

const KB = {
  'onboarding-new-workstation.md': '# Onboarding a new workstation\n\n1. Image with the standard build.\n2. Join the domain / Entra ID.\n3. Install the OpsBeacon agent:\n\n```powershell\nirm https://<your-pages>/agents/windows/install.ps1 | iex\n```\n\n4. Confirm the device appears under **Devices** within 5 minutes.\n5. Assign it to the right client in `config.json` if needed.',
  'disk-space-alerts.md': '# Responding to disk space alerts\n\n- Run **disk-cleanup.ps1** (Windows) or **disk-usage.sh** (Linux) from the device page.\n- If the volume is a data drive, check for runaway backups or logs.\n- Above 95%: escalate to P1 and call the client.\n\n> Alerts close automatically when usage drops below the threshold.',
  'sla-policy.md': '# SLA policy\n\n| Priority | First response | Resolution |\n|---|---|---|\n| P1 Critical | 15 min | 4 h |\n| P2 High | 1 h | 8 h |\n| P3 Medium | 4 h | 24 h |\n| P4 Low | 8 h | 3 days |\n\nClocks run 24x7. The monitor workflow labels breached tickets `sla:breached`.',
};

export class DemoBackend {
  constructor() {
    this.mode = 'demo';
    this.repo = 'demo/opsbeacon-data';
    const { issues, comments } = buildIssues();
    this.issues = issues;
    this.comments = comments;
    this.devices = DEVICES;
    this.jobs = {
      'RBCU-TELLER-02': [{ id: 'demo-1', device: 'RBCU-TELLER-02', platform: 'windows', script: 'defender-status.ps1', status: 'done', exit_code: 0,
        requested_by: 'akim', requested_at: iso(5 * MIN), finished_at: iso(4 * MIN),
        output: 'AMServiceEnabled          : True\nAntivirusEnabled          : True\nRealTimeProtectionEnabled : False\nAntivirusSignatureLastUpdated : ' + new Date().toDateString() }],
    };
    this.kb = { ...KB };
  }
  async init() { this.config = CONFIG; return this; }
  whoami() { return 'charles'; }
  getConfig() { return this.config; }
  refresh() {}

  async listTickets() { return this.issues.map(ticketFromIssue).sort((a, b) => b.number - a.number); }
  async listAllComments() { return [...this.comments].sort((a, b) => a.created_at.localeCompare(b.created_at)); }
  async getTicket(n) {
    const issue = this.issues.find((i) => i.number === Number(n));
    if (!issue) throw new Error(`Ticket #${n} not found`);
    return { ticket: ticketFromIssue(issue), comments: this.comments.filter((c) => c.issue_number === issue.number).sort((a, b) => a.created_at.localeCompare(b.created_at)) };
  }
  async createTicket(f) {
    const number = Math.max(...this.issues.map((i) => i.number)) + 1;
    const t = { labels: [], priority: f.priority, status: 'new', type: f.type, client: f.client || null };
    const now = new Date().toISOString();
    const issue = {
      number, title: f.title, body: buildBody(f.description, { client: f.client, device: f.device || null, contact: f.contact || null, source: 'console' }),
      labels: labelsFor(t).map((name) => ({ name })), state: 'open',
      assignees: f.assignee ? [{ login: f.assignee }] : [], user: users.charles,
      created_at: now, updated_at: now, closed_at: null, comments: 0, html_url: '#',
    };
    this.issues.push(issue);
    return ticketFromIssue(issue);
  }
  async updateTicket(ticket, changes) {
    const issue = this.issues.find((i) => i.number === ticket.number);
    const next = { ...ticket, ...changes };
    issue.labels = labelsFor(next).map((name) => ({ name }));
    issue.state = next.status === 'closed' ? 'closed' : 'open';
    issue.closed_at = issue.state === 'closed' ? new Date().toISOString() : null;
    if (changes.assignees) issue.assignees = changes.assignees.map((login) => ({ login }));
    issue.updated_at = new Date().toISOString();
    const diffs = Object.keys(changes).filter((k) => JSON.stringify(changes[k]) !== JSON.stringify(ticket[k]));
    if (diffs.length) {
      const text = diffs.map((k) => `**${k}**: ${[].concat(ticket[k] ?? '—').join(', ')} → ${[].concat(changes[k] ?? '—').join(', ')}`).join('  \n');
      await this.addComment(ticket.number, `<!-- ob-event ${JSON.stringify({ changes })} -->\n${text}`);
    }
    return ticketFromIssue(issue);
  }
  async addComment(n, body) {
    const c = { id: Date.now() + Math.random(), issue_number: Number(n), user: users.charles, body, created_at: new Date().toISOString() };
    this.comments.push(c);
    const issue = this.issues.find((i) => i.number === Number(n));
    if (issue) { issue.comments += 1; issue.updated_at = c.created_at; }
    return c;
  }

  async listDevices() { return this.devices; }
  async getDevice(id) { return this.devices.find((d) => d.id === id) || null; }
  async listJobs(id) { return [...(this.jobs[id] || [])].sort((a, b) => b.requested_at.localeCompare(a.requested_at)); }
  async queueJob(deviceId, platform, script) {
    const job = { id: 'demo-' + Date.now(), device: deviceId, platform, script, status: 'queued', requested_by: 'charles', requested_at: new Date().toISOString() };
    (this.jobs[deviceId] = this.jobs[deviceId] || []).push(job);
    // Simulate the agent picking it up on its next check-in.
    setTimeout(() => {
      job.status = 'done'; job.exit_code = 0; job.finished_at = new Date().toISOString();
      job.output = `[demo] ${script} ran on ${deviceId}.\nIn live mode the agent downloads scripts/${platform}/${script} from your data repo, runs it, and writes the output here.`;
    }, 4000);
    return job;
  }
  async listScripts(platform) { return Object.keys(SCRIPTS[platform] || {}); }
  async getScript(platform, name) { return (SCRIPTS[platform] || {})[name] || ''; }
  async listKB() { return Object.keys(this.kb); }
  async getKB(name) { return this.kb[name] ?? null; }
  async saveKB(name, text) { this.kb[name] = text; }
}
