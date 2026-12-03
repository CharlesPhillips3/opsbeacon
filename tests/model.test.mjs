import test from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../docs/js/model.js';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();

test('ticket round-trips through issue body + labels', () => {
  const body = m.buildBody('Printer jams', { client: 'acme', device: 'PC-1' });
  const t = m.ticketFromIssue({ number: 7, title: 'x', body, state: 'open', labels: [{ name: 'priority:P1' }, { name: 'status:waiting' }, { name: 'type:request' }, { name: 'client:acme' }], assignees: [{ login: 'akim' }] });
  assert.equal(t.description, 'Printer jams');
  assert.deepEqual([t.priority, t.status, t.type, t.client, t.device], ['P1', 'waiting', 'request', 'acme', 'PC-1']);
  const labels = m.labelsFor({ ...t, status: 'in-progress', priority: 'P2' });
  assert.ok(labels.includes('status:in-progress') && labels.includes('priority:P2') && !labels.includes('status:waiting'));
  assert.ok(!m.labelsFor({ ...t, status: 'closed' }).some((l) => l.startsWith('status:')));
});

test('closed issues report closed status', () => {
  assert.equal(m.ticketFromIssue({ number: 1, title: '', body: '', state: 'closed', labels: [{ name: 'status:new' }] }).status, 'closed');
});

test('time entries parse and ignore junk', () => {
  const c = { body: '<!-- ob-time {"minutes":45,"billable":false,"tech":"jm"} -->\nwork', created_at: ago(1), issue_url: 'https://api.github.com/repos/o/r/issues/12' };
  const t = m.parseTimeEntry(c);
  assert.deepEqual([t.minutes, t.billable, t.tech, t.issue], [45, false, 'jm', 12]);
  assert.equal(m.parseTimeEntry({ body: '<!-- ob-time {bad json} -->' }), null);
  assert.equal(m.parseTimeEntry({ body: '<!-- ob-time {"minutes":0} -->' }), null);
});

test('SLA clocks', () => {
  const t = { priority: 'P1', status: 'new', created: ago(20), updated: ago(20) };
  let s = m.slaState(t, m.DEFAULT_SLA, null, NOW);
  assert.ok(s.response.breached && !s.response.met && !s.resolve.breached);
  s = m.slaState(t, m.DEFAULT_SLA, ago(10), NOW);
  assert.ok(s.response.met && !s.response.breached);
  const first = m.firstResponseAt([{ created_at: ago(5), user: { login: 'github-actions[bot]', type: 'Bot' } }, { created_at: ago(3), user: { login: 'a', type: 'User' } }]);
  assert.equal(first, ago(3));
});

test('device status + offline alert', () => {
  assert.equal(m.deviceStatus({ last_seen: ago(3), alerts: [] }, 15, NOW), 'online');
  assert.equal(m.deviceStatus({ last_seen: ago(3), alerts: [{ severity: 'critical' }] }, 15, NOW), 'critical');
  assert.equal(m.deviceStatus({ last_seen: ago(30), alerts: [] }, 15, NOW), 'offline');
  const al = m.activeAlerts({ id: 'PI', hostname: 'PI', last_seen: ago(97), alerts: [{ check: 'cpu' }] }, 15, NOW);
  assert.equal(al.length, 1); assert.equal(al[0].key, 'PI:offline'); assert.match(al[0].message, /1h 37m/);
});

test('fmtDuration', () => {
  assert.equal(m.fmtDuration(5), '5m'); assert.equal(m.fmtDuration(125), '2h 5m'); assert.equal(m.fmtDuration(-1500), '-1d 1h');
});
