// OpsBeacon — demo backend. Same interface as GitHubBackend, fully in memory.
// Data is generated relative to "now" so SLA clocks and check-ins look live.
// All companies, people and devices are fictional.
import { ticketFromIssue, buildBody, labelsFor, normalizeConfig, timeEntryBody } from './model.js';
import { TEMPLATE_FILES } from './template-bundle.js';
import { AGENT_VERSION } from './version.js';

const MIN = 60 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const isoAhead = (msAhead) => new Date(Date.now() + msAhead).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (v) => JSON.parse(JSON.stringify(v));

let seed = 42;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

const templateConfig = JSON.parse(TEMPLATE_FILES['config.json']);

const CONFIG = normalizeConfig({
  ...templateConfig,
  name: 'OpsBeacon Demo IT',
  technicians: [{ login: 'charles', name: 'Charles' }, { login: 'jmorales', name: 'Jordan Morales' }, { login: 'akim', name: 'Alex Kim' }],
  companies: [
    { slug: 'maple-ridge-dental', name: 'Maple Ridge Dental', phone: '(555) 201-4410', email: 'office@mapleridgedental.example', address: '120 Maple Ridge Rd', plan: 'Managed Pro', rate: 125,
      notes: 'Imaging PCs must not reboot 8–5. Dentrix server is MRD-SRV-01.',
      contacts: [{ name: 'Dana Whitfield', role: 'Office manager', email: 'dana@mapleridgedental.example', phone: '(555) 201-4410' }, { name: 'Dr. Ken Ortiz', role: 'Owner', email: 'ken@mapleridgedental.example', phone: '(555) 201-4499' }] },
    { slug: 'great-lakes-freight', name: 'Great Lakes Freight Co.', phone: '(555) 388-1022', email: 'ops@glfreight.example', address: '9 Harbor Industrial Pkwy', plan: 'Managed Pro', rate: 110,
      notes: 'Yard Pis run on a UPS in the gate shack. Digi IX30 is the main router.',
      contacts: [{ name: 'Owen Price', role: 'Operations manager', email: 'owen@glfreight.example', phone: '(555) 388-1022' }, { name: 'Tasha Bell', role: 'Dispatch lead', email: 'tasha@glfreight.example', phone: '(555) 388-1030' }] },
    { slug: 'riverbend-cu', name: 'Riverbend Credit Union', phone: '(555) 640-7781', email: 'it@riverbendcu.example', address: '1 Riverbend Plaza', plan: 'Enterprise', rate: 150,
      notes: 'Change freeze the last 2 business days of each month.',
      contacts: [{ name: 'Priya Natarajan', role: 'IT liaison', email: 'priya@riverbendcu.example', phone: '(555) 640-7781' }, { name: 'Marcus Lee', role: 'Branch manager', email: 'marcus@riverbendcu.example', phone: '(555) 640-7700' }] },
    { slug: 'summit-arch', name: 'Summit Architecture', phone: '(555) 912-3055', email: 'studio@summitarch.example', address: '44 Summit Ave, Suite 3', plan: 'Essentials', rate: 95,
      notes: 'CAD files live on SUMMIT-NAS-PI (RAID 1).',
      contacts: [{ name: 'Leo Brandt', role: 'Principal', email: 'leo@summitarch.example', phone: '(555) 912-3055' }] },
  ],
  alerts: { ...templateConfig.alerts, mention: ['charles'] },
  policy: {
    thresholds: {},
    watch_services: { windows: ['Spooler', 'WinDefend'], linux: ['ssh'] },
    clients: { 'riverbend-cu': { thresholds: { disk_warn_percent: 80 } } },
    devices: {
      'GLF-YARD-PI-01': { probes: [
        { name: 'Digi IX30 router', host: '192.168.20.1', port: 443 },
        { name: 'Yard gate camera', host: '192.168.20.90' },
        { name: 'Dispatch NAS (SMB)', host: '192.168.20.12', port: 445 },
      ] },
      'SUMMIT-NAS-PI': { watch_services: ['smbd', 'mdmonitor'] },
      'MRD-SRV-01': { thresholds: { disk_warn_percent: 88, disk_crit_percent: 92 } },
    },
  },
  devices: {
    'MRD-XRAY-02': { notes: 'Imaging PC — never reboot during patient hours (8–5).', tags: ['imaging'], location: 'Operatory 3' },
    'GLF-YARD-PI-02': { maintenance_until: isoAhead(3 * 3600 * 1000), notes: 'Yard power work — Pi will be back on UPS this afternoon.', location: 'Gate shack' },
    'GLF-YARD-PI-01': { tags: ['site-probe'], location: 'Gate shack', notes: 'Watches the router, camera and NAS for the yard.' },
    'SUMMIT-OLD-PC': { retired: true, notes: 'Replaced by SUMMIT-CAD-01.' },
    'MRD-SRV-01': { tags: ['server'], location: 'Server closet' },
  },
});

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

function trend(disks, growthPerDay = 0) {
  const out = [];
  for (let i = 29; i >= 0; i--) {
    const v = {};
    for (const d of disks) v[d.mount] = Math.max(1, Math.round((d.percent - (d.mount === growthPerDay.mount ? growthPerDay.rate * i : 0) + (rnd() - 0.5) * 0.4) * 10) / 10);
    out.push({ d: new Date(Date.now() - i * 86400000).toISOString().slice(0, 10), v });
  }
  return out;
}

function device(d) {
  const win = d.platform === 'windows';
  const disks = d.disks || [{ mount: win ? 'C:' : '/', fs: win ? 'NTFS' : 'ext4', total_gb: win ? 476 : 117, used_gb: Math.round((win ? 476 : 117) * d.disk / 100), free_gb: Math.round((win ? 476 : 117) * (100 - d.disk) / 100), percent: d.disk }];
  const h = history({ cpu: d.cpu, mem: d.mem, disk: Math.max(...disks.map((x) => x.percent)) }, d.spread || 18);
  const last = h[h.length - 1];
  const ramMb = d.ramMb || (win ? 16384 : 8192);
  return {
    id: d.id, hostname: d.hostname || d.id.toLowerCase(), client: d.client, platform: d.platform,
    os: d.os, model: d.model, serial: d.serial || `SN${Math.round(rnd() * 1e8)}`,
    agent_version: d.agent || AGENT_VERSION,
    last_seen: iso(d.seenAgo ?? Math.round(rnd() * 4 * MIN)),
    boot_time: iso((d.uptimeDays || 3) * 1440 * MIN), uptime_sec: (d.uptimeDays || 3) * 86400,
    logged_in_user: d.user || null,
    cpu: { model: d.cpuModel || (win ? 'Intel Core i5-12500' : 'Cortex-A76 (Raspberry Pi 5)'), cores: d.cores || (win ? 12 : 4), percent: last.cpu },
    memory: { total_mb: ramMb, used_mb: Math.round(ramMb * last.mem / 100), percent: last.mem },
    disks,
    network: { ips: [d.ip] },
    temperature_c: win ? null : d.temp || 52,
    power: win ? null : (d.power || { throttled: '0x0', under_voltage: false, throttled_now: false }),
    raid: d.raid || null,
    disk_health: win ? (d.diskHealth || [{ name: d.model.includes('PowerEdge') ? 'PERC H355 Virtual Disk' : 'NVMe SSD', health: 'Healthy', media: 'SSD' }]) : null,
    updates: { pending: d.updates ?? 0, titles: d.updateTitles || [], checked_at: iso(2 * 3600 * 1000) },
    reboot_required: !!d.reboot,
    services: d.services || (win
      ? [{ name: 'Spooler', status: 'running' }, { name: 'WinDefend', status: 'running' }]
      : [{ name: 'ssh', status: 'active' }]),
    security: win ? { av_enabled: d.av !== false, firewall_enabled: true, bitlocker: d.bitlocker || 'On', av_signature_age_days: d.sigAge ?? 0 } : null,
    probes: d.probes || [],
    alerts: d.alerts || [],
    allow_jobs: d.allowJobs !== false,
    history: h,
    disk_trend: trend(disks, d.growth || 0),
    inventory_at: iso(5 * 3600 * 1000),
  };
}

const DEVICES = [
  device({ id: 'MRD-FRONTDESK-01', client: 'maple-ridge-dental', platform: 'windows', os: 'Windows 11 Pro 24H2', model: 'Dell OptiPlex 7010', cpu: 14, mem: 48, disk: 61, ip: '10.10.1.21', user: 'frontdesk', updates: 3,
    updateTitles: ['2026-12 Cumulative Update for Windows 11 Version 24H2 (KB5072033)', 'Security Intelligence Update for Microsoft Defender Antivirus', 'Microsoft Edge 143.0'] }),
  device({ id: 'MRD-XRAY-02', client: 'maple-ridge-dental', platform: 'windows', os: 'Windows 11 Pro 23H2', model: 'HP Z2 G9', cpu: 22, mem: 63, disk: 79, ip: '10.10.1.40', user: 'imaging', updates: 7, reboot: true, uptimeDays: 9,
    updateTitles: ['2026-12 Cumulative Update for Windows 11 Version 23H2', '2026-11 .NET Framework 4.8.1 Update', 'HP Z2 BIOS 02.18'],
    alerts: [{ check: 'reboot', severity: 'warning', message: 'Reboot pending; up 9 days' }] }),
  device({ id: 'MRD-SRV-01', hostname: 'mrd-srv-01', client: 'maple-ridge-dental', platform: 'windows', os: 'Windows Server 2022 Standard', model: 'Dell PowerEdge T350', cpu: 35, mem: 71, disk: 93, ip: '10.10.1.5', cpuModel: 'Intel Xeon E-2378', cores: 16, ramMb: 65536, uptimeDays: 41,
    disks: [{ mount: 'C:', fs: 'NTFS', total_gb: 238, used_gb: 151, free_gb: 87, percent: 63 }, { mount: 'D:', fs: 'NTFS', label: 'Imaging', total_gb: 3726, used_gb: 3465, free_gb: 261, percent: 93 }],
    growth: { mount: 'D:', rate: 0.6 },
    alerts: [{ check: 'disk:D:', severity: 'critical', message: 'Disk D: is 93% full (261 GB free)' }] }),
  device({ id: 'GLF-DISPATCH-01', client: 'great-lakes-freight', platform: 'windows', os: 'Windows 11 Pro 24H2', model: 'Lenovo ThinkCentre M70q', cpu: 9, mem: 42, disk: 47, ip: '192.168.20.31', user: 'dispatch1' }),
  device({ id: 'GLF-DISPATCH-02', client: 'great-lakes-freight', platform: 'windows', os: 'Windows 11 Pro 24H2', model: 'Lenovo ThinkCentre M70q', cpu: 91, mem: 87, disk: 52, ip: '192.168.20.32', user: 'dispatch2', spread: 6, agent: '1.0.0',
    alerts: [{ check: 'cpu', severity: 'warning', message: 'CPU above 90% for 3 check-ins in a row' }] }),
  device({ id: 'GLF-YARD-PI-01', client: 'great-lakes-freight', platform: 'linux', os: 'Raspberry Pi OS 12 (bookworm)', model: 'Raspberry Pi 5 Model B Rev 1.0', cpu: 18, mem: 34, disk: 29, ip: '192.168.20.60', temp: 58,
    probes: [
      { name: 'Digi IX30 router', target: '192.168.20.1:443', ok: true, latency_ms: 2.1, fails: 0 },
      { name: 'Yard gate camera', target: '192.168.20.90', ok: false, latency_ms: null, fails: 3, error: 'no reply' },
      { name: 'Dispatch NAS (SMB)', target: '192.168.20.12:445', ok: true, latency_ms: 1.4, fails: 0 },
    ],
    alerts: [{ check: 'probe:Yard gate camera', severity: 'critical', message: 'Yard gate camera (192.168.20.90) is not responding — 3 checks in a row' }] }),
  device({ id: 'GLF-YARD-PI-02', client: 'great-lakes-freight', platform: 'linux', os: 'Raspberry Pi OS 12 (bookworm)', model: 'Raspberry Pi 5 Model B Rev 1.0', cpu: 0, mem: 0, disk: 31, ip: '192.168.20.61', seenAgo: 97 * MIN,
    power: { throttled: '0x50005', under_voltage: true, throttled_now: true } }),
  device({ id: 'RBCU-TELLER-01', client: 'riverbend-cu', platform: 'windows', os: 'Windows 11 Enterprise 24H2', model: 'HP EliteDesk 800 G9', cpu: 11, mem: 52, disk: 44, ip: '172.16.4.11', user: 'teller01' }),
  device({ id: 'RBCU-TELLER-02', client: 'riverbend-cu', platform: 'windows', os: 'Windows 11 Enterprise 24H2', model: 'HP EliteDesk 800 G9', cpu: 13, mem: 55, disk: 46, ip: '172.16.4.12', user: 'teller02', av: false, sigAge: 6,
    alerts: [{ check: 'av', severity: 'critical', message: 'Microsoft Defender real-time protection is OFF' }, { check: 'av-signatures', severity: 'warning', message: 'Defender definitions are 6 days old' }] }),
  device({ id: 'RBCU-LOBBY-KIOSK', client: 'riverbend-cu', platform: 'linux', os: 'Ubuntu 24.04.3 LTS', model: 'Intel NUC13ANHi3', cpu: 7, mem: 29, disk: 22, ip: '172.16.4.80', cpuModel: 'Intel Core i3-1315U', cores: 8, ramMb: 8192, updates: 14, temp: 47,
    power: null, updateTitles: ['openssl', 'libssl3t64', 'linux-image-generic', 'firefox', 'tzdata'] }),
  device({ id: 'SUMMIT-CAD-01', client: 'summit-arch', platform: 'windows', os: 'Windows 11 Pro 24H2', model: 'Dell Precision 3660', cpu: 46, mem: 77, disk: 58, ip: '10.0.0.15', user: 'lbrandt', cpuModel: 'Intel Core i9-13900', cores: 24, ramMb: 65536, bitlocker: 'Off' }),
  device({ id: 'SUMMIT-NAS-PI', client: 'summit-arch', platform: 'linux', os: 'Raspberry Pi OS 12 (bookworm)', model: 'Raspberry Pi 5 Model B Rev 1.0', cpu: 12, mem: 41, disk: 74, ip: '10.0.0.9', temp: 63, uptimeDays: 22,
    disks: [{ mount: '/', fs: 'ext4', total_gb: 58, used_gb: 21, free_gb: 37, percent: 36 }, { mount: '/mnt/raid', fs: 'ext4', total_gb: 1863, used_gb: 1379, free_gb: 484, percent: 74 }],
    growth: { mount: '/mnt/raid', rate: 0.25 },
    raid: [{ name: 'md0', level: 'raid1', state: 'clean', devices: '2/2', status: '[UU]', degraded: false, members: ['sda1', 'sdb1'] }],
    services: [{ name: 'ssh', status: 'active' }, { name: 'smbd', status: 'active' }, { name: 'mdmonitor', status: 'active' }] }),
  device({ id: 'SUMMIT-OLD-PC', client: 'summit-arch', platform: 'windows', os: 'Windows 10 Pro 22H2', model: 'Dell OptiPlex 3050', cpu: 0, mem: 0, disk: 81, ip: '10.0.0.22', seenAgo: 40 * 86400 * 1000, agent: '1.0.0' }),
];

function inventoryFor(dev) {
  const win = dev.platform === 'windows';
  const software = win
    ? [['7-Zip 24.08 (x64)', '24.08', 'Igor Pavlov'], ['Adobe Acrobat Reader', '25.001.20432', 'Adobe'], ['Google Chrome', '143.0.7499.41', 'Google LLC'],
      ['Microsoft 365 Apps for business', '16.0.19127', 'Microsoft Corporation'], ['Microsoft Edge', '143.0.3650.66', 'Microsoft Corporation'],
      ['Microsoft Teams', '25290.205', 'Microsoft Corporation'], ['Notepad++ (64-bit x64)', '8.8.8', 'Notepad++ Team'], ['Zoom Workplace', '6.6.11', 'Zoom Communications'],
      ...(dev.client === 'maple-ridge-dental' ? [['Dentrix G7', '7.6.2', 'Henry Schein One'], ['Sidexis 4', '4.4', 'Dentsply Sirona']] : []),
      ...(dev.client === 'summit-arch' ? [['Autodesk AutoCAD 2026', '25.1', 'Autodesk'], ['SketchUp 2025', '25.0', 'Trimble']] : [])]
    : [['curl', '7.88.1'], ['git', '2.39.5'], ['mdadm', '4.2-5'], ['python3', '3.11.2'], ['samba', '4.17.12'], ['tailscale', '1.90.4'], ['vim', '9.0.1378']];
  return {
    id: dev.id, collected_at: dev.inventory_at,
    hardware: {
      manufacturer: win ? dev.model.split(' ')[0] : 'Raspberry Pi Ltd', model: dev.model, serial: dev.serial,
      bios: win ? '1.24.0' : 'firmware 2025-11-05', cpu: dev.cpu.model, cores: dev.cpu.cores, memory_gb: Math.round(dev.memory.total_mb / 1024),
      disks: dev.disks.map((d) => ({ name: d.mount, model: win ? 'NVMe SSD' : (d.mount === '/' ? 'SanDisk Extreme 64GB' : 'WD Red Plus 2TB (x2, RAID 1)'), size_gb: d.total_gb, type: 'SSD' })),
      nics: [{ name: win ? 'Ethernet' : 'eth0', mac: `D8:3A:DD:${Math.round(rnd() * 89 + 10)}:${Math.round(rnd() * 89 + 10)}:${Math.round(rnd() * 89 + 10)}`, ips: dev.network.ips }],
    },
    os: { name: dev.os, version: win ? '10.0.26100' : '12', install_date: '2025-06-14', kernel: win ? null : '6.12.47+rpt-rpi-2712' },
    software: software.map(([name, version, publisher]) => ({ name, version, publisher: publisher || '' })),
    software_count: software.length,
  };
}

// ---------------------------------------------------------------- tickets
const users = { charles: { login: 'charles', type: 'User' }, jmorales: { login: 'jmorales', type: 'User' }, akim: { login: 'akim', type: 'User' }, bot: { login: 'github-actions[bot]', type: 'Bot' } };
const evBody = (changes, text) => `<!-- ob-event ${JSON.stringify({ changes })} -->\n${text}`;

// [title, priority, status, type, client, device, contact, createdMinAgo, assignee, desc, comments[[minAgo,user,body]], closedMinAgo]
const T = [
  ['Disk D: is 93% full on MRD-SRV-01', 'P2', 'new', 'alert', 'maple-ridge-dental', 'MRD-SRV-01', null, 38, null, 'Raised automatically by the OpsBeacon monitor.\n\n**Device:** MRD-SRV-01\n**Check:** disk:D:\n**Severity:** critical\n**Message:** Disk D: is 93% full (261 GB free)', [[38, 'bot', 'Alert opened by monitor run #812. @charles heads up.']]],
  ['Microsoft Defender real-time protection is OFF on RBCU-TELLER-02', 'P1', 'in-progress', 'alert', 'riverbend-cu', 'RBCU-TELLER-02', null, 12, 'akim', 'Raised automatically by the OpsBeacon monitor.\n\n**Device:** RBCU-TELLER-02\n**Check:** av\n**Severity:** critical', [[12, 'bot', 'Alert opened by monitor run #815. @charles heads up.'], [6, 'akim', evBody({ status: 'in-progress', assignees: ['akim'] }, '**status**: new → in-progress  \n**assignees**: — → akim')], [5, 'akim', 'Looking now — last night\'s GPO change may have disabled it. Queued the Defender status script.']]],
  ['Yard gate camera (192.168.20.90) is not responding on GLF-YARD-PI-01', 'P2', 'new', 'alert', 'great-lakes-freight', 'GLF-YARD-PI-01', null, 22, null, 'Raised automatically by the OpsBeacon monitor.\n\n**Device:** GLF-YARD-PI-01\n**Check:** probe:Yard gate camera\n**Severity:** critical', [[22, 'bot', 'Alert opened by monitor run #813. @charles heads up.']]],
  ['Dispatch PC 2 extremely slow', 'P2', 'in-progress', 'incident', 'great-lakes-freight', 'GLF-DISPATCH-02', 'Tasha Bell', 140, 'jmorales', 'Tasha reports the second dispatch workstation takes minutes to open the TMS app. Started this morning.', [[118, 'jmorales', evBody({ status: 'in-progress' }, '**status**: new → in-progress')], [117, 'jmorales', 'Confirmed CPU pinned at 90%+. Suspect the TMS updater stuck in a loop.']]],
  ['New hire laptop setup — 2 hygienists', 'P3', 'in-progress', 'request', 'maple-ridge-dental', null, 'Dana Whitfield', 1300, 'charles', '**Start date:** Monday\n**Role / department:** Hygiene\n\n- [x] Create accounts (email, VPN, line-of-business apps)\n- [ ] Prepare and image computer\n- [ ] Install OpsBeacon agent\n- [ ] Walk through first-day login', [[1250, 'charles', 'Ordered 2x Latitude 5450 — arriving Thursday.']]],
  ['Shared mailbox for loan officers', 'P4', 'new', 'request', 'riverbend-cu', null, 'Priya Natarajan', 260, null, 'Priya requests a shared mailbox loans@ with access for 4 loan officers.', []],
  ['Plotter jams on 24x36 sheets', 'P3', 'waiting', 'incident', 'summit-arch', null, 'Leo Brandt', 2900, 'akim', 'Large-format plotter jams on every 24x36 sheet since the roll change.', [[2860, 'akim', evBody({ status: 'in-progress' }, '**status**: new → in-progress')], [2800, 'akim', evBody({ status: 'waiting' }, '**status**: in-progress → waiting\n\nWalked Leo through re-seating the roll. Waiting on the vendor for a replacement paper guide.')]]],
  ['Teller PCs prompt for reboot during business hours', 'P3', 'new', 'problem', 'riverbend-cu', null, 'Marcus Lee', 500, null, 'Multiple tellers saw restart prompts at 11:00. Need a maintenance window policy for updates.', []],
  ['Add RAID health alerts for the Summit NAS', 'P4', 'in-progress', 'change', 'summit-arch', 'SUMMIT-NAS-PI', 'Leo Brandt', 4000, 'charles', '**What is changing:** watch mdmonitor + RAID status in OpsBeacon\n**When:** Friday 6pm\n**Back-out plan:** remove the device policy', [[3900, 'charles', 'Change approved by Leo. Scheduled for Friday 6pm.']]],
  ['Reboot pending; up 9 days on MRD-XRAY-02', 'P3', 'new', 'alert', 'maple-ridge-dental', 'MRD-XRAY-02', null, 380, null, 'Raised automatically by the OpsBeacon monitor.\n\n**Device:** MRD-XRAY-02\n**Check:** reboot', [[380, 'bot', 'Alert opened by monitor run #790.']]],
  ['Printer offline at front desk', 'P3', 'resolved', 'incident', 'maple-ridge-dental', 'MRD-FRONTDESK-01', 'Dana Whitfield', 1900, 'charles', 'Front desk label printer shows offline.', [[1880, 'charles', 'Restarted the spooler remotely and re-added the printer.'], [1870, 'charles', evBody({ status: 'resolved' }, '**status**: new → resolved\n\nAsked Dana to confirm it prints.')]]],
  ['VPN drops every hour for remote estimator', 'P2', 'closed', 'incident', 'great-lakes-freight', null, 'Owen Price', 3100, 'jmorales', 'Remote estimator loses VPN every ~60 minutes.', [[3060, 'jmorales', 'Rekey lifetime mismatch on the firewall. Fixed and monitored for 2h.']], 2900],
  ['Password reset — front desk', 'P3', 'closed', 'request', 'maple-ridge-dental', null, 'Dana Whitfield', 1800, 'charles', 'Front desk user locked out.', [[1795, 'charles', 'Reset and unlocked. User confirmed.']], 1790],
  ['Wi-Fi dead zone in conference room B', 'P4', 'closed', 'incident', 'summit-arch', null, 'Leo Brandt', 7000, 'akim', 'No signal in conference room B.', [[6800, 'akim', 'Added a ceiling AP and adjusted the channel plan.']], 6500],
  ['Core switch firmware update', 'P3', 'closed', 'change', 'riverbend-cu', null, 'Priya Natarajan', 9000, 'charles', 'Scheduled firmware update for the core switch stack.', [[8000, 'charles', 'Completed in the maintenance window; no issues.']], 7900],
  ['Card printer offline at branch 2', 'P1', 'closed', 'incident', 'riverbend-cu', null, 'Marcus Lee', 5200, 'akim', 'Instant-issue card printer offline, members waiting.', [[5180, 'akim', 'Driver reinstalled remotely; printing again.']], 5150],
  ['Scanner not detected after Windows update', 'P3', 'closed', 'incident', 'great-lakes-freight', 'GLF-DISPATCH-01', 'Tasha Bell', 30 * 1440, 'jmorales', 'USB document scanner missing after patch Tuesday.', [[30 * 1440 - 50, 'jmorales', 'Rolled back the TWAIN driver; scanner works.']], 30 * 1440 - 60],
  ['Email signatures for new branding', 'P4', 'closed', 'request', 'riverbend-cu', null, 'Priya Natarajan', 35 * 1440, 'charles', 'Roll out new email signatures to all staff.', [[35 * 1440 - 600, 'charles', 'Deployed via transport rule.']], 34 * 1440],
];

// [ticketIndex, minutes, tech, minAgo, note, billable]
const timeLog = [
  [1, 25, 'akim', 5, 'Remote review of Defender policy', true],
  [3, 45, 'jmorales', 110, 'Investigated TMS updater loop', true],
  [4, 90, 'charles', 1200, 'Imaging prep and procurement', true],
  [6, 30, 'akim', 2790, 'Phone support with Leo', true],
  [8, 60, 'charles', 3850, 'Change planning', true],
  [10, 20, 'charles', 1875, 'Spooler restart and printer re-add', true],
  [11, 120, 'jmorales', 2950, 'Firewall troubleshooting', true],
  [12, 10, 'charles', 1792, 'Password reset', true],
  [13, 180, 'akim', 6550, 'Onsite AP install', true],
  [14, 150, 'charles', 7950, 'Firmware update window', true],
  [15, 40, 'akim', 5160, 'Card printer driver fix', true],
  [16, 35, 'jmorales', 30 * 1440 - 55, 'Driver rollback', true],
  [17, 75, 'charles', 34 * 1440 + 30, 'Signature rollout', true],
  [3, 20, 'jmorales', 30, 'Internal notes / research', false],
];

function buildIssues() {
  const issues = [];
  const comments = [];
  let cid = 1000;
  T.forEach((row, i) => {
    const [title, priority, status, type, client, dev, contact, ago, assignee, desc, cmts, closedAgo] = row;
    const number = T.length - i + 100;
    const t = { labels: [], priority, status, type, client };
    const check = (desc.match(/\*\*Check:\*\* ([^\n]+)/) || [])[1];
    const issue = {
      number, title,
      body: buildBody(desc, { client, device: dev, contact, source: type === 'alert' ? 'monitor' : 'console', ...(type === 'alert' ? { alert_key: `${dev}:${check}` } : {}) }),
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
    comments.push({ id: cid++, issue_number: issues[ti].number, user: users[tech], created_at: iso(mAgo * MIN), body: timeEntryBody(minutes, billable, tech, note) });
  });
  issues.forEach((iss) => { iss.comments = comments.filter((c) => c.issue_number === iss.number).length; });
  return { issues, comments };
}

const fromTemplate = (prefix) => Object.fromEntries(Object.entries(TEMPLATE_FILES).filter(([p]) => p.startsWith(prefix)).map(([p, v]) => [p.slice(prefix.length), v]));

export class DemoBackend {
  constructor() {
    this.mode = 'demo';
    this.repo = 'demo/opsbeacon-data';
    this.isSetUp = true;
    this.rate = null;
    const { issues, comments } = buildIssues();
    this.issues = issues;
    this.comments = comments;
    this.devices = DEVICES;
    this.inventory = Object.fromEntries(DEVICES.map((d) => [d.id, inventoryFor(d)]));
    this.jobs = {
      'RBCU-TELLER-02': [{ id: 'demo-1', device: 'RBCU-TELLER-02', platform: 'windows', script: 'defender-status.ps1', status: 'done', exit_code: 0,
        requested_by: 'akim', requested_at: iso(5 * MIN), finished_at: iso(4 * MIN),
        output: 'AMServiceEnabled              : True\nAntivirusEnabled              : True\nRealTimeProtectionEnabled     : False\nAntivirusSignatureLastUpdated : ' + new Date(Date.now() - 6 * 86400000).toDateString() }],
      'SUMMIT-NAS-PI': [{ id: 'demo-2', device: 'SUMMIT-NAS-PI', platform: 'linux', script: 'raid-status.sh', status: 'done', exit_code: 0,
        requested_by: 'charles', requested_at: iso(26 * 60 * MIN), finished_at: iso(26 * 60 * MIN - 60000),
        output: 'Personalities : [raid1]\nmd0 : active raid1 sdb1[1] sda1[0]\n      1953382464 blocks super 1.2 [2/2] [UU]\n      bitmap: 0/15 pages [0KB], 65536KB chunk\n\nunused devices: <none>' }],
    };
    this.scripts = { windows: fromTemplate('scripts/windows/'), linux: fromTemplate('scripts/linux/') };
    this.kb = fromTemplate('kb/');
  }
  async init() { this.config = clone(CONFIG); return this; }
  whoami() { return 'charles'; }
  getConfig() { return this.config; }
  refresh() {}
  async updateConfig(mutate) { const c = clone(this.config); mutate(c); this.config = normalizeConfig(c); return this.config; }

  async listTickets() { return this.issues.map(ticketFromIssue).sort((a, b) => b.number - a.number); }
  async listAllComments() { return [...this.comments].sort((a, b) => a.created_at.localeCompare(b.created_at)); }
  async getTicket(n) {
    const issue = this.issues.find((i) => i.number === Number(n));
    if (!issue) throw Object.assign(new Error(`Ticket #${n} not found`), { friendly: `There's no ticket #${n}.` });
    return { ticket: ticketFromIssue(issue), comments: this.comments.filter((c) => c.issue_number === issue.number).sort((a, b) => a.created_at.localeCompare(b.created_at)) };
  }
  async createTicket(f) {
    const number = Math.max(...this.issues.map((i) => i.number)) + 1;
    const t = { labels: [], priority: f.priority || 'P3', status: 'new', type: f.type || 'incident', client: f.client || null };
    const now = new Date().toISOString();
    const issue = {
      number, title: f.title, body: buildBody(f.description, { client: f.client || null, device: f.device || null, contact: f.contact || null, source: 'console' }),
      labels: labelsFor(t).map((name) => ({ name })), state: 'open',
      assignees: f.assignee ? [{ login: f.assignee }] : [], user: users.charles,
      created_at: now, updated_at: now, closed_at: null, comments: 0, html_url: '#',
    };
    this.issues.push(issue);
    return ticketFromIssue(issue);
  }
  async updateTicket(ticket, changes, { note } = {}) {
    const issue = this.issues.find((i) => i.number === ticket.number);
    const next = { ...ticket, ...changes };
    issue.labels = labelsFor(next).map((name) => ({ name }));
    const wasClosed = issue.state === 'closed';
    issue.state = next.status === 'closed' ? 'closed' : 'open';
    if (issue.state === 'closed' && !wasClosed) issue.closed_at = new Date().toISOString();
    if (issue.state === 'open') issue.closed_at = null;
    if (changes.assignees) issue.assignees = changes.assignees.map((login) => ({ login }));
    if ('title' in changes) issue.title = changes.title;
    if (['description', 'device', 'contact', 'client'].some((k) => k in changes)) {
      issue.body = buildBody(next.description, { ...ticket.meta, client: next.client || null, device: next.device || null, contact: next.contact || null });
    }
    issue.updated_at = new Date().toISOString();
    const logged = ['status', 'priority', 'type', 'client', 'assignees', 'device'].filter((k) => k in changes && JSON.stringify(changes[k]) !== JSON.stringify(ticket[k]));
    if (logged.length || note) {
      const text = logged.map((k) => `**${k}**: ${[].concat(ticket[k] ?? '—').join(', ') || '—'} → ${[].concat(changes[k] ?? '—').join(', ') || '—'}`).join('  \n');
      await this.addComment(ticket.number, `<!-- ob-event ${JSON.stringify({ changes: Object.fromEntries(logged.map((k) => [k, changes[k]])) })} -->\n${[text, note].filter(Boolean).join('\n\n')}`);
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
  async getInventory(id) { return this.inventory[id] || null; }
  async listJobs(id) { return [...(this.jobs[id] || [])].sort((a, b) => b.requested_at.localeCompare(a.requested_at)); }
  async queueJobs(ids, platform, script) {
    return ids.map((deviceId) => {
      const job = { id: 'demo-' + Date.now() + Math.random().toString(36).slice(2, 5), device: deviceId, platform, script, status: 'queued', requested_by: 'charles', requested_at: new Date().toISOString() };
      (this.jobs[deviceId] = this.jobs[deviceId] || []).push(job);
      // Simulate the agent picking it up on its next check-in.
      setTimeout(() => {
        Object.assign(job, { status: 'done', exit_code: 0, finished_at: new Date().toISOString(),
          output: `[demo] ${script} ran on ${deviceId}.\nIn live mode the agent downloads scripts/${platform}/${script} from your data repo, runs it, and writes the output here.` });
      }, 4000);
      return job;
    });
  }
  async deleteDevice(id) {
    this.devices = this.devices.filter((d) => d.id !== id);
    delete this.jobs[id];
    await this.updateConfig((c) => { delete c.devices[id]; delete c.policy.devices[id]; });
  }

  async listScripts(platform) { return Object.keys(this.scripts[platform] || {}).sort(); }
  async getScript(platform, name) { return (this.scripts[platform] || {})[name] || ''; }
  async saveScript(platform, name, text) { this.scripts[platform][name] = text; }
  async deleteScript(platform, name) { delete this.scripts[platform][name]; }

  async listKB() { return Object.keys(this.kb).sort(); }
  async getKB(name) { return this.kb[name] ?? null; }
  async saveKB(name, text) { this.kb[name] = text; }
  async deleteKB(name) { delete this.kb[name]; }

  async repoStatus() { return { empty: false, missing: [], outdated: [], labelsMissing: [], templateVersion: 2, current: 2, upToDate: true }; }
  async setupRepo(onStep = () => {}) {
    for (const s of ['Checking the repo', 'Everything is already up to date (demo)', 'Done']) { onStep(s); await sleep(400); }
    return this.repoStatus();
  }
  async monitorStatus() { return { state: 'ok', status: 'completed', conclusion: 'success', at: iso(12 * MIN), url: '#' }; }
  async runMonitor() { await sleep(300); }
  async health() {
    return [
      { name: 'Repository', ok: true, detail: 'demo/opsbeacon-data (private)' },
      { name: 'Settings file', ok: true, detail: 'config.json found' },
      { name: 'Tickets (Issues)', ok: true, detail: 'Can read tickets' },
      { name: 'Alert monitor', ok: true, detail: `Last run ${new Date(Date.now() - 12 * MIN).toLocaleString()} — success` },
      { name: 'Template', ok: true, detail: 'Up to date (v2)' },
    ];
  }
}
