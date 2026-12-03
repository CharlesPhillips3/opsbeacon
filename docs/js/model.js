// OpsBeacon — shared data model.
// Tickets are GitHub Issues. Structured fields live in labels plus one hidden
// HTML comment in the issue body, so tickets stay readable on github.com too.

export const PRIORITIES = ['P1', 'P2', 'P3', 'P4'];
export const STATUSES = ['new', 'in-progress', 'waiting', 'resolved', 'closed'];
export const TYPES = ['incident', 'request', 'problem', 'change', 'alert'];

export const PRIORITY_NAMES = { P1: 'Critical', P2: 'High', P3: 'Medium', P4: 'Low' };

// Minutes. Clocks run 24x7. Overridable in the data repo's config.json.
export const DEFAULT_SLA = {
  P1: { response: 15, resolve: 240 },
  P2: { response: 60, resolve: 480 },
  P3: { response: 240, resolve: 1440 },
  P4: { response: 480, resolve: 4320 },
};

const META_RE = /<!--\s*opsbeacon\s+(\{[\s\S]*?\})\s*-->/;
const TIME_RE = /<!--\s*ob-time\s+(\{[\s\S]*?\})\s*-->/;
const EVENT_RE = /<!--\s*ob-event\s+(\{[\s\S]*?\})\s*-->/;

function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }

export function parseMeta(body = '') {
  const m = (body || '').match(META_RE);
  return (m && safeJSON(m[1])) || {};
}

export function stripMeta(body = '') {
  return (body || '').replace(META_RE, '').trim();
}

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
    description: stripMeta(issue.body),
    meta,
    labels,
    priority: labelValue(labels, 'priority') || 'P3',
    status: closed ? 'closed' : (labelValue(labels, 'status') || 'new'),
    type: labelValue(labels, 'type') || 'incident',
    client: labelValue(labels, 'client') || meta.client || null,
    device: meta.device || null,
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

// Rebuild the full label set for a ticket after an edit.
export function labelsFor(t) {
  const keep = t.labels.filter((l) => !/^(priority|status|type|client):/.test(l));
  const out = new Set([...keep, 'ob:ticket', `priority:${t.priority}`, `type:${t.type}`]);
  if (t.status && t.status !== 'closed') out.add(`status:${t.status}`);
  if (t.client) out.add(`client:${t.client}`);
  return [...out];
}

export function parseTimeEntry(comment) {
  const m = (comment.body || '').match(TIME_RE);
  const d = m && safeJSON(m[1]);
  if (!d || !(d.minutes > 0)) return null;
  return {
    minutes: Number(d.minutes),
    billable: d.billable !== false,
    tech: d.tech || (comment.user && comment.user.login) || 'unknown',
    note: (comment.body || '').replace(TIME_RE, '').trim(),
    at: comment.created_at,
    issue: issueNumberFromComment(comment),
  };
}

export function parseEvent(comment) {
  const m = (comment.body || '').match(EVENT_RE);
  return m ? safeJSON(m[1]) : null;
}

export function cleanCommentBody(body = '') {
  return body.replace(TIME_RE, '').replace(EVENT_RE, '').trim();
}

export function issueNumberFromComment(c) {
  if (c.issue_number) return c.issue_number;
  const m = (c.issue_url || '').match(/\/issues\/(\d+)$/);
  return m ? Number(m[1]) : null;
}

export function isBot(user) {
  return !!user && (user.type === 'Bot' || /\[bot\]$/.test(user.login || ''));
}

// First human comment counts as first response.
export function firstResponseAt(comments) {
  const human = comments.filter((c) => !isBot(c.user)).map((c) => c.created_at).sort();
  return human[0] || null;
}

const MIN = 60 * 1000;

export function slaState(ticket, policy = DEFAULT_SLA, firstResponse = null, now = Date.now()) {
  const p = policy[ticket.priority] || DEFAULT_SLA[ticket.priority] || DEFAULT_SLA.P3;
  const created = new Date(ticket.created).getTime();
  const done = ['resolved', 'closed'].includes(ticket.status);
  const resolvedAt = ticket.closedAt ? new Date(ticket.closedAt).getTime() : (done ? new Date(ticket.updated).getTime() : null);

  const clock = (minutes, metAt) => {
    const due = created + minutes * MIN;
    if (metAt != null) return { due, met: true, breached: metAt > due, remainingMin: Math.round((due - metAt) / MIN) };
    return { due, met: false, breached: now > due, remainingMin: Math.round((due - now) / MIN) };
  };

  const respAt = firstResponse ? new Date(firstResponse).getTime() : (done ? resolvedAt : null);
  return {
    response: clock(p.response, respAt),
    resolve: clock(p.resolve, resolvedAt),
  };
}

export function fmtDuration(min) {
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
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

// ---- Devices (RMM) ----

export function deviceStatus(dev, offlineMinutes = 15, now = Date.now()) {
  if (!dev || !dev.last_seen) return 'offline';
  const age = (now - new Date(dev.last_seen).getTime()) / MIN;
  if (age > offlineMinutes) return 'offline';
  if ((dev.alerts || []).some((a) => a.severity === 'critical')) return 'critical';
  if ((dev.alerts || []).length) return 'warning';
  return 'online';
}

export function activeAlerts(dev, offlineMinutes = 15, now = Date.now()) {
  const out = [];
  if (deviceStatus(dev, offlineMinutes, now) === 'offline') {
    out.push({ key: `${dev.id}:offline`, severity: 'critical', message: dev.last_seen ? `${dev.hostname || dev.id} has not checked in for ${fmtDuration((now - new Date(dev.last_seen).getTime()) / MIN)}` : `${dev.hostname || dev.id} has never checked in` });
  } else {
    for (const a of dev.alerts || []) out.push({ ...a, key: `${dev.id}:${a.check}` });
  }
  return out;
}
