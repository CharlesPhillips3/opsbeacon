// Home: what needs attention right now.
import { S, load, cfg, me, isOpen, companies, companyName, devStatus, devAlerts, devMeta, live, techLabel, pref, setPref } from '../store.js';
import { slaOpenBreach, slaAtRisk, parseTimeEntry, parseEvent, cleanCommentBody, issueNumberFromComment, PRIORITIES, PRIORITY_NAMES, inMaintenance, isBot } from '../model.js';
import { $, e, icon, hbars, priorityPill, slaChip, dot, avatar, emptyState, fmtMoney, fmtHours, toast } from '../ui.js';

export async function render({ el }) {
  await load('tickets', 'comments', 'devices');
  const c = cfg();
  const now = Date.now();
  const tickets = S.cache.tickets;
  const open = tickets.filter(isOpen);
  const mine = open.filter((t) => t.assignees.includes(me()));
  const breached = open.filter((t) => slaOpenBreach(t.sla));
  const risk = open.filter((t) => slaAtRisk(t.sla));
  const attention = [...breached, ...risk].sort((a, b) => a.urgency - b.urgency).slice(0, 8);
  const devs = S.cache.devices.filter((d) => devStatus(d) !== 'retired');
  const statuses = devs.map(devStatus);
  const offline = statuses.filter((s) => s === 'offline').length;
  const maint = devs.filter((d) => inMaintenance(devMeta(d.id), now)).length;
  const alerts = devs.flatMap((d) => devAlerts(d).map((a) => ({ ...a, device: d }))).filter((a) => !a.suppressed)
    .sort((a, b) => (a.severity === 'critical' ? 0 : 1) - (b.severity === 'critical' ? 0 : 1));
  const weekAgo = now - 7 * 86400000;
  const rate = (slug) => Number((companies().find((x) => x.slug === slug) || {}).rate) || 0;
  const byNum = new Map(tickets.map((t) => [t.number, t]));
  const week = S.cache.comments.map(parseTimeEntry).filter((x) => x && x.billable && Date.parse(x.at) > weekAgo);
  const weekMin = week.reduce((a, x) => a + x.minutes, 0);
  const weekAmt = week.reduce((a, x) => a + (x.minutes / 60) * rate((byNum.get(x.issue) || {}).client), 0);
  const recent = [...S.cache.comments].filter((cm) => !parseEvent(cm) && !isBot(cm.user)).slice(-8).reverse();
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = (techLabel(me()) || me()).split(' ')[0];

  const row = (t) => `<a href="#/tickets/${t.number}">${priorityPill(t.priority)}<span class="t"><b>#${t.number} ${e(t.title)}</b>
    <span>${e(companyName(t.client))}${t.assignees.length ? ' · ' + e(t.assignees.map(techLabel).join(', ')) : ' · <span class="warn-text">unassigned</span>'}</span></span>
    <span class="li-sla">${t.sla.response.met ? '' : slaChip(t.sla.response, 'Reply')} ${slaChip(t.sla.resolve, 'Fix')}</span></a>`;

  el.innerHTML = `
  <header class="page-head hello"><div><h1>${hello}, ${e(first)}</h1>
    <p class="sub">${e(c.name)} · ${new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</p></div>
    <div class="actions"><a class="btn" href="#/tickets?view=mine">${icon('user', 16)} My tickets</a></div></header>
  <div id="checklist"></div>
  <section class="kpis">
    <a class="kpi" href="#/tickets"><span class="kpi-label">${icon('ticket', 15)} Open tickets</span><span class="kpi-val">${open.length}</span>
      <span class="kpi-sub">${open.filter((t) => t.status === 'new').length} new · ${open.filter((t) => !t.assignees.length).length} unassigned</span></a>
    <a class="kpi" href="#/tickets?view=mine"><span class="kpi-label">${icon('user', 15)} Assigned to me</span><span class="kpi-val">${mine.length}</span>
      <span class="kpi-sub">${mine.filter((t) => slaOpenBreach(t.sla) || slaAtRisk(t.sla)).length} need attention</span></a>
    <a class="kpi ${breached.length ? 'bad' : risk.length ? 'warn' : 'ok'}" href="#/tickets?view=risk"><span class="kpi-label">${icon('clock', 15)} SLA</span>
      <span class="kpi-val">${breached.length}<small> breached</small></span><span class="kpi-sub">${risk.length} at risk</span></a>
    <a class="kpi ${offline ? 'warn' : 'ok'}" href="#/devices"><span class="kpi-label">${icon('device', 15)} Devices online</span>
      <span class="kpi-val">${devs.length - offline}<small>/${devs.length}</small></span><span class="kpi-sub">${offline} offline${maint ? ` · ${maint} in maintenance` : ''}</span></a>
    <a class="kpi ${alerts.some((a) => a.severity === 'critical') ? 'bad' : alerts.length ? 'warn' : 'ok'}" href="#/devices?status=alerting"><span class="kpi-label">${icon('alert', 15)} Device alerts</span>
      <span class="kpi-val">${alerts.length}</span><span class="kpi-sub">${alerts.filter((a) => a.severity === 'critical').length} critical</span></a>
    <a class="kpi" href="#/time?period=week"><span class="kpi-label">${icon('clock', 15)} Billable, 7 days</span><span class="kpi-val">${fmtHours(weekMin)}</span>
      <span class="kpi-sub">${weekAmt ? fmtMoney(weekAmt) : `${week.length} time entries`}</span></a>
  </section>
  <section class="grid-2">
    <div class="panel"><div class="panel-head"><h2>Needs attention</h2><a class="small" href="#/tickets?view=risk">See all</a></div>
      ${attention.length ? `<div class="attn">${attention.map(row).join('')}</div>` : emptyState({ ic: 'check', title: 'Nothing at risk', text: 'Every open ticket is inside its SLA.' })}</div>
    <div class="panel"><div class="panel-head"><h2>Device alerts</h2><a class="small" href="#/devices?status=alerting">See all</a></div>
      ${alerts.length ? `<div class="attn">${alerts.slice(0, 8).map((a) => `<a href="#/devices/${encodeURIComponent(a.device.id)}">${dot(a.severity === 'critical' ? 'critical' : 'warning')}
        <span class="t"><b>${e(a.device.id)}</b><span>${e(a.message)}</span></span><span class="small muted hide-sm">${e(companyName(a.device.client))}</span></a>`).join('')}</div>`
        : emptyState({ ic: 'shield', title: 'All devices healthy', text: devs.length ? `${devs.length} devices checked in recently.` : 'No devices yet — <a href="#/devices?add=1">add your first one</a>.' })}</div>
  </section>
  <section class="grid-2">
    <div class="panel"><div class="panel-head"><h2>My queue</h2><a class="small" href="#/tickets?view=mine">Open list</a></div>
      ${mine.length ? `<div class="attn">${[...mine].sort((a, b) => a.urgency - b.urgency).slice(0, 6).map(row).join('')}</div>`
        : emptyState({ ic: 'inbox', title: 'Nothing assigned to you', text: `${open.filter((t) => !t.assignees.length).length} open tickets are unassigned.`, action: '<a class="btn small" href="#/tickets?view=unassigned">Pick one up</a>' })}</div>
    <div class="panel"><div class="panel-head"><h2>Recent activity</h2><span id="monitor-line" class="small muted"></span></div>
      ${recent.length ? `<ul class="activity">${recent.map((cm) => {
        const n = issueNumberFromComment(cm);
        const t = byNum.get(n);
        return `<li>${avatar(cm.user?.login)}<div style="min-width:0"><div class="small"><a href="#/tickets/${n}">#${n}${t ? ' ' + e(t.title) : ''}</a>
          <span class="muted">· ${e(techLabel(cm.user?.login))} · <span data-ts="${e(cm.created_at)}"></span></span></div>
          <div class="clip">${e(cleanCommentBody(cm.body).replace(/[*#>`_]/g, '').slice(0, 180))}</div></div></li>`;
      }).join('')}</ul>` : '<p class="empty">No updates yet.</p>'}</div>
  </section>
  <section class="grid-2">
    <div class="panel"><h2>Open tickets by priority</h2>${hbars(PRIORITIES.map((p) => ({ label: `${p} ${PRIORITY_NAMES[p]}`, value: open.filter((t) => t.priority === p).length, color: `var(--p${p[1]})`, href: `#/tickets?priority=${p}` })))}</div>
    <div class="panel"><h2>Open tickets by client</h2>${hbars(companies().map((co) => ({ label: co.name, value: open.filter((t) => t.client === co.slug).length, href: `#/tickets?client=${co.slug}` })).sort((a, b) => b.value - a.value))}</div>
  </section>`;

  monitorLine();
  checklist(devs.length);
}

async function monitorLine() {
  const elm = $('#monitor-line');
  if (!elm || !live()) return;
  const m = await S.B.monitorStatus();
  if (!document.body.contains(elm)) return;
  if (m.state === 'ok') {
    const ok = m.conclusion !== 'failure';
    elm.innerHTML = `${ok ? icon('check', 14) : icon('alert', 14)} Monitor ran <span data-ts="${e(m.at)}"></span>${m.status !== 'completed' ? ' (running)' : ''} · <a href="#" id="run-mon">Run now</a>`;
    elm.querySelector('[data-ts]').textContent = new Date(m.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    elm.querySelector('#run-mon').addEventListener('click', async (ev) => {
      ev.preventDefault();
      try { await S.B.runMonitor(); toast('Monitor started — results in about a minute'); } catch (err) { toast(err.friendly || err.message, 'err'); }
    });
  } else if (m.state === 'no-permission') elm.innerHTML = '<a href="#/settings?section=repo">Monitor status needs Actions permission</a>';
}

async function checklist(deviceCount) {
  const box = $('#checklist');
  if (!box || !live() || pref('hideChecklist')) return;
  const c = cfg();
  const items = [
    ['Connect to your private data repo', true, '#/settings?section=connection'],
    ['Set up the repo (monitor, scripts, labels)', S.B.isSetUp, '#/setup'],
    ['Add your clients', c.companies.some((co) => co.slug !== 'internal'), '#/clients?add=1'],
    ['Install the agent on your first device', deviceCount > 0, '#/devices?add=1'],
    ['Get alert notifications on your phone', (c.alerts.mention || []).length > 0 || !!c.alerts.assign_to, '#/settings?section=alerts'],
  ];
  const draw = (monitorOk) => {
    const all = [...items, ['Alert monitor has run', monitorOk, '#/settings?section=repo']];
    const done = all.filter((x) => x[1]).length;
    if (done === all.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="panel"><div class="panel-head"><h2>Getting started · ${done} of ${all.length} done</h2>
      <button class="btn ghost small" id="hide-check">Hide</button></div>
      <ul class="checklist">${all.map(([label, ok, href]) => `<li><span class="check ${ok ? 'done' : ''}">${icon('check', 14)}</span>
        <span class="grow ${ok ? 'done-text' : ''}">${e(label)}</span>${ok ? '' : `<a class="btn small" href="${href}">Do it</a>`}</li>`).join('')}</ul></div>`;
    box.querySelector('#hide-check').addEventListener('click', () => { setPref('hideChecklist', true); box.innerHTML = ''; });
  };
  draw(false);
  const m = await S.B.monitorStatus();
  if (document.body.contains(box)) draw(m.state === 'ok');
}
