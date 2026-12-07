// Time & billing: hours and amounts by client and technician, with CSV export.
import { S, load, cfg, companies, company, companyName, techs, techLabel } from '../store.js';
import { parseTimeEntry } from '../model.js';
import { $, e, icon, hbars, fmtMoney, fmtHours, download, toCSV, emptyState, fmtDate } from '../ui.js';
import { go } from '../app.js';

const DAY = 86400000;
export function periodRange(period, from, to) {
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const start = new Date(d0); let end = new Date(d0.getTime() + DAY);
  const mondayOffset = (d0.getDay() + 6) % 7;
  switch (period) {
    case 'week': start.setDate(d0.getDate() - mondayOffset); break;
    case 'lastweek': start.setDate(d0.getDate() - mondayOffset - 7); end = new Date(start.getTime() + 7 * DAY); break;
    case 'lastmonth': start.setMonth(d0.getMonth() - 1, 1); end = new Date(d0.getFullYear(), d0.getMonth(), 1); break;
    case 'quarter': start.setMonth(Math.floor(d0.getMonth() / 3) * 3, 1); break;
    case 'year': start.setMonth(0, 1); break;
    case 'custom': {
      const f = from ? new Date(from + 'T00:00') : new Date(d0.getTime() - 30 * DAY);
      const t = to ? new Date(to + 'T00:00') : d0;
      return { start: f.getTime(), end: t.getTime() + DAY };
    }
    default: start.setDate(1); // month
  }
  return { start: start.getTime(), end: end.getTime() };
}

const PERIODS = [['week', 'This week'], ['lastweek', 'Last week'], ['month', 'This month'], ['lastmonth', 'Last month'], ['quarter', 'This quarter'], ['year', 'This year'], ['custom', 'Custom…']];

export async function render({ el, params }) {
  const st = { period: params.get('period') || 'month', from: params.get('from') || '', to: params.get('to') || '', client: params.get('client') || '', tech: params.get('tech') || '' };
  const { start, end } = periodRange(st.period, st.from, st.to);
  const days = Math.ceil((Date.now() - start) / DAY) + 2;
  const [comments] = await Promise.all([S.B.listAllComments({ days: Math.max(days, 120) }), load('tickets')]);
  const byNum = new Map(S.cache.tickets.map((t) => [t.number, t]));
  let entries = comments.map(parseTimeEntry).filter((x) => x && Date.parse(x.at) >= start && Date.parse(x.at) < end)
    .map((x) => ({ ...x, client: (byNum.get(x.issue) || {}).client || null, title: (byNum.get(x.issue) || {}).title || '' }));
  if (st.client) entries = entries.filter((x) => x.client === st.client);
  if (st.tech) entries = entries.filter((x) => x.tech === st.tech);
  const sum = (arr) => arr.reduce((a, x) => a + x.minutes, 0);
  const rate = (slug) => Number((company(slug) || {}).rate) || 0;
  const amount = (arr) => arr.filter((x) => x.billable).reduce((a, x) => a + (x.minutes / 60) * rate(x.client), 0);
  const clientsInPeriod = [...new Set(entries.map((x) => x.client))];
  const byClient = clientsInPeriod.map((slug) => {
    const xs = entries.filter((x) => x.client === slug);
    return { slug, name: companyName(slug), bill: sum(xs.filter((x) => x.billable)), non: sum(xs.filter((x) => !x.billable)), rate: rate(slug), amount: amount(xs), n: xs.length };
  }).sort((a, b) => b.bill - a.bill);
  const byTech = [...new Set(entries.map((x) => x.tech))].map((t) => ({ label: techLabel(t), value: +(sum(entries.filter((x) => x.tech === t)) / 60).toFixed(1) })).sort((a, b) => b.value - a.value);
  const total = amount(entries);

  el.innerHTML = `
  <header class="page-head"><div><h1>Time &amp; billing</h1><p class="sub">${fmtDate(new Date(start).toISOString())} – ${fmtDate(new Date(end - 1).toISOString())} · logged on ticket updates</p></div>
    <div class="actions"><button class="btn" id="csv-sum">${icon('download', 16)} Summary CSV</button><button class="btn" id="csv">${icon('download', 16)} Entries CSV</button></div></header>
  <div class="filters">
    <select id="f-period" aria-label="Period">${PERIODS.map(([v, l]) => `<option value="${v}" ${st.period === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <span class="row" id="custom" ${st.period === 'custom' ? '' : 'hidden'}><input type="date" id="f-from" value="${e(st.from)}" aria-label="From"> – <input type="date" id="f-to" value="${e(st.to)}" aria-label="To"></span>
    <select id="f-client" aria-label="Client"><option value="">All clients</option>${companies().map((c) => `<option value="${e(c.slug)}" ${st.client === c.slug ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select>
    <select id="f-tech" aria-label="Technician"><option value="">All technicians</option>${[...new Set([...techs(), ...entries.map((x) => x.tech)])].map((t) => `<option value="${e(t)}" ${st.tech === t ? 'selected' : ''}>${e(techLabel(t))}</option>`).join('')}</select>
  </div>
  <section class="kpis">
    <div class="kpi"><span class="kpi-label">Billable</span><span class="kpi-val">${fmtHours(sum(entries.filter((x) => x.billable)))}</span><span class="kpi-sub">${entries.filter((x) => x.billable).length} entries</span></div>
    <div class="kpi ${total ? 'ok' : ''}"><span class="kpi-label">Amount</span><span class="kpi-val">${total ? fmtMoney(total) : '—'}</span><span class="kpi-sub">${total ? 'at each client\'s hourly rate' : '<a href="#/clients">set hourly rates</a> to see totals'}</span></div>
    <div class="kpi"><span class="kpi-label">Non-billable</span><span class="kpi-val">${fmtHours(sum(entries.filter((x) => !x.billable)))}</span><span class="kpi-sub">internal / goodwill</span></div>
    <div class="kpi"><span class="kpi-label">Tickets worked</span><span class="kpi-val">${new Set(entries.map((x) => x.issue)).size}</span><span class="kpi-sub">${clientsInPeriod.length} client${clientsInPeriod.length === 1 ? '' : 's'}</span></div>
  </section>
  ${entries.length ? `<section class="grid-2">
    <div class="panel flush"><div class="table-scroll"><table class="tbl"><thead><tr><th>Client</th><th class="num">Billable</th><th class="num hide-sm">Non-bill.</th><th class="num hide-sm">Rate</th><th class="num">Amount</th></tr></thead>
      <tbody>${byClient.map((r) => `<tr class="row-link" data-href="#/time?period=${st.period}&client=${e(r.slug || '')}"><td>${e(r.name)}</td><td class="num">${(r.bill / 60).toFixed(2)}h</td><td class="num hide-sm">${(r.non / 60).toFixed(2)}h</td><td class="num hide-sm">${r.rate ? fmtMoney(r.rate) : '—'}</td><td class="num"><b>${r.amount ? fmtMoney(r.amount) : '—'}</b></td></tr>`).join('')}</tbody></table></div></div>
    <div class="panel"><h2>Hours by technician</h2>${hbars(byTech, { unit: 'h' })}</div></section>
  <div class="panel flush"><div class="table-scroll"><table class="tbl"><thead><tr><th>Date</th><th>Ticket</th><th class="hide-sm">Client</th><th>Tech</th><th class="num">Min</th><th class="hide-sm">Billable</th></tr></thead>
    <tbody>${[...entries].sort((a, b) => b.at.localeCompare(a.at)).map((x) => `<tr class="row-link" data-href="#/tickets/${x.issue}"><td class="small nowrap">${fmtDate(x.at, { year: undefined })}</td>
      <td><b>#${x.issue}</b> ${e(x.title)}${x.note ? `<div class="tiny muted">${e(x.note.replace(/^⏱ \*\*\d+ min\*\*( \(non-billable\))?( — )?/, '').slice(0, 90))}</div>` : ''}</td>
      <td class="hide-sm small">${e(companyName(x.client))}</td><td class="small">${e(techLabel(x.tech))}</td><td class="num">${x.minutes}</td><td class="hide-sm">${x.billable ? '✓' : '<span class="muted">no</span>'}</td></tr>`).join('')}</tbody></table></div></div>`
    : `<div class="panel">${emptyState({ ic: 'clock', title: 'No time logged in this period', text: 'Log minutes when you post a ticket update, or use the timer on a ticket.' })}</div>`}`;

  const nav = (patch) => {
    const p = new URLSearchParams({ ...st, ...patch });
    for (const [k, v] of [...p]) if (!v || (k === 'period' && v === 'month')) p.delete(k);
    go(`#/time${p.toString() ? '?' + p : ''}`);
  };
  $('#f-period').addEventListener('change', (ev) => { if (ev.target.value === 'custom') $('#custom').hidden = false; else nav({ period: ev.target.value, from: '', to: '' }); });
  $('#f-from').addEventListener('change', () => nav({ period: 'custom', from: $('#f-from').value, to: $('#f-to').value }));
  $('#f-to').addEventListener('change', () => nav({ period: 'custom', from: $('#f-from').value, to: $('#f-to').value }));
  $('#f-client').addEventListener('change', (ev) => nav({ client: ev.target.value }));
  $('#f-tech').addEventListener('change', (ev) => nav({ tech: ev.target.value }));
  el.querySelectorAll('.row-link').forEach((r) => r.addEventListener('click', () => { location.hash = r.dataset.href; }));
  const stamp = `${new Date(start).toISOString().slice(0, 10)}_${new Date(end - DAY).toISOString().slice(0, 10)}`;
  $('#csv').addEventListener('click', () => download(`opsbeacon-time-${stamp}.csv`, toCSV([
    ['date', 'ticket', 'title', 'client', 'technician', 'minutes', 'hours', 'billable', 'rate', 'amount', 'note'],
    ...entries.map((x) => [x.at, x.issue, x.title, companyName(x.client), x.tech, x.minutes, (x.minutes / 60).toFixed(2), x.billable ? 'yes' : 'no', rate(x.client) || '', x.billable && rate(x.client) ? ((x.minutes / 60) * rate(x.client)).toFixed(2) : '', x.note.replace(/^⏱ \*\*\d+ min\*\*( \(non-billable\))?( — )?/, '')]),
  ]), 'text/csv'));
  $('#csv-sum').addEventListener('click', () => download(`opsbeacon-billing-summary-${stamp}.csv`, toCSV([
    ['client', 'billable_hours', 'non_billable_hours', 'hourly_rate', 'amount'],
    ...byClient.map((r) => [r.name, (r.bill / 60).toFixed(2), (r.non / 60).toFixed(2), r.rate || '', r.amount ? r.amount.toFixed(2) : '']),
  ]), 'text/csv'));
}

export { cfg };
