// OpsBeacon — PSA + RMM console. Hash-routed single page app, no build step.
import {
  PRIORITIES, STATUSES, TYPES, PRIORITY_NAMES, slaState, firstResponseAt, parseTimeEntry, parseEvent,
  cleanCommentBody, issueNumberFromComment, deviceStatus, activeAlerts, timeAgo, fmtDuration, isBot,
} from './model.js';
import { GitHubBackend } from './github.js';
import { DemoBackend } from './demo.js';
import {
  e, md, sparkline, meter, hbars, priorityPill, statusPill, typePill, dot, slaChip, avatar, toast, fmtBytesGB, fmtUptime,
} from './ui.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = () => $('#view');

let B = null; // backend
let cache = {};

// ---------- boot ----------
function storedConn() {
  const repo = localStorage.getItem('ob.repo') || sessionStorage.getItem('ob.repo');
  const token = localStorage.getItem('ob.token') || sessionStorage.getItem('ob.token');
  return repo && token ? { repo, token } : null;
}

async function boot() {
  const conn = storedConn();
  try {
    B = conn ? await new GitHubBackend(conn).init() : await new DemoBackend().init();
  } catch (err) {
    toast(`Could not connect: ${err.message}. Showing demo.`, 'err');
    B = await new DemoBackend().init();
  }
  $('#mode').innerHTML = B.mode === 'demo'
    ? '<span class="badge demo">DEMO DATA</span>'
    : `<span class="badge live">LIVE</span> <span class="repo">${e(B.repo)}</span>`;
  $('#me').innerHTML = `${avatar(B.whoami())}<span>${e(B.whoami())}</span>`;
  $('#demo-banner').hidden = B.mode !== 'demo';
  window.addEventListener('hashchange', route);
  $('#refresh').addEventListener('click', () => { B.refresh(); cache = {}; route(); toast('Refreshed'); });
  $('#search').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') location.hash = `#/tickets?q=${encodeURIComponent(ev.target.value)}`;
  });
  route();
  if (B.mode === 'live') setInterval(() => { if (/^#\/(dashboard|devices)?$/.test(location.hash.split('?')[0]) || location.hash === '') { cache.devices = null; route(true); } }, 60000);
}

// ---------- data ----------
async function load(...what) {
  const jobs = [];
  if (what.includes('tickets') && !cache.tickets) jobs.push(B.listTickets().then((v) => { cache.tickets = v; }));
  if (what.includes('comments') && !cache.comments) jobs.push(B.listAllComments().then((v) => { cache.comments = v; }));
  if (what.includes('devices') && !cache.devices) jobs.push(B.listDevices().then((v) => { cache.devices = v; }));
  await Promise.all(jobs);
  if (what.includes('tickets') && what.includes('comments')) enrich();
}

function enrich() {
  const byIssue = {};
  for (const c of cache.comments) (byIssue[issueNumberFromComment(c)] ||= []).push(c);
  const cfg = B.getConfig();
  for (const t of cache.tickets) {
    const cs = byIssue[t.number] || [];
    t.sla = slaState(t, cfg.sla, firstResponseAt(cs));
    t.minutes = cs.map(parseTimeEntry).filter(Boolean).reduce((a, x) => a + x.minutes, 0);
  }
}

const companies = () => B.getConfig().companies || [];
const companyName = (slug) => (companies().find((c) => c.slug === slug) || {}).name || slug || '—';
const techs = () => B.getConfig().technicians || [];
const offlineMin = () => B.getConfig().offline_minutes || 15;
const isOpen = (t) => !['resolved', 'closed'].includes(t.status);

function invalidate() { B.refresh(); cache = {}; }

// ---------- router ----------
async function route(silent = false) {
  const [path, qs] = (location.hash.slice(1).split('#')[0] || '/dashboard').split('?');
  const params = new URLSearchParams(qs || '');
  const parts = path.split('/').filter(Boolean);
  const name = parts[0] || 'dashboard';
  $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
  if (!silent) view().innerHTML = '<div class="loading"><span class="spinner"></span> Loading…</div>';
  try {
    const views = { dashboard, tickets, ticket, new: newTicket, devices, device, clients, time: timeReport, kb, settings };
    const fn = name === 'tickets' && parts[1] ? ticket : name === 'devices' && parts[1] ? device : views[name] || dashboard;
    await fn(parts[1] ? decodeURIComponent(parts[1]) : null, params);
  } catch (err) {
    console.error(err);
    view().innerHTML = `<div class="panel error"><h2>Something went wrong</h2><p>${e(err.message)}</p><p><a href="#/settings">Check connection settings</a></p></div>`;
  }
}

// ---------- dashboard ----------
async function dashboard() {
  await load('tickets', 'comments', 'devices');
  const open = cache.tickets.filter(isOpen);
  const breached = open.filter((t) => t.sla.response.breached && !t.sla.response.met || t.sla.resolve.breached);
  const atRisk = open.filter((t) => !breached.includes(t) && t.sla.resolve.remainingMin < 120);
  const devs = cache.devices;
  const statuses = devs.map((d) => deviceStatus(d, offlineMin()));
  const online = statuses.filter((s) => s !== 'offline').length;
  const alerts = devs.flatMap((d) => activeAlerts(d, offlineMin()).map((a) => ({ ...a, device: d })));
  const weekAgo = Date.now() - 7 * 86400000;
  const weekMin = cache.comments.map(parseTimeEntry).filter((x) => x && x.billable && new Date(x.at).getTime() > weekAgo).reduce((a, x) => a + x.minutes, 0);

  const attention = [...breached, ...atRisk].slice(0, 8);
  const byPri = PRIORITIES.map((p) => ({ label: `${p} ${PRIORITY_NAMES[p]}`, value: open.filter((t) => t.priority === p).length, color: `var(--p${p[1]})` }));
  const byClient = companies().map((c) => ({ label: c.name, value: open.filter((t) => t.client === c.slug).length }));
  const recent = [...cache.comments].filter((c) => !parseEvent(c)).slice(-7).reverse();

  view().innerHTML = `
  <header class="page-head"><div><h1>Service Desk Overview</h1><p class="sub">${e(B.getConfig().name || 'OpsBeacon')} · ${new Date().toLocaleString()}</p></div>
    <a class="btn primary" href="#/new">+ New ticket</a></header>
  <section class="kpis">
    <a class="kpi" href="#/tickets"><span class="kpi-label">Open tickets</span><span class="kpi-val">${open.length}</span><span class="kpi-sub">${open.filter((t) => t.status === 'new').length} unassigned / new</span></a>
    <a class="kpi ${breached.length ? 'bad' : ''}" href="#/tickets?sla=breached"><span class="kpi-label">SLA breached</span><span class="kpi-val">${breached.length}</span><span class="kpi-sub">${atRisk.length} at risk (&lt;2h)</span></a>
    <a class="kpi" href="#/devices"><span class="kpi-label">Devices online</span><span class="kpi-val">${online}<small>/${devs.length}</small></span><span class="kpi-sub">${devs.length - online} offline</span></a>
    <a class="kpi ${alerts.some((a) => a.severity === 'critical') ? 'bad' : alerts.length ? 'warn' : ''}" href="#/devices?status=alerting"><span class="kpi-label">Active alerts</span><span class="kpi-val">${alerts.length}</span><span class="kpi-sub">${alerts.filter((a) => a.severity === 'critical').length} critical</span></a>
    <a class="kpi" href="#/time"><span class="kpi-label">Billable (7 days)</span><span class="kpi-val">${(weekMin / 60).toFixed(1)}<small>h</small></span><span class="kpi-sub">across ${companies().length} clients</span></a>
  </section>
  <section class="grid-2">
    <div class="panel"><h2>Needs attention</h2>
      ${attention.length ? `<table class="tbl compact"><tbody>${attention.map((t) => `
        <tr class="row-link" data-href="#/tickets/${t.number}"><td>${priorityPill(t.priority)}</td>
        <td><strong>#${t.number}</strong> ${e(t.title)}<div class="muted small">${e(companyName(t.client))}</div></td>
        <td class="right">${t.sla.response.met ? '' : slaChip(t.sla.response, 'Resp')} ${slaChip(t.sla.resolve, 'Fix')}</td></tr>`).join('')}</tbody></table>`
        : '<p class="empty">Nothing at risk. Nice.</p>'}
    </div>
    <div class="panel"><h2>Device alerts</h2>
      ${alerts.length ? `<table class="tbl compact"><tbody>${alerts.map((a) => `
        <tr class="row-link" data-href="#/devices/${encodeURIComponent(a.device.id)}"><td>${dot(a.severity === 'critical' ? 'critical' : 'warning')}</td>
        <td><strong>${e(a.device.id)}</strong><div class="muted small">${e(a.message)}</div></td>
        <td class="right muted small">${e(companyName(a.device.client))}</td></tr>`).join('')}</tbody></table>`
        : '<p class="empty">All devices healthy.</p>'}
    </div>
    <div class="panel"><h2>Open tickets by priority</h2>${hbars(byPri)}</div>
    <div class="panel"><h2>Open tickets by client</h2>${hbars(byClient)}</div>
  </section>
  <section class="panel"><h2>Recent activity</h2>
    <ul class="activity">${recent.map((c) => `<li>${avatar(c.user?.login)}<div><a href="#/tickets/${issueNumberFromComment(c)}">#${issueNumberFromComment(c)}</a>
      <span class="muted">· ${e(c.user?.login)} · ${timeAgo(c.created_at)}</span><div class="clip">${e(cleanCommentBody(c.body).replace(/[*#>`]/g, '').slice(0, 160))}</div></div></li>`).join('')}</ul>
  </section>`;
  bindRowLinks();
}

function bindRowLinks() {
  $$('.row-link').forEach((r) => r.addEventListener('click', (ev) => { if (!ev.target.closest('a,button,select,input')) location.hash = r.dataset.href; }));
}

// ---------- tickets ----------
async function tickets(_, params) {
  await load('tickets', 'comments');
  const f = {
    q: params.get('q') || '', state: params.get('state') || 'open', priority: params.get('priority') || '',
    client: params.get('client') || '', assignee: params.get('assignee') || '', type: params.get('type') || '', sla: params.get('sla') || '',
  };
  let list = cache.tickets;
  if (f.state === 'open') list = list.filter(isOpen);
  else if (f.state !== 'all') list = list.filter((t) => t.status === f.state);
  if (f.priority) list = list.filter((t) => t.priority === f.priority);
  if (f.client) list = list.filter((t) => t.client === f.client);
  if (f.type) list = list.filter((t) => t.type === f.type);
  if (f.assignee) list = list.filter((t) => (f.assignee === 'none' ? !t.assignees.length : t.assignees.includes(f.assignee)));
  if (f.sla === 'breached') list = list.filter((t) => isOpen(t) && ((t.sla.response.breached && !t.sla.response.met) || t.sla.resolve.breached));
  if (f.q) { const q = f.q.toLowerCase(); list = list.filter((t) => `#${t.number} ${t.title} ${t.description} ${t.device || ''}`.toLowerCase().includes(q)); }

  const sel = (name, opts, cur, all) => `<select data-f="${name}"><option value="">${all}</option>${opts.map(([v, l]) => `<option value="${e(v)}" ${cur === v ? 'selected' : ''}>${e(l)}</option>`).join('')}</select>`;
  view().innerHTML = `
  <header class="page-head"><div><h1>Tickets</h1><p class="sub">${list.length} shown · stored as GitHub Issues</p></div><a class="btn primary" href="#/new">+ New ticket</a></header>
  <div class="filters">
    <input type="search" data-f="q" placeholder="Search tickets…" value="${e(f.q)}">
    <select data-f="state">${[['open', 'Open'], ['all', 'All'], ...STATUSES.map((s) => [s, s])].map(([v, l]) => `<option value="${v}" ${f.state === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${sel('priority', PRIORITIES.map((p) => [p, `${p} ${PRIORITY_NAMES[p]}`]), f.priority, 'Any priority')}
    ${sel('client', companies().map((c) => [c.slug, c.name]), f.client, 'All clients')}
    ${sel('type', TYPES.map((t) => [t, t]), f.type, 'Any type')}
    ${sel('assignee', [['none', 'Unassigned'], ...techs().map((t) => [t, t])], f.assignee, 'Anyone')}
    ${sel('sla', [['breached', 'SLA breached']], f.sla, 'Any SLA')}
  </div>
  <div class="panel flush"><table class="tbl">
    <thead><tr><th>#</th><th>Subject</th><th>Client</th><th>Pri</th><th>Status</th><th>Owner</th><th>SLA</th><th>Updated</th></tr></thead>
    <tbody>${list.map((t) => `<tr class="row-link" data-href="#/tickets/${t.number}">
      <td class="mono">${t.number}</td>
      <td><strong>${e(t.title)}</strong><div class="muted small">${typePill(t.type)} ${t.device ? `🖥 ${e(t.device)}` : ''}</div></td>
      <td>${e(companyName(t.client))}</td><td>${priorityPill(t.priority)}</td><td>${statusPill(t.status)}</td>
      <td>${t.assignees.length ? t.assignees.map(avatar).join('') : avatar(null)}</td>
      <td>${isOpen(t) ? `${t.sla.response.met ? '' : slaChip(t.sla.response, 'Resp')} ${slaChip(t.sla.resolve, 'Fix')}` : slaChip(t.sla.resolve, 'Fix')}</td>
      <td class="muted small">${timeAgo(t.updated)}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No tickets match.</td></tr>'}</tbody></table></div>`;

  $$('.filters [data-f]').forEach((el) => el.addEventListener(el.tagName === 'INPUT' ? 'change' : 'input', () => {
    const p = new URLSearchParams();
    $$('.filters [data-f]').forEach((x) => { if (x.value && !(x.dataset.f === 'state' && x.value === 'open')) p.set(x.dataset.f, x.value); });
    location.hash = `#/tickets${p.toString() ? '?' + p : ''}`;
  }));
  bindRowLinks();
}

async function ticket(num) {
  const { ticket: t, comments } = await B.getTicket(num);
  const cfg = B.getConfig();
  t.sla = slaState(t, cfg.sla, firstResponseAt(comments));
  const entries = comments.map(parseTimeEntry).filter(Boolean);
  const total = entries.reduce((a, x) => a + x.minutes, 0);
  const opt = (arr, cur, label = (x) => x) => arr.map((x) => `<option value="${e(x)}" ${x === cur ? 'selected' : ''}>${e(label(x))}</option>`).join('');

  view().innerHTML = `
  <header class="page-head"><div><p class="crumbs"><a href="#/tickets">Tickets</a> / #${t.number}</p>
    <h1>${e(t.title)}</h1><p class="sub">${priorityPill(t.priority)} ${statusPill(t.status)} ${typePill(t.type)} · opened by ${e(t.author)} ${timeAgo(t.created)}</p></div>
    ${t.url && t.url !== '#' ? `<a class="btn" href="${e(t.url)}" target="_blank" rel="noopener">Open on GitHub ↗</a>` : ''}</header>
  <div class="split">
    <div>
      <div class="panel"><h2>Description</h2><div class="md">${md(t.description) || '<p class="muted">No description.</p>'}</div></div>
      <div class="panel"><h2>Timeline</h2><ol class="timeline">
        ${comments.map((c) => {
          const ev = parseEvent(c); const te = parseTimeEntry(c);
          if (ev) return `<li class="tl-event">${avatar(c.user?.login)}<div class="small muted">${e(c.user?.login)} updated · ${timeAgo(c.created_at)}<div class="md">${md(cleanCommentBody(c.body))}</div></div></li>`;
          return `<li class="${te ? 'tl-time' : isBot(c.user) ? 'tl-bot' : ''}">${avatar(c.user?.login)}<div class="tl-body"><div class="small muted"><strong>${e(c.user?.login)}</strong> · ${new Date(c.created_at).toLocaleString()}</div>
            <div class="md">${md(cleanCommentBody(c.body))}</div></div></li>`;
        }).join('') || '<li class="empty">No updates yet.</li>'}
      </ol>
      <form id="reply" class="reply">
        <textarea name="body" rows="4" placeholder="Add an update, note or resolution…"></textarea>
        <div class="reply-row">
          <label>⏱ Time <input name="minutes" type="number" min="0" step="5" placeholder="min" style="width:80px"></label>
          <label><input name="billable" type="checkbox" checked> Billable</label>
          <span class="grow"></span>
          <button class="btn primary" type="submit">Post update</button>
        </div>
      </form></div>
    </div>
    <aside>
      <div class="panel"><h2>Properties</h2>
        <form id="props" class="props">
          <label>Status<select name="status">${opt(STATUSES, t.status)}</select></label>
          <label>Priority<select name="priority">${opt(PRIORITIES, t.priority, (p) => `${p} — ${PRIORITY_NAMES[p]}`)}</select></label>
          <label>Type<select name="type">${opt(TYPES, t.type)}</select></label>
          <label>Client<select name="client"><option value="">—</option>${opt(companies().map((c) => c.slug), t.client, companyName)}</select></label>
          <label>Owner<select name="assignee"><option value="">Unassigned</option>${opt(techs(), t.assignees[0])}</select></label>
          <button class="btn primary" type="submit">Save changes</button>
        </form>
      </div>
      <div class="panel"><h2>SLA</h2>
        <div class="sla-box"><div><span class="muted small">First response</span>${slaChip(t.sla.response, 'Resp')}<div class="small muted">due ${new Date(t.sla.response.due).toLocaleString()}</div></div>
        <div><span class="muted small">Resolution</span>${slaChip(t.sla.resolve, 'Fix')}<div class="small muted">due ${new Date(t.sla.resolve.due).toLocaleString()}</div></div></div>
      </div>
      <div class="panel"><h2>Time logged</h2><p class="big">${fmtDuration(total)}</p>
        <ul class="plain small">${entries.map((x) => `<li>${e(x.tech)} · ${x.minutes}m ${x.billable ? '' : '<span class="muted">(non-bill)</span>'}</li>`).join('')}</ul></div>
      ${t.device ? `<div class="panel"><h2>Device</h2><a href="#/devices/${encodeURIComponent(t.device)}">🖥 ${e(t.device)}</a></div>` : ''}
      ${t.meta.contact ? `<div class="panel"><h2>Contact</h2><p>${e(t.meta.contact)}</p></div>` : ''}
    </aside>
  </div>`;

  $('#props').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const changes = {};
    for (const k of ['status', 'priority', 'type']) if (fd.get(k) !== t[k]) changes[k] = fd.get(k);
    if ((fd.get('client') || null) !== t.client) changes.client = fd.get('client') || null;
    const a = fd.get('assignee') ? [fd.get('assignee')] : [];
    if (JSON.stringify(a) !== JSON.stringify(t.assignees)) changes.assignees = a;
    if (!Object.keys(changes).length) return toast('No changes');
    busy(ev.submitter, true);
    try { await B.updateTicket(t, changes); invalidate(); toast('Ticket updated'); route(); } catch (err) { toast(err.message, 'err'); busy(ev.submitter, false); }
  });
  $('#reply').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const text = (fd.get('body') || '').trim();
    const minutes = Number(fd.get('minutes') || 0);
    if (!text && !minutes) return toast('Write an update or log time', 'err');
    let body = text;
    if (minutes > 0) {
      const billable = !!fd.get('billable');
      body = `<!-- ob-time ${JSON.stringify({ minutes, billable, tech: B.whoami() })} -->\n⏱ **${minutes} min**${billable ? '' : ' (non-billable)'}${text ? ' — ' + text : ''}`;
    }
    busy(ev.submitter, true);
    try {
      await B.addComment(t.number, body);
      if (t.status === 'new') await B.updateTicket(t, { status: 'in-progress' });
      invalidate(); toast('Update posted'); route();
    } catch (err) { toast(err.message, 'err'); busy(ev.submitter, false); }
  });
}

function busy(btn, on) { if (btn) { btn.disabled = on; btn.classList.toggle('busy', on); } }

async function newTicket(_, params) {
  await load('devices');
  const pre = { client: params.get('client') || '', device: params.get('device') || '' };
  const dev = cache.devices.find((d) => d.id === pre.device);
  if (dev && !pre.client) pre.client = dev.client;
  view().innerHTML = `
  <header class="page-head"><div><p class="crumbs"><a href="#/tickets">Tickets</a> / New</p><h1>New ticket</h1></div></header>
  <form id="nt" class="panel form-grid">
    <label class="span2">Subject<input name="title" required maxlength="200" placeholder="Short summary of the issue or request"></label>
    <label>Client<select name="client" required><option value="">Select client…</option>${companies().map((c) => `<option value="${e(c.slug)}" ${c.slug === pre.client ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select></label>
    <label>Contact<input name="contact" placeholder="Who reported it"></label>
    <label>Type<select name="type">${TYPES.filter((t) => t !== 'alert').map((t) => `<option>${t}</option>`).join('')}</select></label>
    <label>Priority<select name="priority">${PRIORITIES.map((p) => `<option value="${p}" ${p === 'P3' ? 'selected' : ''}>${p} — ${PRIORITY_NAMES[p]}</option>`).join('')}</select></label>
    <label>Device<select name="device"><option value="">None</option>${cache.devices.map((d) => `<option ${d.id === pre.device ? 'selected' : ''}>${e(d.id)}</option>`).join('')}</select></label>
    <label>Owner<select name="assignee"><option value="">Unassigned</option>${techs().map((t) => `<option>${e(t)}</option>`).join('')}</select></label>
    <label class="span2">Description<textarea name="description" rows="8" placeholder="Steps to reproduce, impact, what's been tried… (Markdown supported)"></textarea></label>
    <div class="span2 right"><button class="btn primary" type="submit">Create ticket</button></div>
  </form>`;
  $('#nt').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    busy(ev.submitter, true);
    try { const t = await B.createTicket(f); invalidate(); toast(`Ticket #${t.number} created`); location.hash = `#/tickets/${t.number}`; } catch (err) { toast(err.message, 'err'); busy(ev.submitter, false); }
  });
}

// ---------- devices (RMM) ----------
function maxDisk(d) { return Math.max(0, ...(d.disks || []).map((x) => x.percent || 0)); }

async function devices(_, params) {
  await load('devices');
  const f = { client: params.get('client') || '', status: params.get('status') || '', platform: params.get('platform') || '', q: params.get('q') || '' };
  let list = cache.devices.map((d) => ({ ...d, _st: deviceStatus(d, offlineMin()) }));
  if (f.client) list = list.filter((d) => d.client === f.client);
  if (f.platform) list = list.filter((d) => d.platform === f.platform);
  if (f.status === 'alerting') list = list.filter((d) => d._st !== 'online');
  else if (f.status) list = list.filter((d) => d._st === f.status);
  if (f.q) list = list.filter((d) => `${d.id} ${d.hostname} ${d.os} ${(d.network?.ips || []).join(' ')}`.toLowerCase().includes(f.q.toLowerCase()));
  list.sort((a, b) => ['offline', 'critical', 'warning', 'online'].indexOf(a._st) - ['offline', 'critical', 'warning', 'online'].indexOf(b._st) || a.id.localeCompare(b.id));
  const counts = cache.devices.reduce((acc, d) => { const s = deviceStatus(d, offlineMin()); acc[s] = (acc[s] || 0) + 1; return acc; }, {});

  view().innerHTML = `
  <header class="page-head"><div><h1>Devices</h1><p class="sub">${cache.devices.length} managed · ${counts.online || 0} healthy · ${counts.warning || 0} warning · ${counts.critical || 0} critical · ${counts.offline || 0} offline</p></div>
    <a class="btn" href="#/settings#agents">+ Add device</a></header>
  <div class="filters">
    <input type="search" data-f="q" placeholder="Hostname, OS or IP…" value="${e(f.q)}">
    <select data-f="client"><option value="">All clients</option>${companies().map((c) => `<option value="${e(c.slug)}" ${f.client === c.slug ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select>
    <select data-f="status"><option value="">Any status</option>${['online', 'warning', 'critical', 'offline', 'alerting'].map((s) => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
    <select data-f="platform"><option value="">Any OS</option><option value="windows" ${f.platform === 'windows' ? 'selected' : ''}>Windows</option><option value="linux" ${f.platform === 'linux' ? 'selected' : ''}>Linux / Pi</option></select>
  </div>
  <div class="panel flush"><table class="tbl">
    <thead><tr><th></th><th>Device</th><th>Client</th><th>OS</th><th>CPU</th><th>Memory</th><th>Disk</th><th>Patches</th><th>Last seen</th></tr></thead>
    <tbody>${list.map((d) => `<tr class="row-link" data-href="#/devices/${encodeURIComponent(d.id)}">
      <td>${dot(d._st)}</td>
      <td><strong>${e(d.id)}</strong><div class="muted small mono">${d.hostname && d.hostname.toUpperCase() !== d.id.toUpperCase() ? e(d.hostname) + ' · ' : ''}${e((d.network?.ips || [])[0] || '')} ${d.logged_in_user ? '· ' + e(d.logged_in_user) : ''}</div></td>
      <td>${e(companyName(d.client))}</td>
      <td class="small">${d.platform === 'windows' ? '⊞' : '🐧'} ${e(d.os)}</td>
      <td class="m">${d._st === 'offline' ? '<span class="muted">—</span>' : meter(d.cpu?.percent)}</td>
      <td class="m">${d._st === 'offline' ? '<span class="muted">—</span>' : meter(d.memory?.percent, { warn: 85, crit: 95 })}</td>
      <td class="m">${meter(maxDisk(d), { warn: 85, crit: 92 })}</td>
      <td class="small">${d.updates?.pending ? `<span class="pill warnpill">${d.updates.pending} pending</span>` : '<span class="muted">up to date</span>'}${d.reboot_required ? ' <span class="pill warnpill">reboot</span>' : ''}</td>
      <td class="small ${d._st === 'offline' ? 'bad-text' : 'muted'}">${timeAgo(d.last_seen)}</td></tr>`).join('') || `<tr><td colspan="9" class="empty">No devices yet. <a href="#/settings#agents">Install an agent</a>.</td></tr>`}</tbody></table></div>`;
  $$('.filters [data-f]').forEach((el) => el.addEventListener(el.tagName === 'INPUT' ? 'change' : 'input', () => {
    const p = new URLSearchParams(); $$('.filters [data-f]').forEach((x) => { if (x.value) p.set(x.dataset.f, x.value); });
    location.hash = `#/devices${p.toString() ? '?' + p : ''}`;
  }));
  bindRowLinks();
}

async function device(id) {
  const [d, jobs] = await Promise.all([B.getDevice(id), B.listJobs(id)]);
  if (!d) throw new Error(`Device ${id} not found`);
  await load('tickets');
  const st = deviceStatus(d, offlineMin());
  const alerts = activeAlerts(d, offlineMin());
  const scripts = await B.listScripts(d.platform);
  const related = cache.tickets.filter((t) => t.device === d.id).slice(0, 10);
  const hist = d.history || [];
  const cpuH = hist.map((x) => x.cpu); const memH = hist.map((x) => x.mem);

  view().innerHTML = `
  <header class="page-head"><div><p class="crumbs"><a href="#/devices">Devices</a> / ${e(d.id)}</p>
    <h1>${dot(st)} ${e(d.id)}</h1><p class="sub">${e(companyName(d.client))} · ${e(d.os)} · ${e(d.model || '')} · host ${e(d.hostname || d.id)} · agent ${e(d.agent_version || '?')}</p></div>
    <a class="btn" href="#/new?device=${encodeURIComponent(d.id)}">+ Ticket for this device</a></header>
  ${alerts.length ? `<div class="alert-strip">${alerts.map((a) => `<div class="alert-item ${a.severity}">${dot(a.severity === 'critical' ? 'critical' : 'warning')} ${e(a.message)}</div>`).join('')}</div>` : ''}
  <section class="kpis">
    <div class="kpi"><span class="kpi-label">Status</span><span class="kpi-val cap">${st}</span><span class="kpi-sub">seen ${timeAgo(d.last_seen)}</span></div>
    <div class="kpi"><span class="kpi-label">Uptime</span><span class="kpi-val">${fmtUptime(d.uptime_sec)}</span><span class="kpi-sub">since ${d.boot_time ? new Date(d.boot_time).toLocaleDateString() : '—'}</span></div>
    <div class="kpi"><span class="kpi-label">Patches</span><span class="kpi-val">${d.updates?.pending ?? '—'}</span><span class="kpi-sub">${d.reboot_required ? 'reboot required' : 'no reboot pending'}</span></div>
    <div class="kpi"><span class="kpi-label">${d.platform === 'windows' ? 'Defender' : 'Temperature'}</span>
      <span class="kpi-val">${d.platform === 'windows' ? (d.security?.av_enabled ? 'On' : '<span class="bad-text">Off</span>') : (d.temperature_c != null ? d.temperature_c + '°C' : '—')}</span>
      <span class="kpi-sub">${d.platform === 'windows' ? `Firewall ${d.security?.firewall_enabled ? 'on' : 'off'}` : 'SoC'}</span></div>
  </section>
  <section class="grid-2">
    <div class="panel"><h2>CPU <span class="muted">${d.cpu?.percent ?? '—'}% · ${e(d.cpu?.model || '')} · ${d.cpu?.cores || '?'} cores</span></h2>${sparkline(cpuH)}<div class="axis"><span>4h ago</span><span>now</span></div></div>
    <div class="panel"><h2>Memory <span class="muted">${d.memory?.percent ?? '—'}% of ${Math.round((d.memory?.total_mb || 0) / 1024)} GB</span></h2>${sparkline(memH, { color: 'var(--violet)' })}<div class="axis"><span>4h ago</span><span>now</span></div></div>
    <div class="panel"><h2>Storage</h2>${(d.disks || []).map((x) => `<div class="disk"><span class="mono">${e(x.mount)}</span> <span class="muted small">${e(x.fs || '')} · ${fmtBytesGB(x.used_gb)} / ${fmtBytesGB(x.total_gb)}</span>${meter(x.percent, { warn: 85, crit: 92 })}</div>`).join('')}</div>
    <div class="panel"><h2>Services & network</h2>
      <ul class="plain">${(d.services || []).map((s) => `<li>${dot(/running|active/.test(s.status) ? 'online' : 'critical')} <span class="mono">${e(s.name)}</span> <span class="muted small">${e(s.status)}</span></li>`).join('') || '<li class="muted">No watched services</li>'}</ul>
      <p class="small muted">IP: <span class="mono">${e((d.network?.ips || []).join(', '))}</span>${d.logged_in_user ? ` · User: ${e(d.logged_in_user)}` : ''}</p></div>
  </section>
  <section class="grid-2">
    <div class="panel"><h2>Run script</h2>
      <p class="small muted">Scripts come from <span class="mono">scripts/${e(d.platform)}/</span> in your data repo. The agent picks the job up on its next check-in (≤5 min) and only if remote jobs are enabled on that device.</p>
      <form id="runjob" class="runjob"><select name="script">${scripts.map((s) => `<option>${e(s)}</option>`).join('')}</select>
        <button class="btn primary" ${scripts.length ? '' : 'disabled'}>Queue job</button></form>
      <pre id="script-preview" class="script-preview"></pre>
    </div>
    <div class="panel"><h2>Job history</h2>
      ${jobs.length ? jobs.map((j) => `<details class="job"><summary>${dot(j.status === 'done' ? (j.exit_code ? 'critical' : 'online') : j.status === 'failed' ? 'critical' : 'warning')} <span class="mono">${e(j.script)}</span>
        <span class="muted small">· ${e(j.status)} · ${e(j.requested_by || '')} · ${timeAgo(j.requested_at)}</span></summary>
        <pre>${e(j.output || (j.status === 'queued' ? 'Waiting for the agent to check in…' : ''))}</pre></details>`).join('') : '<p class="empty">No jobs run yet.</p>'}
    </div>
  </section>
  <section class="panel"><h2>Related tickets</h2>
    ${related.length ? `<table class="tbl compact"><tbody>${related.map((t) => `<tr class="row-link" data-href="#/tickets/${t.number}"><td class="mono">#${t.number}</td><td>${e(t.title)}</td><td>${priorityPill(t.priority)}</td><td>${statusPill(t.status)}</td><td class="muted small">${timeAgo(t.updated)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No tickets for this device.</p>'}
  </section>`;
  bindRowLinks();
  const preview = async () => { const s = $('#runjob [name=script]').value; $('#script-preview').textContent = s ? await B.getScript(d.platform, s) : ''; };
  $('#runjob [name=script]')?.addEventListener('change', preview); preview();
  $('#runjob').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const s = $('#runjob [name=script]').value;
    busy(ev.submitter, true);
    try { await B.queueJob(d.id, d.platform, s); toast(`Queued ${s}`); route(); if (B.mode === 'demo') setTimeout(() => location.hash.includes(encodeURIComponent(d.id)) && route(true), 4500); }
    catch (err) { toast(err.message, 'err'); busy(ev.submitter, false); }
  });
}

// ---------- clients ----------
async function clients() {
  await load('tickets', 'comments', 'devices');
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const entries = cache.comments.map(parseTimeEntry).filter(Boolean);
  const clientOf = Object.fromEntries(cache.tickets.map((t) => [t.number, t.client]));
  view().innerHTML = `
  <header class="page-head"><div><h1>Clients</h1><p class="sub">Companies are defined in <span class="mono">config.json</span> in your data repo</p></div></header>
  <section class="cards">${companies().map((c) => {
    const devs = cache.devices.filter((d) => d.client === c.slug);
    const off = devs.filter((d) => deviceStatus(d, offlineMin()) !== 'online').length;
    const open = cache.tickets.filter((t) => t.client === c.slug && isOpen(t));
    const mins = entries.filter((x) => clientOf[x.issue] === c.slug && new Date(x.at) >= monthStart).reduce((a, x) => a + x.minutes, 0);
    return `<div class="panel card"><h2>${e(c.name)} <span class="pill ty">${e(c.plan || '')}</span></h2>
      <p class="small muted">${e(c.contact || '')} ${c.phone ? '· ' + e(c.phone) : ''}</p>
      <div class="card-stats">
        <a href="#/tickets?client=${e(c.slug)}"><b>${open.length}</b><span>open tickets</span></a>
        <a href="#/devices?client=${e(c.slug)}"><b>${devs.length}</b><span>devices${off ? ` · <em class="bad-text">${off} need attention</em>` : ''}</span></a>
        <a href="#/time?client=${e(c.slug)}"><b>${(mins / 60).toFixed(1)}h</b><span>this month</span></a>
      </div></div>`;
  }).join('') || '<p class="empty">No companies in config.json yet.</p>'}</section>`;
}

// ---------- time & billing ----------
async function timeReport(_, params) {
  await load('tickets', 'comments');
  const period = params.get('period') || 'month';
  const client = params.get('client') || '';
  const start = new Date(); start.setHours(0, 0, 0, 0);
  if (period === 'week') start.setDate(start.getDate() - 6);
  else if (period === 'month') start.setDate(1);
  else start.setTime(0);
  const byNum = Object.fromEntries(cache.tickets.map((t) => [t.number, t]));
  let entries = cache.comments.map(parseTimeEntry).filter((x) => x && new Date(x.at) >= start);
  entries.forEach((x) => { x.client = byNum[x.issue]?.client || null; x.title = byNum[x.issue]?.title || ''; });
  if (client) entries = entries.filter((x) => x.client === client);
  const sum = (arr) => arr.reduce((a, x) => a + x.minutes, 0);
  const byClient = companies().map((c) => {
    const xs = entries.filter((x) => x.client === c.slug);
    return { c, bill: sum(xs.filter((x) => x.billable)), non: sum(xs.filter((x) => !x.billable)), n: xs.length };
  }).filter((r) => r.n || !client);
  const byTech = [...new Set(entries.map((x) => x.tech))].map((t) => ({ label: t, value: +(sum(entries.filter((x) => x.tech === t)) / 60).toFixed(1) }));

  view().innerHTML = `
  <header class="page-head"><div><h1>Time & Billing</h1><p class="sub">Time entries are logged on ticket updates</p></div>
    <button class="btn" id="csv">Export CSV</button></header>
  <div class="filters">
    <select data-f="period">${[['week', 'Last 7 days'], ['month', 'This month'], ['all', 'All time']].map(([v, l]) => `<option value="${v}" ${period === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <select data-f="client"><option value="">All clients</option>${companies().map((c) => `<option value="${e(c.slug)}" ${client === c.slug ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select>
  </div>
  <section class="kpis">
    <div class="kpi"><span class="kpi-label">Billable</span><span class="kpi-val">${(sum(entries.filter((x) => x.billable)) / 60).toFixed(1)}<small>h</small></span></div>
    <div class="kpi"><span class="kpi-label">Non-billable</span><span class="kpi-val">${(sum(entries.filter((x) => !x.billable)) / 60).toFixed(1)}<small>h</small></span></div>
    <div class="kpi"><span class="kpi-label">Entries</span><span class="kpi-val">${entries.length}</span></div>
  </section>
  <section class="grid-2">
    <div class="panel flush"><table class="tbl"><thead><tr><th>Client</th><th class="right">Billable</th><th class="right">Non-billable</th><th class="right">Entries</th></tr></thead>
      <tbody>${byClient.map((r) => `<tr><td>${e(r.c.name)}</td><td class="right mono">${(r.bill / 60).toFixed(2)}h</td><td class="right mono">${(r.non / 60).toFixed(2)}h</td><td class="right">${r.n}</td></tr>`).join('')}</tbody></table></div>
    <div class="panel"><h2>Hours by technician</h2>${byTech.length ? hbars(byTech, { unit: 'h' }) : '<p class="empty">No time logged.</p>'}</div>
  </section>
  <div class="panel flush"><table class="tbl"><thead><tr><th>Date</th><th>Ticket</th><th>Client</th><th>Tech</th><th class="right">Minutes</th><th>Billable</th></tr></thead>
    <tbody>${entries.sort((a, b) => b.at.localeCompare(a.at)).map((x) => `<tr class="row-link" data-href="#/tickets/${x.issue}"><td class="small">${new Date(x.at).toLocaleDateString()}</td><td>#${x.issue} ${e(x.title)}</td><td>${e(companyName(x.client))}</td><td>${e(x.tech)}</td><td class="right mono">${x.minutes}</td><td>${x.billable ? '✓' : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No entries in this period.</td></tr>'}</tbody></table></div>`;
  $$('.filters [data-f]').forEach((el) => el.addEventListener('input', () => {
    const p = new URLSearchParams(); $$('.filters [data-f]').forEach((x) => { if (x.value) p.set(x.dataset.f, x.value); });
    location.hash = `#/time?${p}`;
  }));
  $('#csv').addEventListener('click', () => {
    const rows = [['date', 'ticket', 'title', 'client', 'tech', 'minutes', 'billable'], ...entries.map((x) => [x.at, x.issue, x.title, companyName(x.client), x.tech, x.minutes, x.billable])];
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `opsbeacon-time-${period}.csv`; a.click();
  });
  bindRowLinks();
}

// ---------- knowledge base ----------
async function kb(name) {
  const files = await B.listKB();
  const cur = name || files[0];
  const text = cur ? await B.getKB(cur) : null;
  view().innerHTML = `
  <header class="page-head"><div><h1>Knowledge Base</h1><p class="sub">Markdown articles in <span class="mono">kb/</span></p></div>
    <button class="btn" id="kb-new">+ New article</button></header>
  <div class="split kb-split">
    <aside class="panel"><ul class="kb-list">${files.map((f) => `<li><a class="${f === cur ? 'active' : ''}" href="#/kb/${encodeURIComponent(f)}">${e(f.replace(/\.md$/, '').replace(/-/g, ' '))}</a></li>`).join('') || '<li class="muted">No articles</li>'}</ul></aside>
    <div class="panel">${cur ? `<div class="kb-tools"><button class="btn small" id="kb-edit">Edit</button></div><article class="md" id="kb-body">${md(text || '')}</article>
      <form id="kb-form" hidden><textarea name="text" rows="20">${e(text || '')}</textarea><div class="right"><button class="btn primary">Save article</button></div></form>` : '<p class="empty">Create your first article.</p>'}</div>
  </div>`;
  $('#kb-edit')?.addEventListener('click', () => { $('#kb-body').hidden = true; $('#kb-form').hidden = false; });
  $('#kb-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault(); busy(ev.submitter, true);
    try { await B.saveKB(cur, new FormData(ev.target).get('text')); toast('Article saved'); route(); } catch (err) { toast(err.message, 'err'); busy(ev.submitter, false); }
  });
  $('#kb-new').addEventListener('click', async () => {
    const title = prompt('Article title');
    if (!title) return;
    const fname = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.md';
    try { await B.saveKB(fname, `# ${title}\n\n`); location.hash = `#/kb/${encodeURIComponent(fname)}`; } catch (err) { toast(err.message, 'err'); }
  });
}

// ---------- settings ----------
async function settings() {
  const conn = storedConn() || {};
  const repoRaw = 'https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main';
  const dataRepo = B.mode === 'live' ? B.repo : '<owner>/opsbeacon-data';
  view().innerHTML = `
  <header class="page-head"><div><h1>Settings</h1><p class="sub">Connection, agents and setup</p></div></header>
  <section class="grid-2">
    <form id="conn" class="panel form-grid one">
      <h2>Connect your data repo</h2>
      <p class="small muted">Use a <strong>private</strong> repo for tickets and device data. Create a fine-grained token limited to that repo with <em>Contents</em> and <em>Issues</em> read/write.</p>
      <label>Data repo (owner/name)<input name="repo" placeholder="hardwaremack-prog/opsbeacon-data" value="${e(conn.repo || '')}" required pattern="[\\w.-]+/[\\w.-]+"></label>
      <label>Personal access token<input name="token" type="password" placeholder="github_pat_…" value="${e(conn.token || '')}" required autocomplete="off"></label>
      <label class="inline"><input type="checkbox" name="remember" ${localStorage.getItem('ob.token') ? 'checked' : ''}> Remember on this browser</label>
      <div class="row-btns"><button class="btn primary">Connect</button><button type="button" class="btn" id="demo">Use demo data</button></div>
      <p class="small muted">The token stays in your browser and is sent only to api.github.com.</p>
    </form>
    <div class="panel"><h2>Current session</h2>
      <p>Mode: <strong>${B.mode === 'demo' ? 'Demo (in-memory, nothing is saved)' : 'Live'}</strong></p>
      ${B.mode === 'live' ? `<p>Repo: <span class="mono">${e(B.repo)}</span> ${B.repoInfo?.private ? '<span class="pill st-resolved">private</span>' : '<span class="pill pri-P1">PUBLIC — device data is visible!</span>'}</p><p>Signed in as <strong>${e(B.whoami())}</strong></p>` : ''}
      <h3>SLA policy</h3>
      <table class="tbl compact"><thead><tr><th>Priority</th><th>Response</th><th>Resolve</th></tr></thead><tbody>${PRIORITIES.map((p) => `<tr><td>${priorityPill(p)} ${PRIORITY_NAMES[p]}</td><td>${fmtDuration(B.getConfig().sla?.[p]?.response)}</td><td>${fmtDuration(B.getConfig().sla?.[p]?.resolve)}</td></tr>`).join('')}</tbody></table>
    </div>
  </section>
  <section class="panel" id="agents"><h2>Install an agent</h2>
    <p class="small muted">Agents check in every 5 minutes by writing <span class="mono">devices/&lt;id&gt;.json</span> to your data repo. Give each agent its own fine-grained token with <em>Contents: read/write</em> on the data repo only.</p>
    <div class="grid-2">
      <div><h3>⊞ Windows 11 / Server (PowerShell as Administrator)</h3>
<pre class="cmd">irm ${e(repoRaw)}/agents/windows/install.ps1 -OutFile install.ps1
.\\install.ps1 -Repo ${e(dataRepo)} -Client maple-ridge-dental -Token github_pat_xxx</pre></div>
      <div><h3>🐧 Raspberry Pi / Linux</h3>
<pre class="cmd">curl -fsSL ${e(repoRaw)}/agents/linux/install.sh -o install.sh
sudo sh install.sh --repo ${e(dataRepo)} --client great-lakes-freight --token github_pat_xxx</pre></div>
    </div>
    <p class="small muted">Add <span class="mono">-AllowJobs</span> / <span class="mono">--allow-jobs</span> to let the device run scripts from your library.</p>
  </section>`;
  $('#conn').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    busy(ev.submitter, true);
    try {
      await new GitHubBackend({ repo: f.repo.trim(), token: f.token.trim() }).init();
      const store = f.remember ? localStorage : sessionStorage;
      ['ob.repo', 'ob.token'].forEach((k) => { localStorage.removeItem(k); sessionStorage.removeItem(k); });
      store.setItem('ob.repo', f.repo.trim()); store.setItem('ob.token', f.token.trim());
      location.hash = '#/dashboard'; location.reload();
    } catch (err) { toast(err.message, 'err'); busy(ev.submitter, false); }
  });
  $('#demo').addEventListener('click', () => {
    ['ob.repo', 'ob.token'].forEach((k) => { localStorage.removeItem(k); sessionStorage.removeItem(k); });
    location.hash = '#/dashboard'; location.reload();
  });
  if (location.hash.includes('agents')) $('#agents').scrollIntoView();
}

boot();
