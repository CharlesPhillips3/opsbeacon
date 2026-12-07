// OpsBeacon — shared data model.
// Tickets are GitHub Issues. Structured fields live in labels plus one hidden
// HTML comment in the issue body, so tickets stay readable on github.com too.
import { normalizeCalendar, calendarMinutes, addCalendarMinutes, overlapMinutes } from './calendar.js';

export const PRIORITIES = ['P1', 'P2', 'P3', 'P4'];
export const STATUSES = ['new', 'in-progress', 'waiting', 'resolved', 'closed'];
export const TYPES = ['incident', 'request', 'problem', 'change', 'alert'];
export const PRIORITY_NAMES = { P1: 'Critical', P2: 'High', P3: 'Medium', P4: 'Low' };
export const STATUS_NAMES = { new: 'New', 'in-progress': 'In progress', waiting: 'Waiting', resolved: 'Resolved', closed: 'Closed' };

// Minutes. Overridable in the data repo's config.json.
export const DEFAULT_SLA = {
  P1: { response: 15, resolve: 240 },
  P2: { response: 60, resolve: 480 },
  P3: { response: 240, resolve: 1440 },
  P4: { response: 480, resolve: 4320 },
};

export const DEFAULT_THRESHOLDS = {
  cpu_percent: 90, cpu_samples: 3, memory_percent: 95,
  disk_warn_percent: 85, disk_crit_percent: 92,
  temp_warn_c: 75, temp_crit_c: 82, reboot_days: 7,
  av_signature_days: 3, probe_failures: 2,
};

export const THRESHOLD_LABELS = {
  cpu_percent: ['CPU alert at', '%'], cpu_samples: ['…for check-ins in a row', ''],
  memory_percent: ['Memory alert at', '%'], disk_warn_percent: ['Disk warning at', '%'],
  disk_crit_percent: ['Disk critical at', '%'], temp_warn_c: ['Temperature warning at', '°C'],
  temp_crit_c: ['Temperature critical at', '°C'], reboot_days: ['Pending reboot alert after', 'days'],
  av_signature_days: ['Defender definitions older than', 'days'], probe_failures: ['Network check fails in a row', ''],
};

const META_RE = /<!--\s*opsbeacon\s+(\{[\s\S]*?\})\s*-->/;
const TIME_RE = /<!--\s*ob-time\s+(\{[\s\S]*?\})\s*-->/;
const EVENT_RE = /<!--\s*ob-event\s+(\{[\s\S]*?\})\s*-->/;
const MIN = 60 * 1000;

function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- config

/** Fill in defaults so every view can rely on the v2 config shape. Accepts v1 configs. */
export function normalizeConfig(raw = {}) {
  const src = isObj(raw) ? raw : {};
  const c = JSON.parse(JSON.stringify(src));
  c.version = 2;
  c.name = c.name || 'OpsBeacon';
  c.timezone = c.timezone || 'America/Detroit';
  c.offline_minutes = Number(c.offline_minutes) > 0 ? Number(c.offline_minutes) : 15;
  c.technicians = (c.technicians || []).map((t) => (typeof t === 'string' ? { login: t, name: '' } : { login: t && t.login, name: (t && t.name) || '' })).filter((t) => t.login);
  c.companies = (c.companies || []).filter((co) => co && co.slug).map((co) => ({
    name: co.slug, contact: '', phone: '', email: '', address: '', plan: '', rate: null, notes: '',
    ...co, contacts: Array.isArray(co.contacts) ? co.contacts : [],
  }));
  const sla = {};
  for (const p of PRIORITIES) sla[p] = { ...DEFAULT_SLA[p], ...((c.sla || {})[p] || {}) };
  c.sla = sla;
  c.business_hours = { enabled: false, timezone: c.timezone, days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '08:00', end: '17:00', holidays: [], ...(c.business_hours || {}) };
  c.pause_statuses = Array.isArray(c.pause_statuses) ? c.pause_statuses : ['waiting'];
  c.auto_close_resolved_days = c.auto_close_resolved_days ?? 3;
  const alerts = isObj(c.alerts) ? c.alerts : {};
  c.alerts = {
    assign_to: null, mention: [], mention_on: ['critical'], auto_close: true, reopen_window_hours: 24,
    ...alerts,
    priority: { critical: 'P2', warning: 'P3', ...(c.alert_priority || {}), ...(alerts.priority || {}) },
  };
  delete c.alert_priority;
  const pol = isObj(c.policy) ? c.policy : {};
  c.policy = {
    thresholds: {}, clients: {}, devices: {}, ...pol,
    watch_services: { windows: ['Spooler', 'WinDefend'], linux: ['ssh'], ...(pol.watch_services || {}) },
  };
  c.devices = isObj(c.devices) ? c.devices : {};
  c.quick_replies = Array.isArray(c.quick_replies) ? c.quick_replies : [];
  c.ticket_templates = Array.isArray(c.ticket_templates) ? c.ticket_templates : [];
  return c;
}

export const techLogins = (cfg) => (cfg.technicians || []).map((t) => t.login);
export const techName = (cfg, login) => ((cfg.technicians || []).find((t) => t.login === login) || {}).name || login;

// ---------------------------------------------------------------- tickets

export function parseMeta(body = '') {
  const m = (body || '').match(META_RE);
  return (m && safeJSON(m[1])) || {};
}
export function stripMeta(body = '') { return (body || '').replace(META_RE, '').trim(); }
export function buildBody(description, meta) {
  return `<!-- opsbeacon ${JSON.stringify(meta)} -->\n${description || ''}`.trim();
}
export function labelValue(labels, prefix) {
  const l = labels.find((n) => n.startsWith(prefix + ':'));
  return l ? l.slice(prefix.length + 1) : null;
}
export function slug(s) {
  return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function ticketFromIssue(issue) {
  const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  const meta = parseMeta(issue.body);
  const closed = issue.state === 'closed';
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body || '',
    description: stripMeta(issue.body),
    meta,
    labels,
    priority: labelValue(labels, 'priority') || 'P3',
    status: closed ? 'closed' : (labelValue(labels, 'status') || 'new'),
    type: labelValue(labels, 'type') || 'incident',
    client: labelValue(labels, 'client') || meta.client || null,
    device: meta.device || null,
    contact: meta.contact || null,
    alertKey: meta.alert_key || null,
    breached: labels.includes('sla:breached'),
    assignees: (issue.assignees || []).map((a) => a.login),
    author: issue.user ? issue.user.login : 'unknown',
    created: issue.created_at,
    updated: issue.updated_at,
    closedAt: issue.closed_at,
    commentCount: issue.comments || 0,
    url: issue.html_url,
  };
}

/** Rebuild the full label set for a ticket after an edit. */
export function labelsFor(t) {
  const keep = (t.labels || []).filter((l) => !/^(priority|status|type|client):/.test(l));
  const out = new Set([...keep, 'ob:ticket', `priority:${t.priority}`, `type:${t.type}`]);
  if (t.status && t.status !== 'closed') out.add(`status:${t.status}`);
  if (t.client) out.add(`client:${t.client}`);
  return [...out];
}

export function issueNumberFromComment(c) {
  if (c.issue_number) return c.issue_number;
  const m = (c.issue_url || '').match(/\/issues\/(\d+)$/);
  return m ? Number(m[1]) : null;
}

export function parseTimeEntry(comment) {
  const m = (comment.body || '').match(TIME_RE);
  const d = m && safeJSON(m[1]);
  if (!d || !(d.minutes > 0)) return null;
  return {
    id: comment.id,
    minutes: Number(d.minutes),
    billable: d.billable !== false,
    tech: d.tech || (comment.user && comment.user.login) || 'unknown',
    note: (comment.body || '').replace(TIME_RE, '').trim(),
    at: comment.created_at,
    issue: issueNumberFromComment(comment),
  };
}

export function timeEntryBody(minutes, billable, tech, note) {
  return `<!-- ob-time ${JSON.stringify({ minutes, billable, tech })} -->\n⏱ **${minutes} min**${billable ? '' : ' (non-billable)'}${note ? ' — ' + note : ''}`;
}

export function parseEvent(comment) {
  const m = (comment.body || '').match(EVENT_RE);
  return m ? safeJSON(m[1]) : null;
}
export function cleanCommentBody(body = '') { return body.replace(TIME_RE, '').replace(EVENT_RE, '').trim(); }

export function isBot(user) {
  return !!user && (user.type === 'Bot' || /\[bot\]$/.test(user.login || ''));
}

/** First comment by a person (bots don't count) = first response. */
export function firstResponseAt(comments) {
  const human = comments.filter((c) => !isBot(c.user)).map((c) => c.created_at).sort();
  return human[0] || null;
}

const ts = (iso) => (iso ? Date.parse(iso) : null);

/** [{at, status}] from creation, status-change events and closing. */
export function statusTimeline(ticket, comments) {
  const out = [{ at: ts(ticket.created), status: 'new' }];
  const events = comments
    .map((c) => ({ at: ts(c.created_at), ev: parseEvent(c) }))
    .filter((x) => x.ev && x.ev.changes && typeof x.ev.changes.status === 'string')
    .sort((a, b) => a.at - b.at);
  for (const x of events) out.push({ at: x.at, status: x.ev.changes.status });
  const closedAt = ts(ticket.closedAt);
  if (ticket.status === 'closed' && closedAt && out[out.length - 1].status !== 'closed') out.push({ at: Math.max(closedAt, out[out.length - 1].at), status: 'closed' });
  return out;
}

export function slaCalendarFor(config, priority) {
  const cal = normalizeCalendar(config && config.business_hours);
  if (!cal) return null;
  const mode = ((config.sla || {})[priority] || {}).calendar || (priority === 'P1' ? '24x7' : 'business');
  return mode === 'business' ? cal : null;
}

/**
 * SLA clocks for a ticket.
 *  response: first human comment vs target (no pauses).
 *  resolve:  time to resolved/closed vs target, excluding time spent in pause statuses
 *            (default: waiting) and in resolved/closed before a reopen.
 * Both use business hours when configured. Mirrors monitor.py sla_state().
 */
export function slaState(ticket, config = {}, comments = [], now = Date.now()) {
  const sla = { ...DEFAULT_SLA, ...((config && config.sla) || {}) };
  const target = { ...DEFAULT_SLA[ticket.priority] || DEFAULT_SLA.P3, ...(sla[ticket.priority] || {}) };
  const cal = slaCalendarFor(config || {}, ticket.priority);
  const created = ts(ticket.created);
  const timeline = statusTimeline(ticket, comments);
  const pauseSet = new Set([...((config && config.pause_statuses) || ['waiting']), 'resolved', 'closed']);
  const done = ['resolved', 'closed'].includes(ticket.status);

  const paused = [];
  for (let i = 0; i < timeline.length; i++) {
    if (!pauseSet.has(timeline[i].status)) continue;
    const end = i + 1 < timeline.length ? timeline[i + 1].at : Infinity;
    paused.push([timeline[i].at, end]);
  }
  let resolvedAt = null;
  if (done) {
    for (let i = timeline.length - 1; i >= 0; i--) {
      if (['resolved', 'closed'].includes(timeline[i].status)) resolvedAt = timeline[i].at;
      else break;
    }
    if (resolvedAt == null) resolvedAt = ts(ticket.closedAt) || ts(ticket.updated) || now;
  }

  const fr = firstResponseAt(comments);
  const respAt = fr ? ts(fr) : (done ? resolvedAt : null);
  const response = { target: target.response, calendar: cal ? 'business' : '24x7' };
  if (respAt != null) {
    response.elapsed = calendarMinutes(created, respAt, cal);
    Object.assign(response, { met: true, breached: response.elapsed > target.response, remaining: target.response - response.elapsed, due: null });
  } else {
    response.elapsed = calendarMinutes(created, now, cal);
    response.remaining = target.response - response.elapsed;
    Object.assign(response, { met: false, breached: response.remaining < 0, due: addCalendarMinutes(created, target.response, cal) });
  }

  const resolve = { target: target.resolve, calendar: response.calendar };
  const end = resolvedAt != null ? resolvedAt : now;
  // Pauses only count before the clock stops; the final resolved/closed stretch is excluded by `end`.
  const pauses = paused.map(([s, e]) => [s, Math.min(e, end)]).filter(([s, e]) => e > s);
  resolve.elapsed = Math.max(0, calendarMinutes(created, end, cal) - overlapMinutes(created, end, pauses, cal));
  resolve.remaining = target.resolve - resolve.elapsed;
  if (resolvedAt != null) {
    Object.assign(resolve, { met: true, breached: resolve.elapsed > target.resolve, paused: false, due: null });
  } else {
    const isPaused = pauseSet.has(ticket.status);
    Object.assign(resolve, {
      met: false, breached: resolve.remaining < 0, paused: isPaused,
      due: !isPaused && resolve.remaining >= 0 ? addCalendarMinutes(now, resolve.remaining, cal) : null,
    });
  }
  return { response, resolve };
}

export const slaBreached = (s) => !!s && (s.response.breached || s.resolve.breached);
export const slaOpenBreach = (s) => !!s && ((!s.response.met && s.response.breached) || (!s.resolve.met && s.resolve.breached));
export function slaAtRisk(s) {
  if (!s || slaOpenBreach(s)) return false;
  const risky = (c) => !c.met && !c.paused && c.remaining >= 0 && c.remaining < Math.max(15, c.target * 0.25);
  return risky(s.response) || risky(s.resolve);
}
/** Minutes until the next SLA deadline (for "most urgent" sorting). */
export function slaUrgency(s) {
  if (!s) return Infinity;
  const vals = [];
  if (!s.response.met) vals.push(s.response.remaining);
  if (!s.resolve.met && !s.resolve.paused) vals.push(s.resolve.remaining);
  return vals.length ? Math.min(...vals) : Infinity;
}

// ---------------------------------------------------------------- formatting

export function fmtDuration(min) {
  if (min == null || !isFinite(min)) return '—';
  const neg = min < 0;
  let m = Math.abs(Math.round(min));
  const d = Math.floor(m / 1440); m -= d * 1440;
  const h = Math.floor(m / 60); m -= h * 60;
  const s = d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  return neg ? `-${s}` : s;
}

export function timeAgo(iso, now = Date.now()) {
  if (!iso) return 'never';
  const sec = Math.round((now - new Date(iso).getTime()) / 1000);
  if (sec < 0) return 'in ' + fmtDuration(-sec / 60);
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  if (sec < 86400 * 45) return `${Math.floor(sec / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map(Number);
  const pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// ---------------------------------------------------------------- devices (RMM)

export const deviceMeta = (cfg, id) => ((cfg && cfg.devices) || {})[id] || {};
export const isRetired = (dev, meta = {}) => !!(meta.retired || (dev && dev.retired));
export function inMaintenance(meta = {}, now = Date.now()) {
  return !!meta.maintenance_until && Date.parse(meta.maintenance_until) > now;
}

/** 'retired' | 'offline' | 'critical' | 'warning' | 'online' */
export function deviceStatus(dev, cfg = {}, now = Date.now()) {
  const meta = deviceMeta(cfg, dev && dev.id);
  if (isRetired(dev, meta)) return 'retired';
  if (!dev || !dev.last_seen) return 'offline';
  const offline = Number(cfg.offline_minutes) || 15;
  if ((now - Date.parse(dev.last_seen)) / MIN > offline) return 'offline';
  if ((dev.alerts || []).some((a) => a.severity === 'critical')) return 'critical';
  if ((dev.alerts || []).length) return 'warning';
  return 'online';
}

/** Alerts the monitor would ticket. `suppressed` = device in maintenance mode. */
export function activeAlerts(dev, cfg = {}, now = Date.now()) {
  const meta = deviceMeta(cfg, dev.id);
  if (isRetired(dev, meta)) return [];
  const suppressed = inMaintenance(meta, now);
  const st = deviceStatus(dev, cfg, now);
  const name = dev.hostname || dev.id;
  if (st === 'offline') {
    const message = dev.last_seen ? `${name} has not checked in for ${fmtDuration((now - Date.parse(dev.last_seen)) / MIN)}` : `${name} has never checked in`;
    return [{ key: `${dev.id}:offline`, check: 'offline', severity: 'critical', message, suppressed }];
  }
  return (dev.alerts || []).map((a) => ({ ...a, key: `${dev.id}:${a.check}`, suppressed }));
}

/** Thresholds/services/probes the agent should use: defaults < global < client < device. */
export function effectivePolicy(cfg, dev) {
  const pol = (cfg && cfg.policy) || {};
  const client = (pol.clients || {})[dev.client] || {};
  const own = (pol.devices || {})[dev.id] || {};
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(pol.thresholds || {}), ...(client.thresholds || {}), ...(own.thresholds || {}) };
  const platform = dev.platform === 'windows' ? 'windows' : 'linux';
  const svc = [...((pol.watch_services || {})[platform] || []), ...((client.watch_services || {})[platform] || []), ...(own.watch_services || [])];
  return { thresholds, watch_services: [...new Set(svc)], probes: own.probes || [] };
}

/** Days until a disk reaches 100% from its daily trend (least squares), or null. */
export function diskForecast(trend = [], mount) {
  const pts = trend.map((t) => [Date.parse(t.d) / 86400000, t.v && t.v[mount]]).filter(([x, y]) => isFinite(x) && typeof y === 'number');
  if (pts.length < 5) return null;
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p[0], 0) / n;
  const my = pts.reduce((a, p) => a + p[1], 0) / n;
  let num = 0; let den = 0;
  for (const [x, y] of pts) { num += (x - mx) * (y - my); den += (x - mx) ** 2; }
  if (!den) return null;
  const slope = num / den; // percent per day
  if (slope < 0.05) return null;
  const last = pts[n - 1];
  const days = (100 - last[1]) / slope;
  return days >= 0 && days < 3650 ? { days: Math.round(days), perDay: slope } : null;
}

// ---------------------------------------------------------------- data repo setup

export const REPO_LABELS = [
  ['ob:ticket', '0f172a', 'OpsBeacon ticket'],
  ['priority:P1', 'ef4444', 'Critical'], ['priority:P2', 'f97316', 'High'],
  ['priority:P3', '3b82f6', 'Medium'], ['priority:P4', '64748b', 'Low'],
  ['status:new', 'a78bfa', 'New'], ['status:in-progress', '2dd4bf', 'In progress'],
  ['status:waiting', 'f59e0b', 'Waiting on client/vendor (SLA paused)'], ['status:resolved', '22c55e', 'Resolved'],
  ['type:incident', '334155', 'Something is broken'], ['type:request', '334155', 'Something is needed'],
  ['type:problem', '334155', 'Root cause of repeat incidents'], ['type:change', '334155', 'Planned change'],
  ['type:alert', '7c3aed', 'Raised by the RMM monitor'], ['alert:cleared', '16a34a', 'Alert condition has cleared'],
  ['sla:breached', 'b91c1c', 'SLA target missed'],
].map(([name, color, description]) => ({ name, color, description }));

/** Files the template treats as "system" (always upgraded); everything else is only added if missing. */
export const SYSTEM_FILES = ['.github/opsbeacon/monitor.py', '.github/workflows/monitor.yml', 'README.md',
  'devices/README.md', 'inventory/README.md', 'jobs/README.md'];

/** First "# comment" line of a script (after any shebang) = its description. */
export function scriptDescription(text = '') {
  for (const line of String(text).split('\n').slice(0, 6)) {
    if (line.startsWith('#!')) continue;
    const m = /^\s*#\s*(.+)$/.exec(line);
    if (m && !/^requires/i.test(m[1])) return m[1].trim();
  }
  return '';
}
