import test from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../docs/js/model.js';
import { normalizeCalendar, calendarMinutes, addCalendarMinutes } from '../docs/js/calendar.js';
import { sourceRepo } from '../docs/js/version.js';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const ev = (min, status, user = 'tech') => ({ created_at: ago(min), user: { login: user, type: 'User' }, body: `<!-- ob-event {"changes":{"status":"${status}"}} -->\nx` });

test('ticket round-trips through issue body + labels', () => {
  const body = m.buildBody('Printer jams', { client: 'acme', device: 'PC-1', contact: 'Dana' });
  const t = m.ticketFromIssue({ number: 7, title: 'x', body, state: 'open', labels: [{ name: 'priority:P1' }, { name: 'status:waiting' }, { name: 'type:request' }, { name: 'client:acme' }], assignees: [{ login: 'akim' }] });
  assert.equal(t.description, 'Printer jams');
  assert.deepEqual([t.priority, t.status, t.type, t.client, t.device, t.contact], ['P1', 'waiting', 'request', 'acme', 'PC-1', 'Dana']);
  const labels = m.labelsFor({ ...t, status: 'in-progress', priority: 'P2' });
  assert.ok(labels.includes('status:in-progress') && labels.includes('priority:P2') && !labels.includes('status:waiting'));
  assert.ok(!m.labelsFor({ ...t, status: 'closed' }).some((l) => l.startsWith('status:')));
});

test('closed issues report closed status', () => {
  assert.equal(m.ticketFromIssue({ number: 1, title: '', body: '', state: 'closed', labels: [{ name: 'status:new' }] }).status, 'closed');
});

test('time entries parse, build and ignore junk', () => {
  const c = { body: m.timeEntryBody(45, false, 'jm', 'fixed it'), created_at: ago(1), issue_url: 'https://api.github.com/repos/o/r/issues/12' };
  const t = m.parseTimeEntry(c);
  assert.deepEqual([t.minutes, t.billable, t.tech, t.issue], [45, false, 'jm', 12]);
  assert.match(t.note, /fixed it/);
  assert.equal(m.parseTimeEntry({ body: '<!-- ob-time {bad json} -->' }), null);
  assert.equal(m.parseTimeEntry({ body: '<!-- ob-time {"minutes":0} -->' }), null);
});

test('normalizeConfig upgrades v1 configs and fills defaults', () => {
  const c = m.normalizeConfig({ technicians: ['a', { login: 'b', name: 'Bea' }], alert_priority: { critical: 'P1' }, companies: [{ slug: 'x', name: 'X' }, { name: 'no slug' }], sla: { P2: { response: 30 } } });
  assert.deepEqual(c.technicians, [{ login: 'a', name: '' }, { login: 'b', name: 'Bea' }]);
  assert.equal(c.alerts.priority.critical, 'P1');
  assert.equal(c.companies.length, 1);
  assert.deepEqual(c.companies[0].contacts, []);
  assert.deepEqual(c.sla.P2, { response: 30, resolve: 480 });
  assert.deepEqual(c.pause_statuses, ['waiting']);
  assert.equal(m.normalizeConfig(null).offline_minutes, 15);
});

test('SLA: first response, bot comments ignored', () => {
  const t = { priority: 'P1', status: 'new', created: ago(20), updated: ago(20) };
  let s = m.slaState(t, {}, [], NOW);
  assert.ok(s.response.breached && !s.response.met && !s.resolve.breached);
  s = m.slaState(t, {}, [{ created_at: ago(10), user: { login: 'a', type: 'User' }, body: 'hi' }], NOW);
  assert.ok(s.response.met && !s.response.breached);
  s = m.slaState(t, {}, [{ created_at: ago(10), user: { login: 'github-actions[bot]', type: 'Bot' }, body: 'x' }], NOW);
  assert.ok(!s.response.met);
});

test('SLA: waiting pauses the resolution clock', () => {
  // P1 resolve target 240m. Open 300m, of which 120m waiting -> 180m elapsed, not breached.
  const t = { priority: 'P1', status: 'in-progress', created: ago(300), updated: ago(10) };
  const comments = [ev(290, 'in-progress'), ev(200, 'waiting'), ev(80, 'in-progress')];
  let s = m.slaState(t, {}, comments, NOW);
  assert.equal(Math.round(s.resolve.elapsed), 180);
  assert.ok(!s.resolve.breached && !s.resolve.paused);
  // Same ticket still waiting: clock frozen and flagged paused.
  s = m.slaState({ ...t, status: 'waiting' }, {}, comments.slice(0, 2), NOW);
  assert.equal(Math.round(s.resolve.elapsed), 100);
  assert.ok(s.resolve.paused && s.resolve.due === null);
  // Pausing disabled -> 300m elapsed, breached.
  s = m.slaState(t, { pause_statuses: [] }, comments, NOW);
  assert.ok(s.resolve.breached);
});

test('SLA: resolved time stops the clock; reopen excludes the resolved stretch', () => {
  const t = { priority: 'P3', status: 'resolved', created: ago(600), updated: ago(100) };
  let s = m.slaState(t, {}, [ev(590, 'in-progress'), ev(100, 'resolved')], NOW);
  assert.ok(s.resolve.met && Math.round(s.resolve.elapsed) === 500);
  s = m.slaState({ ...t, status: 'in-progress' }, {}, [ev(590, 'in-progress'), ev(400, 'resolved'), ev(100, 'in-progress')], NOW);
  assert.equal(Math.round(s.resolve.elapsed), 300);
});

test('SLA: business hours, P1 stays 24x7 by default', () => {
  const cfg = { business_hours: { enabled: true, timezone: 'America/Detroit', days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '08:00', end: '17:00' } };
  // Fri 16:00 EST -> Mon 09:00 EST = 120 business minutes.
  const t = { priority: 'P3', status: 'new', created: '2026-12-04T21:00:00Z', updated: '2026-12-04T21:00:00Z' };
  const s = m.slaState(t, cfg, [], Date.parse('2026-12-07T14:00:00Z'));
  assert.equal(s.response.calendar, 'business');
  assert.equal(s.response.elapsed, 120);
  assert.equal(m.slaState({ ...t, priority: 'P1' }, cfg, [], Date.parse('2026-12-07T14:00:00Z')).response.calendar, '24x7');
  const cal = normalizeCalendar(cfg.business_hours);
  assert.equal(addCalendarMinutes(Date.parse('2026-12-04T21:00:00Z'), 90, cal), Date.parse('2026-12-07T13:30:00Z'));
  assert.equal(calendarMinutes(Date.parse('2026-12-05T15:00:00Z'), Date.parse('2026-12-06T15:00:00Z'), cal), 0); // weekend
});

test('SLA helpers: breach / at-risk / urgency', () => {
  const t = { priority: 'P2', status: 'in-progress', created: ago(420), updated: ago(5) };
  const s = m.slaState(t, {}, [{ created_at: ago(400), user: { login: 'a' }, body: 'x' }], NOW); // 60m left of 480
  assert.ok(m.slaAtRisk(s) && !m.slaOpenBreach(s));
  assert.equal(Math.round(m.slaUrgency(s)), 60);
});

test('device status, maintenance, retire', () => {
  const cfg = { offline_minutes: 15, devices: { B: { maintenance_until: new Date(NOW + 3600e3).toISOString() }, C: { retired: true } } };
  assert.equal(m.deviceStatus({ id: 'A', last_seen: ago(3), alerts: [] }, cfg, NOW), 'online');
  assert.equal(m.deviceStatus({ id: 'A', last_seen: ago(3), alerts: [{ severity: 'critical' }] }, cfg, NOW), 'critical');
  assert.equal(m.deviceStatus({ id: 'A', last_seen: ago(30), alerts: [] }, cfg, NOW), 'offline');
  assert.equal(m.deviceStatus({ id: 'C', last_seen: ago(1) }, cfg, NOW), 'retired');
  const al = m.activeAlerts({ id: 'B', hostname: 'B', last_seen: ago(97), alerts: [{ check: 'cpu' }] }, cfg, NOW);
  assert.equal(al.length, 1); assert.equal(al[0].key, 'B:offline'); assert.ok(al[0].suppressed); assert.match(al[0].message, /1h 37m/);
  assert.deepEqual(m.activeAlerts({ id: 'C', last_seen: ago(99) }, cfg, NOW), []);
});

test('effective policy merges defaults < global < client < device', () => {
  const cfg = m.normalizeConfig({ policy: { thresholds: { cpu_percent: 80 }, clients: { acme: { thresholds: { cpu_percent: 70, memory_percent: 90 } } }, devices: { PI: { thresholds: { cpu_percent: 60 }, watch_services: ['smbd'], probes: [{ name: 'gw', host: '10.0.0.1' }] } } } });
  const p = m.effectivePolicy(cfg, { id: 'PI', client: 'acme', platform: 'linux' });
  assert.equal(p.thresholds.cpu_percent, 60);
  assert.equal(p.thresholds.memory_percent, 90);
  assert.equal(p.thresholds.disk_crit_percent, 92);
  assert.deepEqual(p.watch_services, ['ssh', 'smbd']);
  assert.equal(p.probes[0].host, '10.0.0.1');
});

test('disk forecast from a daily trend', () => {
  const trend = Array.from({ length: 10 }, (_, i) => ({ d: `2026-11-${String(20 + i).padStart(2, '0')}`, v: { 'D:': 80 + i } }));
  const f = m.diskForecast(trend, 'D:');
  assert.equal(f.days, 11); // 89% now, +1%/day
  assert.equal(m.diskForecast(trend.slice(0, 3), 'D:'), null);
  assert.equal(m.diskForecast(trend.map((t) => ({ ...t, v: { 'D:': 50 } })), 'D:'), null);
});

test('versions, durations and source repo detection', () => {
  assert.equal(m.compareVersions('2.0.0', '1.9.9'), 1);
  assert.equal(m.compareVersions('1.0', '1.0.0'), 0);
  assert.equal(m.fmtDuration(5), '5m'); assert.equal(m.fmtDuration(125), '2h 5m'); assert.equal(m.fmtDuration(-1500), '-1d 1h');
  assert.equal(sourceRepo({ hostname: 'charlesphillips3.github.io', pathname: '/opsbeacon/' }), 'charlesphillips3/opsbeacon');
  assert.equal(sourceRepo({ hostname: 'localhost', pathname: '/' }), 'CharlesPhillips3/opsbeacon');
});
