// OpsBeacon — shared state: the active backend, cached data and domain helpers used by every view.
import {
  slaState, parseTimeEntry, issueNumberFromComment, deviceStatus, activeAlerts, deviceMeta,
  techLogins, techName, slaOpenBreach, slaAtRisk, slaUrgency, compareVersions,
} from './model.js';
import { AGENT_VERSION } from './version.js';

export const S = { B: null, cache: {} };

export const cfg = () => S.B.getConfig();
export const me = () => S.B.whoami();
export const live = () => S.B && S.B.mode === 'live';
export const companies = () => cfg().companies || [];
export const company = (slug) => companies().find((c) => c.slug === slug) || null;
export const companyName = (slug) => (company(slug) || {}).name || slug || '—';
export const techs = () => techLogins(cfg());
export const techLabel = (login) => techName(cfg(), login) || login;
export const isOpen = (t) => !['resolved', 'closed'].includes(t.status);

export function invalidate(...what) {
  if (!what.length) { S.cache = {}; S.B.refresh(); return; }
  for (const w of what) { delete S.cache[w]; if (w === 'tickets' || w === 'comments') S.cache.enriched = false; }
  S.B.refresh();
}

const MAX_AGE = 30000; // live data older than this is refetched when you open a page

export async function load(...what) {
  const c = S.cache;
  c.at = c.at || {};
  if (live()) {
    for (const w of what) {
      if (c[w] && Date.now() - (c.at[w] || 0) > MAX_AGE) { delete c[w]; if (w !== 'devices') c.enriched = false; if (w !== 'devices') S.B.refresh(); }
    }
  }
  const jobs = [];
  for (const w of what) if (!c[w]) c.at[w] = Date.now();
  if (what.includes('tickets') && !c.tickets) jobs.push(S.B.listTickets().then((v) => { c.tickets = v; c.enriched = false; }));
  if (what.includes('comments') && !c.comments) jobs.push(S.B.listAllComments().then((v) => { c.comments = v; c.enriched = false; }));
  if (what.includes('devices') && !c.devices) jobs.push(S.B.listDevices().then((v) => { c.devices = v; }));
  await Promise.all(jobs);
  if (c.tickets && c.comments && !c.enriched) enrich();
}

export function enrich() {
  const c = S.cache;
  const byIssue = new Map();
  for (const cm of c.comments) {
    const n = issueNumberFromComment(cm);
    if (!byIssue.has(n)) byIssue.set(n, []);
    byIssue.get(n).push(cm);
  }
  const config = cfg();
  const now = Date.now();
  for (const t of c.tickets) {
    const cs = byIssue.get(t.number) || [];
    t.comments = cs;
    t.sla = slaState(t, config, cs, now);
    t.minutes = cs.map(parseTimeEntry).filter(Boolean).reduce((a, x) => a + x.minutes, 0);
    t.urgency = slaUrgency(t.sla);
  }
  c.enriched = true;
}

// ---------------------------------------------------------------- ticket views
export const VIEWS = {
  open: { label: 'Open', fn: (t) => isOpen(t) },
  mine: { label: 'Mine', fn: (t) => isOpen(t) && t.assignees.includes(me()) },
  unassigned: { label: 'Unassigned', fn: (t) => isOpen(t) && !t.assignees.length },
  risk: { label: 'At risk', fn: (t) => isOpen(t) && (slaOpenBreach(t.sla) || slaAtRisk(t.sla)) },
  waiting: { label: 'Waiting', fn: (t) => t.status === 'waiting' },
  alerts: { label: 'Alerts', fn: (t) => isOpen(t) && t.type === 'alert' },
  resolved: { label: 'Resolved', fn: (t) => t.status === 'resolved' },
  closed: { label: 'Closed', fn: (t) => t.status === 'closed' },
  all: { label: 'All', fn: () => true },
};

export const SORTS = {
  urgent: { label: 'Most urgent', fn: (a, b) => a.urgency - b.urgency || a.priority.localeCompare(b.priority) || b.number - a.number },
  priority: { label: 'Priority', fn: (a, b) => a.priority.localeCompare(b.priority) || a.urgency - b.urgency },
  newest: { label: 'Newest', fn: (a, b) => b.number - a.number },
  updated: { label: 'Recently updated', fn: (a, b) => (b.updated || '').localeCompare(a.updated || '') },
  oldest: { label: 'Oldest', fn: (a, b) => a.number - b.number },
};

// ---------------------------------------------------------------- devices
export const devMeta = (id) => deviceMeta(cfg(), id);
export const devStatus = (d) => deviceStatus(d, cfg());
export const devAlerts = (d) => activeAlerts(d, cfg());
export const agentOutdated = (d) => compareVersions(d.agent_version, AGENT_VERSION) < 0;
export const maxDisk = (d) => Math.max(0, ...(d.disks || []).map((x) => x.percent || 0));
export const STATUS_ORDER = ['critical', 'offline', 'warning', 'online', 'retired'];

// ---------------------------------------------------------------- work timer (one at a time, per browser)
export function getTimer() {
  try { return JSON.parse(localStorage.getItem('ob.timer') || 'null'); } catch { return null; }
}
export function setTimer(t) {
  try { if (t) localStorage.setItem('ob.timer', JSON.stringify(t)); else localStorage.removeItem('ob.timer'); } catch { /* private mode */ }
  window.dispatchEvent(new Event('ob-timer'));
}
export const timerMinutes = (t) => (t ? Math.max(1, Math.ceil((Date.now() - t.start) / 60000)) : 0);

// ---------------------------------------------------------------- small prefs
export function pref(key, fallback = null) {
  try { const v = localStorage.getItem('ob.pref.' + key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}
export function setPref(key, value) {
  try { localStorage.setItem('ob.pref.' + key, JSON.stringify(value)); } catch { /* ignore */ }
}
