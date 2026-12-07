// Monthly client report — printable / save as PDF.
import { S, load, cfg, companies, company, companyName, devStatus, techLabel, pref, setPref } from '../store.js';
import { slaState, parseTimeEntry, issueNumberFromComment, PRIORITIES, PRIORITY_NAMES, TYPES, fmtDuration } from '../model.js';
import { $, e, icon, hbars, fmtMoney, fmtHours, fmtDate, dot, debounce } from '../ui.js';
import { go } from '../app.js';

const DAY = 86400000;

export async function render({ el, params }) {
  const now = new Date();
  const defMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const st = { client: params.get('client') || '', month: /^\d{4}-\d{2}$/.test(params.get('month') || '') ? params.get('month') : defMonth };
  const [y, m] = st.month.split('-').map(Number);
  const start = new Date(y, m - 1, 1).getTime();
  const end = new Date(y, m, 1).getTime();
  const days = Math.ceil((Date.now() - start) / DAY) + 31;
  const [comments] = await Promise.all([S.B.listAllComments({ days: Math.max(days, 120) }), load('tickets', 'devices')]);
  const c = cfg();
  const co = company(st.client);
  const byIssue = new Map();
  for (const cm of comments) { const n = issueNumberFromComment(cm); if (!byIssue.has(n)) byIssue.set(n, []); byIssue.get(n).push(cm); }
  const inScope = (t) => !st.client || t.client === st.client;
  const tickets = S.cache.tickets.filter(inScope).map((t) => ({ ...t, sla: slaState(t, c, byIssue.get(t.number) || []) }));
  const opened = tickets.filter((t) => Date.parse(t.created) >= start && Date.parse(t.created) < end);
  const resolvedAt = (t) => (['resolved', 'closed'].includes(t.status) ? Date.parse(t.closedAt || t.updated) : null);
  const resolved = tickets.filter((t) => { const r = resolvedAt(t); return r && r >= start && r < end; });
  const stillOpen = tickets.filter((t) => !['resolved', 'closed'].includes(t.status) && Date.parse(t.created) < end);
  const replied = opened.filter((t) => t.sla.response.met);
  const replyMet = replied.filter((t) => !t.sla.response.breached).length;
  const fixMet = resolved.filter((t) => !t.sla.resolve.breached).length;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  const avg = (arr) => (arr.length ? arr.reduce((a, x) => a + x, 0) / arr.length : null);
  const avgReply = avg(replied.map((t) => t.sla.response.elapsed));
  const avgFix = avg(resolved.map((t) => t.sla.resolve.elapsed));
  const entries = comments.map(parseTimeEntry).filter((x) => x && Date.parse(x.at) >= start && Date.parse(x.at) < end)
    .filter((x) => { const t = S.cache.tickets.find((k) => k.number === x.issue); return t && inScope(t); });
  const billMin = entries.filter((x) => x.billable).reduce((a, x) => a + x.minutes, 0);
  const nonMin = entries.filter((x) => !x.billable).reduce((a, x) => a + x.minutes, 0);
  const rateOf = (slug) => Number((company(slug) || {}).rate) || 0;
  const amount = entries.filter((x) => x.billable).reduce((a, x) => a + (x.minutes / 60) * rateOf((S.cache.tickets.find((k) => k.number === x.issue) || {}).client), 0);
  const minutesBy = new Map();
  for (const x of entries) minutesBy.set(x.issue, (minutesBy.get(x.issue) || 0) + x.minutes);
  const devs = S.cache.devices.filter((d) => (!st.client || d.client === st.client) && devStatus(d) !== 'retired');
  const healthy = devs.filter((d) => devStatus(d) === 'online').length;
  const monthName = new Date(start).toLocaleDateString([], { month: 'long', year: 'numeric' });
  const noteKey = `report-note-${st.client || 'all'}-${st.month}`;

  el.innerHTML = `
  <header class="page-head no-print"><div><h1>Reports</h1><p class="sub">A monthly service report you can print or save as PDF for your client.</p></div>
    <div class="actions"><button class="btn primary" id="print">${icon('print', 16)} Print / save PDF</button></div></header>
  <div class="filters no-print">
    <select id="f-client" aria-label="Client"><option value="">All clients</option>${companies().map((x) => `<option value="${e(x.slug)}" ${st.client === x.slug ? 'selected' : ''}>${e(x.name)}</option>`).join('')}</select>
    <input type="month" id="f-month" value="${e(st.month)}" max="${defMonth}" aria-label="Month">
  </div>
  <article class="report">
    <div class="report-head"><div><h1>${e(co ? co.name : 'All clients')}</h1><p class="muted">Monthly IT service report · ${e(monthName)}</p></div>
      <div class="right small muted"><b style="color:#0f172a">${e(c.name)}</b><br>Prepared ${fmtDate(new Date().toISOString())}</div></div>
    <section class="kpis">
      <div class="kpi"><span class="kpi-label">Tickets opened</span><span class="kpi-val">${opened.length}</span><span class="kpi-sub">${opened.filter((t) => t.type === 'alert').length} raised by monitoring</span></div>
      <div class="kpi"><span class="kpi-label">Tickets resolved</span><span class="kpi-val">${resolved.length}</span><span class="kpi-sub">${stillOpen.length} still open</span></div>
      <div class="kpi"><span class="kpi-label">Replied on time</span><span class="kpi-val">${pct(replyMet, replied.length)}</span><span class="kpi-sub">avg first reply ${avgReply == null ? '—' : fmtDuration(avgReply)}</span></div>
      <div class="kpi"><span class="kpi-label">Fixed on time</span><span class="kpi-val">${pct(fixMet, resolved.length)}</span><span class="kpi-sub">avg time to fix ${avgFix == null ? '—' : fmtDuration(avgFix)}</span></div>
      <div class="kpi"><span class="kpi-label">Hours worked</span><span class="kpi-val">${fmtHours(billMin + nonMin)}</span><span class="kpi-sub">${fmtHours(billMin)} billable${amount ? ' · ' + fmtMoney(amount) : ''}</span></div>
      <div class="kpi"><span class="kpi-label">Devices monitored</span><span class="kpi-val">${devs.length}</span><span class="kpi-sub">${healthy} healthy right now</span></div>
    </section>
    <section class="grid-2">
      <div><h2>Tickets by type</h2>${hbars(TYPES.map((t) => ({ label: t[0].toUpperCase() + t.slice(1), value: opened.filter((x) => x.type === t).length })).filter((r) => r.value), { color: '#0d9488' })}</div>
      <div><h2>Tickets by priority</h2>${hbars(PRIORITIES.map((p) => ({ label: `${p} ${PRIORITY_NAMES[p]}`, value: opened.filter((x) => x.priority === p).length, color: `var(--p${p[1]})` })).filter((r) => r.value))}</div>
    </section>
    <h2>Work completed</h2>
    ${resolved.length ? `<div class="table-scroll"><table class="tbl compact"><thead><tr><th>#</th><th>Ticket</th>${st.client ? '' : '<th>Client</th>'}<th>Resolved</th><th class="num">Time</th><th>SLA</th></tr></thead>
      <tbody>${resolved.sort((a, b) => resolvedAt(a) - resolvedAt(b)).map((t) => `<tr><td class="mono">${t.number}</td><td>${e(t.title)}</td>${st.client ? '' : `<td class="small">${e(companyName(t.client))}</td>`}
        <td class="small nowrap">${fmtDate(new Date(resolvedAt(t)).toISOString(), { year: undefined })}</td><td class="num">${minutesBy.get(t.number) ? fmtDuration(minutesBy.get(t.number)) : '—'}</td>
        <td class="small">${t.sla.resolve.breached ? '<span class="bad-text">late</span>' : 'on time'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No tickets were resolved this month.</p>'}
    ${stillOpen.length ? `<h2>Still in progress</h2><ul class="plain">${stillOpen.map((t) => `<li><span class="mono muted">#${t.number}</span> ${e(t.title)} <span class="muted small">· ${e(t.status)}${t.assignees.length ? ' · ' + e(techLabel(t.assignees[0])) : ''}</span></li>`).join('')}</ul>` : ''}
    <h2>Device health</h2>
    ${devs.length ? `<div class="table-scroll"><table class="tbl compact"><thead><tr><th>Device</th><th>System</th><th>Status</th><th class="num">Updates</th></tr></thead><tbody>
      ${devs.map((d) => `<tr><td><b>${e(d.id)}</b></td><td class="small">${e(d.os || '')}</td><td class="small">${dot(devStatus(d))} ${e(devStatus(d))}</td><td class="num">${d.updates?.pending ?? '—'}${d.reboot_required ? ' (reboot)' : ''}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">No monitored devices.</p>'}
    <h2>Notes</h2>
    <textarea id="note" rows="4" placeholder="Add a summary, recommendations or upcoming work for this client (saved on this device and included when printing).">${e(pref(noteKey, ''))}</textarea>
  </article>`;

  const nav = (patch) => { const p = new URLSearchParams({ ...st, ...patch }); if (!p.get('client')) p.delete('client'); go(`#/reports?${p}`); };
  $('#f-client').addEventListener('change', (ev) => nav({ client: ev.target.value }));
  $('#f-month').addEventListener('change', (ev) => ev.target.value && nav({ month: ev.target.value }));
  $('#note').addEventListener('input', debounce((ev) => setPref(noteKey, ev.target.value), 300));
  $('#print').addEventListener('click', () => window.print());
}
