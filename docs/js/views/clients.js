// Clients: list, detail page, add/edit client, contacts, per-client monitoring defaults.
import { S, load, cfg, isOpen, companies, company, companyName, devStatus, invalidate } from '../store.js';
import { slug as slugify, parseTimeEntry, slaOpenBreach, DEFAULT_THRESHOLDS, THRESHOLD_LABELS, STATUS_NAMES, timeAgo } from '../model.js';
import { $, $$, e, icon, dot, badge, toast, modal, confirmDialog, emptyState, priorityPill, statusPill, fmtMoney, fmtHours, busy } from '../ui.js';
import { addDeviceDialog } from './devices.js';
import { go } from '../app.js';

const monthStart = () => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d.getTime(); };

function stats(slug) {
  const tickets = S.cache.tickets || [];
  const byNum = new Map(tickets.map((t) => [t.number, t]));
  const open = tickets.filter((t) => t.client === slug && isOpen(t));
  const devs = (S.cache.devices || []).filter((d) => d.client === slug && devStatus(d) !== 'retired');
  const attention = devs.filter((d) => devStatus(d) !== 'online').length;
  const ms = monthStart();
  const mins = (S.cache.comments || []).map(parseTimeEntry).filter((x) => x && Date.parse(x.at) >= ms && (byNum.get(x.issue) || {}).client === slug);
  const billable = mins.filter((x) => x.billable).reduce((a, x) => a + x.minutes, 0);
  return { open, devs, attention, billable, breached: open.filter((t) => slaOpenBreach(t.sla)).length };
}

export async function renderList({ el, params }) {
  await load('tickets', 'comments', 'devices');
  el.innerHTML = `
  <header class="page-head"><div><h1>Clients</h1><p class="sub">${companies().length} client${companies().length === 1 ? '' : 's'}</p></div>
    <div class="actions"><button class="btn primary" id="add">${icon('plus', 16)} Add client</button></div></header>
  ${companies().length ? `<section class="cards">${companies().map((c) => {
    const s = stats(c.slug);
    const main = (c.contacts || [])[0];
    return `<div class="panel card"><h3><a href="#/clients/${encodeURIComponent(c.slug)}">${e(c.name)}</a>${c.plan ? badge(e(c.plan)) : ''}</h3>
      <p class="small muted">${main ? `${e(main.name)}${main.role ? ' · ' + e(main.role) : ''}` : e(c.contact || 'No contacts yet')}${c.phone ? ` · <a href="tel:${e(c.phone)}">${e(c.phone)}</a>` : ''}</p>
      <div class="card-stats">
        <a href="#/tickets?client=${e(c.slug)}"><b class="${s.breached ? 'bad-text' : ''}">${s.open.length}</b><span>open ticket${s.open.length === 1 ? '' : 's'}${s.breached ? ` · ${s.breached} late` : ''}</span></a>
        <a href="#/devices?client=${e(c.slug)}"><b>${s.devs.length}</b><span>device${s.devs.length === 1 ? '' : 's'}${s.attention ? ` · <em class="warn-text">${s.attention} need a look</em>` : ''}</span></a>
        <a href="#/time?client=${e(c.slug)}"><b>${fmtHours(s.billable)}</b><span>this month${c.rate ? ' · ' + fmtMoney((s.billable / 60) * c.rate) : ''}</span></a>
      </div></div>`;
  }).join('')}</section>` : emptyState({ ic: 'clients', title: 'No clients yet', text: 'Add the companies (or departments) you support.', action: '<button class="btn primary" id="add-empty">Add a client</button>' })}`;
  const add = () => clientDialog().then((c) => c && (location.hash = `#/clients/${c.slug}`));
  $('#add').addEventListener('click', add);
  $('#add-empty')?.addEventListener('click', add);
  if (params.get('add')) { history.replaceState(null, '', '#/clients'); add(); }
}

export async function renderClient({ el, parts }) {
  await load('tickets', 'comments', 'devices');
  const c = company(parts[1]);
  if (!c) { el.innerHTML = emptyState({ ic: 'clients', title: 'Client not found', action: '<a class="btn" href="#/clients">All clients</a>' }); return; }
  const s = stats(c.slug);
  const pol = (cfg().policy.clients || {})[c.slug] || {};
  el.innerHTML = `
  <header class="page-head"><div><p class="crumbs"><a href="#/clients">Clients</a> / ${e(c.name)}</p><h1>${e(c.name)} ${c.plan ? badge(e(c.plan)) : ''}</h1>
    <p class="sub">${c.rate ? `${fmtMoney(c.rate)}/hour · ` : ''}${s.open.length} open ticket${s.open.length === 1 ? '' : 's'} · ${s.devs.length} device${s.devs.length === 1 ? '' : 's'}</p></div>
    <div class="actions"><button class="btn" id="edit">${icon('edit', 16)} Edit</button><a class="btn" href="#/reports?client=${e(c.slug)}">${icon('chart', 16)} Report</a>
      <a class="btn primary" href="#/new?client=${e(c.slug)}">${icon('plus', 16)} New ticket</a></div></header>
  <section class="kpis">
    <a class="kpi ${s.breached ? 'bad' : ''}" href="#/tickets?client=${e(c.slug)}"><span class="kpi-label">Open tickets</span><span class="kpi-val">${s.open.length}</span><span class="kpi-sub">${s.breached} past SLA</span></a>
    <a class="kpi ${s.attention ? 'warn' : 'ok'}" href="#/devices?client=${e(c.slug)}"><span class="kpi-label">Devices</span><span class="kpi-val">${s.devs.length}</span><span class="kpi-sub">${s.attention} need a look</span></a>
    <a class="kpi" href="#/time?client=${e(c.slug)}"><span class="kpi-label">Billable this month</span><span class="kpi-val">${fmtHours(s.billable)}</span><span class="kpi-sub">${c.rate ? fmtMoney((s.billable / 60) * c.rate) : 'no hourly rate set'}</span></a>
  </section>
  <section class="grid-2">
    <div class="panel"><h2>Details</h2><dl class="kv">
      ${c.phone ? `<dt>Phone</dt><dd><a href="tel:${e(c.phone)}">${e(c.phone)}</a></dd>` : ''}${c.email ? `<dt>Email</dt><dd><a href="mailto:${e(c.email)}">${e(c.email)}</a></dd>` : ''}
      ${c.address ? `<dt>Address</dt><dd>${e(c.address)}</dd>` : ''}<dt>Plan</dt><dd>${e(c.plan || '—')}</dd><dt>Hourly rate</dt><dd>${c.rate ? fmtMoney(c.rate) : '—'}</dd><dt>Short name</dt><dd class="mono">${e(c.slug)}</dd></dl>
      ${c.notes ? `<div class="callout" style="margin-top:12px">${e(c.notes)}</div>` : ''}</div>
    <div class="panel"><div class="panel-head"><h2>Contacts</h2><button class="btn small" id="add-contact">${icon('plus', 14)} Add</button></div>
      ${(c.contacts || []).length ? `<ul class="plain">${c.contacts.map((x, i) => `<li style="flex-wrap:wrap">${icon('user', 16)} <b>${e(x.name)}</b>${x.role ? `<span class="muted small">${e(x.role)}</span>` : ''}<span class="grow"></span>
        ${x.phone ? `<a class="btn small" href="tel:${e(x.phone)}" title="${e(x.phone)}">${icon('phone', 14)}<span class="hide-sm">${e(x.phone)}</span></a>` : ''}
        ${x.email ? `<a class="btn small" href="mailto:${e(x.email)}" title="${e(x.email)}">${icon('mail', 14)}<span class="hide-sm">Email</span></a>` : ''}
        <button class="icon-btn" data-edit-contact="${i}" aria-label="Edit ${e(x.name)}">${icon('edit', 15)}</button></li>`).join('')}</ul>`
        : '<p class="muted small">Add the people who report issues so you can pick them on tickets and call them in one tap.</p>'}</div>
  </section>
  <section class="grid-2">
    <div class="panel"><div class="panel-head"><h2>Open tickets</h2><a class="small" href="#/tickets?client=${e(c.slug)}&view=all">All tickets</a></div>
      ${s.open.length ? `<div class="attn">${s.open.slice(0, 8).map((t) => `<a href="#/tickets/${t.number}">${priorityPill(t.priority)}<span class="t"><b>#${t.number} ${e(t.title)}</b><span>${e(STATUS_NAMES[t.status])} · ${timeAgo(t.updated)}</span></span></a>`).join('')}</div>` : '<p class="empty">No open tickets.</p>'}</div>
    <div class="panel"><div class="panel-head"><h2>Devices</h2><button class="btn small" id="add-device">${icon('plus', 14)} Add device</button></div>
      ${s.devs.length ? `<div class="attn">${s.devs.map((d) => `<a href="#/devices/${encodeURIComponent(d.id)}">${dot(devStatus(d))}<span class="t"><b>${e(d.id)}</b><span>${e(d.os || '')} · seen ${timeAgo(d.last_seen)}</span></span></a>`).join('')}</div>` : '<p class="empty">No devices yet.</p>'}</div>
  </section>
  <form class="panel" id="cpol"><div class="panel-head"><h2>Monitoring defaults for ${e(c.name)}</h2><span class="small muted">Blank = global default</span></div>
    <div class="form-grid">${Object.keys(DEFAULT_THRESHOLDS).map((k) => `<label class="field">${THRESHOLD_LABELS[k][0]}${THRESHOLD_LABELS[k][1] ? ` (${THRESHOLD_LABELS[k][1]})` : ''}
      <input type="number" min="0" name="th_${k}" value="${(pol.thresholds || {})[k] ?? ''}" placeholder="${{ ...DEFAULT_THRESHOLDS, ...cfg().policy.thresholds }[k]}"></label>`).join('')}</div>
    <div class="form-grid" style="margin-top:12px"><label class="field">Extra Windows services to watch<input name="svc_windows" value="${e(((pol.watch_services || {}).windows || []).join(', '))}" placeholder="e.g. DentrixService"></label>
      <label class="field">Extra Linux services to watch<input name="svc_linux" value="${e(((pol.watch_services || {}).linux || []).join(', '))}" placeholder="e.g. smbd"></label></div>
    <div class="form-actions"><button class="btn primary" type="submit">Save monitoring defaults</button></div></form>
  <div class="row" style="justify-content:flex-end"><button class="btn danger small" id="del">${icon('trash', 14)} Remove client</button></div>`;

  $('#edit').addEventListener('click', () => clientDialog(c).then((x) => x && go(location.hash)));
  $('#add-contact').addEventListener('click', () => contactDialog(c).then((x) => x && go(location.hash)));
  $$('[data-edit-contact]').forEach((b) => b.addEventListener('click', () => contactDialog(c, Number(b.dataset.editContact)).then((x) => x && go(location.hash))));
  $('#add-device').addEventListener('click', () => addDeviceDialog({ client: c.slug }));
  $('#cpol').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const thresholds = {};
    for (const k of Object.keys(DEFAULT_THRESHOLDS)) { const v = f.querySelector(`[name=th_${k}]`).value; if (v !== '') thresholds[k] = Number(v); }
    const list = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
    const svc = { windows: list(f.svc_windows.value), linux: list(f.svc_linux.value) };
    busy(ev.submitter, true, 'Saving…');
    try {
      await S.B.updateConfig((cf) => {
        const p = {};
        if (Object.keys(thresholds).length) p.thresholds = thresholds;
        if (svc.windows.length || svc.linux.length) p.watch_services = svc;
        if (Object.keys(p).length) cf.policy.clients[c.slug] = p; else delete cf.policy.clients[c.slug];
      }, `Monitoring defaults for ${c.name}`);
      toast('Saved — devices pick it up on their next check-in');
    } catch (err) { toast(err.friendly || err.message, 'err'); }
    busy(ev.submitter, false);
  });
  $('#del').addEventListener('click', async () => {
    if (!(await confirmDialog({ title: `Remove ${c.name}?`, message: `${c.name} is removed from your client list. Its tickets and devices stay (they'll show the short name <code>${e(c.slug)}</code>).`, confirm: 'Remove client', danger: true }))) return;
    await S.B.updateConfig((cf) => { cf.companies = cf.companies.filter((x) => x.slug !== c.slug); delete cf.policy.clients[c.slug]; }, `Remove client ${c.name}`);
    toast(`${c.name} removed`); location.hash = '#/clients';
  });
}

/** Add (no arg) or edit a client. Resolves to the saved client or null. */
export function clientDialog(existing = null) {
  const c = existing || {};
  return modal({
    title: existing ? `Edit ${c.name}` : 'Add a client',
    body: `<div class="form-grid">
      <label class="field span2">Company name<input name="name" value="${e(c.name || '')}" required placeholder="e.g. Maple Ridge Dental" autofocus></label>
      <label class="field">Phone<input name="phone" type="tel" value="${e(c.phone || '')}"></label>
      <label class="field">Email<input name="email" type="email" value="${e(c.email || '')}"></label>
      <label class="field span2">Address<input name="address" value="${e(c.address || '')}"></label>
      <label class="field">Plan / contract<input name="plan" value="${e(c.plan || '')}" placeholder="e.g. Managed Pro" list="plans"><datalist id="plans"><option>Managed Pro</option><option>Essentials</option><option>Enterprise</option><option>Break-fix</option><option>Internal</option></datalist></label>
      <label class="field">Hourly rate ($)<input name="rate" type="number" min="0" step="5" value="${c.rate ?? ''}" placeholder="Used for billing totals"></label>
      <label class="field span2">Notes<textarea name="notes" rows="3" placeholder="Anything techs should know — e.g. change freeze dates, where the server is">${e(c.notes || '')}</textarea></label>
      ${existing ? '' : '<label class="field span2">First contact (optional)<input name="contact" placeholder="Name of the person who reports issues"></label>'}
    </div>`,
    actions: [{ label: 'Cancel', value: null }, {
      label: existing ? 'Save' : 'Add client', kind: 'primary', onClick: async (w) => {
        const f = Object.fromEntries([...w.querySelectorAll('[name]')].map((i) => [i.name, i.value.trim()]));
        if (!f.name) { toast('Give the client a name', 'err'); return false; }
        let saved;
        await S.B.updateConfig((cf) => {
          if (existing) {
            const x = cf.companies.find((k) => k.slug === c.slug);
            Object.assign(x, { name: f.name, phone: f.phone, email: f.email, address: f.address, plan: f.plan, rate: f.rate ? Number(f.rate) : null, notes: f.notes });
            saved = x;
          } else {
            let s = slugify(f.name) || 'client';
            const base = s; let i = 2;
            while (cf.companies.some((k) => k.slug === s)) s = `${base}-${i++}`;
            saved = { slug: s, name: f.name, phone: f.phone, email: f.email, address: f.address, plan: f.plan, rate: f.rate ? Number(f.rate) : null, notes: f.notes, contacts: f.contact ? [{ name: f.contact }] : [] };
            cf.companies.push(saved);
          }
        }, existing ? `Update client ${f.name}` : `Add client ${f.name}`);
        toast(existing ? 'Client saved' : `${f.name} added`);
        invalidate('tickets');
        return saved;
      },
    }],
  });
}

function contactDialog(c, index = -1) {
  const x = index >= 0 ? c.contacts[index] : {};
  return modal({
    title: index >= 0 ? `Edit ${x.name}` : `Add a contact at ${c.name}`,
    body: `<div class="form-grid"><label class="field">Name<input name="name" value="${e(x.name || '')}" required autofocus></label>
      <label class="field">Role<input name="role" value="${e(x.role || '')}" placeholder="e.g. Office manager"></label>
      <label class="field">Phone<input name="phone" type="tel" value="${e(x.phone || '')}"></label>
      <label class="field">Email<input name="email" type="email" value="${e(x.email || '')}"></label></div>`,
    actions: [
      ...(index >= 0 ? [{ label: 'Remove', kind: 'danger', onClick: async () => {
        await S.B.updateConfig((cf) => { cf.companies.find((k) => k.slug === c.slug).contacts.splice(index, 1); }, `Remove contact at ${c.name}`);
        toast('Contact removed'); return true;
      } }] : []),
      { label: 'Cancel', value: null },
      { label: 'Save', kind: 'primary', onClick: async (w) => {
        const f = Object.fromEntries([...w.querySelectorAll('[name]')].map((i) => [i.name, i.value.trim()]));
        if (!f.name) { toast('A contact needs a name', 'err'); return false; }
        await S.B.updateConfig((cf) => {
          const co = cf.companies.find((k) => k.slug === c.slug);
          co.contacts = co.contacts || [];
          if (index >= 0) co.contacts[index] = f; else co.contacts.push(f);
        }, `Contact ${f.name} at ${c.name}`);
        toast('Contact saved'); return true;
      } },
    ],
  });
}

export { companyName };
