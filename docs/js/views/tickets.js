// Ticket list (views, filters, sorting, bulk changes, CSV) and the New ticket form.
import { S, load, cfg, me, isOpen, companies, company, companyName, techs, techLabel, invalidate, VIEWS, SORTS, devStatus } from '../store.js';
import { PRIORITIES, PRIORITY_NAMES, STATUSES, STATUS_NAMES, TYPES, fmtDuration, timeAgo } from '../model.js';
import { $, $$, e, md, icon, priorityPill, statusPill, typePill, slaChip, avatar, emptyState, toast, busy, debounce, download, toCSV, confirmDialog, errText } from '../ui.js';
import { go } from '../app.js';

const FILTERS = ['q', 'client', 'priority', 'type', 'owner', 'device'];

export async function renderList({ el, params }) {
  await load('tickets', 'comments');
  const st = {
    view: VIEWS[params.get('view')] ? params.get('view') : 'open',
    sort: SORTS[params.get('sort')] ? params.get('sort') : null,
    ...Object.fromEntries(FILTERS.map((k) => [k, params.get(k) || ''])),
  };
  if (!st.sort) st.sort = ['closed', 'all', 'resolved'].includes(st.view) ? 'updated' : 'urgent';
  const selected = new Set();
  const all = S.cache.tickets;

  const opt = (list, cur, any) => `<option value="">${any}</option>${list.map(([v, l]) => `<option value="${e(v)}" ${cur === v ? 'selected' : ''}>${e(l)}</option>`).join('')}`;
  el.innerHTML = `
  <header class="page-head"><div><h1>Tickets</h1><p class="sub" id="tk-count"></p></div>
    <div class="actions"><button class="btn" id="csv">${icon('download', 16)}<span class="hide-sm">Export</span></button>
      <a class="btn primary" href="#/new">${icon('plus', 16)} New ticket</a></div></header>
  <div class="chips scroll" id="views" style="margin-bottom:12px"></div>
  <div class="filters">
    <input type="search" id="f-q" placeholder="Search title, #number, device, contact…" value="${e(st.q)}" aria-label="Search tickets">
    <button class="btn only-mobile" id="f-toggle">${icon('filter', 16)} Filters</button>
    <span class="row" id="f-more">
      <select id="f-client" aria-label="Client">${opt(companies().map((c) => [c.slug, c.name]), st.client, 'All clients')}</select>
      <select id="f-priority" aria-label="Priority">${opt(PRIORITIES.map((p) => [p, `${p} ${PRIORITY_NAMES[p]}`]), st.priority, 'Any priority')}</select>
      <select id="f-type" aria-label="Type">${opt(TYPES.map((t) => [t, t[0].toUpperCase() + t.slice(1)]), st.type, 'Any type')}</select>
      <select id="f-owner" aria-label="Owner">${opt([['@me', 'Me'], ['@none', 'Unassigned'], ...techs().map((t) => [t, techLabel(t)])], st.owner, 'Anyone')}</select>
      <select id="f-sort" aria-label="Sort">${Object.entries(SORTS).map(([k, s]) => `<option value="${k}" ${st.sort === k ? 'selected' : ''}>Sort: ${s.label}</option>`).join('')}</select>
    </span>
  </div>
  <div id="bulk"></div>
  <div class="panel flush"><div class="list tickets" id="tk-list"></div></div>`;

  const filtered = () => {
    let list = all.filter(VIEWS[st.view].fn);
    if (st.client) list = list.filter((t) => t.client === st.client);
    if (st.priority) list = list.filter((t) => t.priority === st.priority);
    if (st.type) list = list.filter((t) => t.type === st.type);
    if (st.device) list = list.filter((t) => t.device === st.device);
    if (st.owner === '@me') list = list.filter((t) => t.assignees.includes(me()));
    else if (st.owner === '@none') list = list.filter((t) => !t.assignees.length);
    else if (st.owner) list = list.filter((t) => t.assignees.includes(st.owner));
    if (st.q) {
      const q = st.q.toLowerCase().trim();
      const num = /^#?(\d+)$/.exec(q);
      list = list.filter((t) => (num ? String(t.number).startsWith(num[1]) : `${t.title} ${t.description} ${t.device || ''} ${t.contact || ''} ${companyName(t.client)}`.toLowerCase().includes(q)));
    }
    return [...list].sort(SORTS[st.sort].fn);
  };

  const syncUrl = () => {
    const p = new URLSearchParams();
    if (st.view !== 'open') p.set('view', st.view);
    for (const k of FILTERS) if (st[k]) p.set(k, st[k]);
    if (st.sort !== (['closed', 'all', 'resolved'].includes(st.view) ? 'updated' : 'urgent')) p.set('sort', st.sort);
    history.replaceState(null, '', `#/tickets${p.toString() ? '?' + p : ''}`);
  };

  const draw = () => {
    const list = filtered();
    $('#views').innerHTML = Object.entries(VIEWS).map(([k, v]) => {
      const n = all.filter(v.fn).length;
      return `<button class="chip ${st.view === k ? 'active' : ''}" data-view="${k}">${v.label}${['closed', 'all'].includes(k) ? '' : ` <span class="n">${n}</span>`}</button>`;
    }).join('');
    $('#tk-count').textContent = `${list.length} ticket${list.length === 1 ? '' : 's'} · ${VIEWS[st.view].label.toLowerCase()}${FILTERS.some((k) => st[k]) ? ' · filtered' : ''}`;
    $('#tk-list').innerHTML = list.length ? `
      <div class="li-head"><input type="checkbox" class="sel" id="sel-all" aria-label="Select all"><span>Ticket</span><span>Status</span><span>Owner</span><span class="h-sla">SLA</span><span class="right">Updated</span></div>
      ${list.map((t) => `<div class="li ${selected.has(t.number) ? 'selected' : ''}" data-n="${t.number}">
        <span class="pri-bar ${t.priority}"></span>
        <input type="checkbox" class="sel" ${selected.has(t.number) ? 'checked' : ''} aria-label="Select #${t.number}">
        <div class="li-main"><div class="li-title"><span class="num">#${t.number}</span>${e(t.title)}</div>
          <div class="li-sub">${priorityPill(t.priority)} ${typePill(t.type)} <span>${e(companyName(t.client))}</span>${t.contact ? `<span>· ${e(t.contact)}</span>` : ''}${t.device ? `<span>· ${icon('device', 13)} ${e(t.device)}</span>` : ''}</div></div>
        <div class="li-meta">
          <span>${statusPill(t.status)}</span>
          <span>${t.assignees.length ? t.assignees.map((a) => avatar(a)).join('') : avatar(null)}</span>
          <span class="li-sla">${isOpen(t) ? `${t.sla.response.met ? '' : slaChip(t.sla.response, 'Reply')} ${slaChip(t.sla.resolve, 'Fix')}` : slaChip(t.sla.resolve, 'Fix')}</span>
        </div>
        <span class="li-time" data-ts="${e(t.updated)}">${timeAgo(t.updated)}</span>
      </div>`).join('')}`
      : emptyState({ ic: 'inbox', title: 'No tickets here', text: st.q || FILTERS.some((k) => st[k]) ? 'Try clearing the search or filters.' : 'Nice — this list is empty.', action: FILTERS.some((k) => st[k]) ? '<button class="btn small" id="clear-f">Clear filters</button>' : '' });
    drawBulk(list);
    $('#clear-f')?.addEventListener('click', () => { FILTERS.forEach((k) => { st[k] = ''; }); go('#/tickets' + (st.view !== 'open' ? `?view=${st.view}` : '')); });
  };

  const drawBulk = (list) => {
    const box = $('#bulk');
    if (!selected.size) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="bulkbar"><b>${selected.size} selected</b>
      <select id="b-owner" aria-label="Assign to"><option value="">Assign to…</option><option value="@me">Me</option><option value="@none">Nobody</option>${techs().map((t) => `<option value="${e(t)}">${e(techLabel(t))}</option>`).join('')}</select>
      <select id="b-status" aria-label="Set status"><option value="">Set status…</option>${STATUSES.map((s) => `<option value="${s}">${STATUS_NAMES[s]}</option>`).join('')}</select>
      <select id="b-priority" aria-label="Set priority"><option value="">Set priority…</option>${PRIORITIES.map((p) => `<option value="${p}">${p} ${PRIORITY_NAMES[p]}</option>`).join('')}</select>
      <button class="btn small primary" id="b-apply">Apply</button><button class="btn small ghost" id="b-all">Select all ${list.length}</button><button class="btn small ghost" id="b-clear">Clear</button></div>`;
    $('#b-clear').addEventListener('click', () => { selected.clear(); draw(); });
    $('#b-all').addEventListener('click', () => { list.forEach((t) => selected.add(t.number)); draw(); });
    $('#b-apply').addEventListener('click', async (ev) => {
      const changes = {};
      const owner = $('#b-owner').value;
      if (owner) changes.assignees = owner === '@none' ? [] : [owner === '@me' ? me() : owner];
      if ($('#b-status').value) changes.status = $('#b-status').value;
      if ($('#b-priority').value) changes.priority = $('#b-priority').value;
      if (!Object.keys(changes).length) return toast('Pick what to change first', 'err');
      const targets = all.filter((t) => selected.has(t.number));
      if (targets.length > 5 && !(await confirmDialog({ title: `Update ${targets.length} tickets?`, message: 'Each ticket gets the change and a note in its timeline.', confirm: 'Update all' }))) return;
      busy(ev.currentTarget, true, `0/${targets.length}`);
      let done = 0;
      try {
        for (const t of targets) {
          await S.B.updateTicket(t, changes);
          done += 1;
          ev.currentTarget.innerHTML = `<span class="spinner"></span> ${done}/${targets.length}`;
        }
        toast(`Updated ${done} ticket${done === 1 ? '' : 's'}`);
      } catch (err) { toast(`Stopped after ${done}: ${err.friendly || err.message}`, 'err'); }
      selected.clear();
      invalidate('tickets', 'comments');
      go(location.hash);
    });
  };

  $('#views').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-view]');
    if (!b) return;
    st.view = b.dataset.view;
    st.sort = ['closed', 'all', 'resolved'].includes(st.view) ? 'updated' : 'urgent';
    $('#f-sort').value = st.sort;
    selected.clear(); syncUrl(); draw();
  });
  $('#f-q').addEventListener('input', debounce((ev) => { st.q = ev.target.value; syncUrl(); draw(); }, 180));
  for (const [id, key] of [['f-client', 'client'], ['f-priority', 'priority'], ['f-type', 'type'], ['f-owner', 'owner'], ['f-sort', 'sort']]) {
    $('#' + id).addEventListener('change', (ev) => { st[key] = ev.target.value || (key === 'sort' ? 'urgent' : ''); syncUrl(); draw(); });
  }
  const more = $('#f-more');
  if (matchMedia('(max-width: 860px)').matches && !FILTERS.slice(1).some((k) => st[k])) more.hidden = true;
  $('#f-toggle').addEventListener('click', () => { more.hidden = !more.hidden; });
  $('#tk-list').addEventListener('click', (ev) => {
    if (ev.target.id === 'sel-all') { const list = filtered(); if (ev.target.checked) list.forEach((t) => selected.add(t.number)); else selected.clear(); draw(); return; }
    const row = ev.target.closest('.li');
    if (!row) return;
    const n = Number(row.dataset.n);
    if (ev.target.classList.contains('sel')) {
      if (ev.target.checked) selected.add(n); else selected.delete(n);
      row.classList.toggle('selected', ev.target.checked);
      drawBulk(filtered());
      return;
    }
    if (ev.target.closest('a')) return;
    location.hash = `#/tickets/${n}`;
  });
  $('#csv').addEventListener('click', () => {
    const rows = [['number', 'title', 'client', 'contact', 'device', 'type', 'priority', 'status', 'owner', 'created', 'updated', 'closed', 'reply_sla', 'fix_sla', 'minutes_logged']];
    for (const t of filtered()) {
      const sla = (c) => (c.met ? (c.breached ? 'missed' : 'met') : c.paused ? 'paused' : c.breached ? 'breached' : `${Math.round(c.remaining)} min left`);
      rows.push([t.number, t.title, companyName(t.client), t.contact || '', t.device || '', t.type, t.priority, t.status, t.assignees.join(' '), t.created, t.updated, t.closedAt || '', sla(t.sla.response), sla(t.sla.resolve), t.minutes]);
    }
    download(`opsbeacon-tickets-${st.view}-${new Date().toISOString().slice(0, 10)}.csv`, toCSV(rows), 'text/csv');
  });
  draw();
}

// ---------------------------------------------------------------- new ticket
const DRAFT = 'ob.draft.new';

export async function renderNew({ el, params }) {
  await load('devices');
  const c = cfg();
  let draft = {};
  try { draft = JSON.parse(sessionStorage.getItem(DRAFT) || '{}'); } catch { /* ignore */ }
  const pre = {
    client: params.get('client') || draft.client || '', device: params.get('device') || '', title: params.get('title') || draft.title || '',
    description: draft.description || '', type: draft.type || 'incident', priority: draft.priority || 'P3', contact: draft.contact || '', assignee: draft.assignee || '',
  };
  const dev = S.cache.devices.find((d) => d.id === pre.device);
  if (dev && !pre.client) pre.client = dev.client;
  if (!pre.client && companies().length === 1) pre.client = companies()[0].slug;
  const templates = c.ticket_templates || [];

  el.innerHTML = `
  <header class="page-head"><div><p class="crumbs"><a href="#/tickets">Tickets</a> / New</p><h1>New ticket</h1></div></header>
  ${templates.length ? `<div class="panel"><h2>Start from a template</h2><div class="chips">${templates.map((t, i) => `<button type="button" class="chip" data-tpl="${i}">${icon('layers', 15)} ${e(t.name)}</button>`).join('')}</div></div>` : ''}
  <form id="nt" class="panel form-grid" autocomplete="off">
    <label class="field span2">Subject<input name="title" required maxlength="200" value="${e(pre.title)}" placeholder="Short summary — e.g. “Front desk printer offline”"></label>
    <label class="field">Client<select name="client" required><option value="">Select a client…</option>${companies().map((co) => `<option value="${e(co.slug)}" ${co.slug === pre.client ? 'selected' : ''}>${e(co.name)}</option>`).join('')}</select>
      <span class="hint"><a href="#/clients?add=1">+ Add a new client</a></span></label>
    <label class="field">Contact<input name="contact" list="contacts" value="${e(pre.contact)}" placeholder="Who reported it"><datalist id="contacts"></datalist><span class="hint" id="contact-hint"></span></label>
    <label class="field">Type<select name="type">${TYPES.filter((t) => t !== 'alert').map((t) => `<option value="${t}" ${pre.type === t ? 'selected' : ''}>${t[0].toUpperCase() + t.slice(1)}</option>`).join('')}</select></label>
    <label class="field">Priority<select name="priority">${PRIORITIES.map((p) => `<option value="${p}" ${p === pre.priority ? 'selected' : ''}>${p} — ${PRIORITY_NAMES[p]}</option>`).join('')}</select><span class="hint" id="sla-hint"></span></label>
    <label class="field">Device<select name="device"></select></label>
    <label class="field">Owner<select name="assignee"><option value="">Unassigned</option>${[...new Set([S.B.whoami(), ...techs()])].map((t) => `<option value="${e(t)}" ${pre.assignee === t ? 'selected' : ''}>${e(t === S.B.whoami() ? `Me (${techLabel(t)})` : techLabel(t))}</option>`).join('')}</select></label>
    <div class="field span2"><div class="row" style="justify-content:space-between"><span>Description</span>
      <span class="chips"><button type="button" class="chip active" data-mode="write">Write</button><button type="button" class="chip" data-mode="preview">Preview</button></span></div>
      <textarea name="description" rows="9" placeholder="What happened, who's affected, what's been tried… (Markdown and - [ ] checklists work)">${e(pre.description)}</textarea>
      <div class="md panel" id="nt-preview" hidden style="margin:0;min-height:120px"></div></div>
    <div class="span2 form-actions"><span class="hint grow" id="draft-note"></span><a class="btn" href="#/tickets">Cancel</a><button class="btn primary" type="submit">${icon('plus', 16)} Create ticket</button></div>
  </form>`;

  const f = $('#nt');
  const fillDevices = () => {
    const slug = f.client.value;
    const list = S.cache.devices.filter((d) => devStatus(d) !== 'retired' && (!slug || d.client === slug));
    const cur = f.device.value || pre.device;
    f.device.innerHTML = `<option value="">None</option>${list.map((d) => `<option value="${e(d.id)}" ${d.id === cur ? 'selected' : ''}>${e(d.id)}${d.logged_in_user ? ` (${e(d.logged_in_user)})` : ''}</option>`).join('')}`;
    const co = company(slug);
    $('#contacts').innerHTML = ((co && co.contacts) || []).map((x) => `<option value="${e(x.name)}">${e([x.role, x.phone].filter(Boolean).join(' · '))}</option>`).join('');
    contactHint();
  };
  const contactHint = () => {
    const co = company(f.client.value);
    const x = co && (co.contacts || []).find((k) => k.name === f.contact.value);
    $('#contact-hint').innerHTML = x ? [x.phone && `${icon('phone', 13)} <a href="tel:${e(x.phone)}">${e(x.phone)}</a>`, x.email && `${icon('mail', 13)} <a href="mailto:${e(x.email)}">${e(x.email)}</a>`].filter(Boolean).join(' &nbsp; ') : '';
  };
  const slaHint = () => {
    const p = c.sla[f.priority.value];
    $('#sla-hint').textContent = `First reply within ${fmtDuration(p.response)}, fix within ${fmtDuration(p.resolve)}${c.business_hours.enabled && (p.calendar || (f.priority.value === 'P1' ? '24x7' : 'business')) === 'business' ? ' (business hours)' : ''}.`;
  };
  let submitted = false;
  const saveDraft = debounce(() => {
    if (submitted || !document.body.contains(f)) return;
    const d = Object.fromEntries(new FormData(f));
    try { sessionStorage.setItem(DRAFT, JSON.stringify(d)); } catch { /* ignore */ }
    const note = $('#draft-note');
    if (note) note.textContent = d.title || d.description ? 'Draft saved on this device' : '';
  }, 400);
  f.client.addEventListener('change', fillDevices);
  f.contact.addEventListener('input', contactHint);
  f.priority.addEventListener('change', slaHint);
  f.addEventListener('input', saveDraft);
  $$('[data-tpl]').forEach((b) => b.addEventListener('click', () => {
    const t = templates[Number(b.dataset.tpl)];
    if (t.title) f.title.value = t.title;
    if (t.type) f.type.value = t.type;
    if (t.priority) f.priority.value = t.priority;
    if (t.description) f.description.value = t.description;
    slaHint(); saveDraft();
    f.title.focus();
    f.title.setSelectionRange(f.title.value.length, f.title.value.length);
  }));
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    const prev = b.dataset.mode === 'preview';
    $$('[data-mode]').forEach((x) => x.classList.toggle('active', x === b));
    f.description.hidden = prev;
    $('#nt-preview').hidden = !prev;
    $('#nt-preview').innerHTML = md(f.description.value) || '<p class="muted">Nothing to preview yet.</p>';
  }));
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const data = Object.fromEntries(new FormData(f));
    const btn = ev.submitter || f.querySelector('[type=submit]');
    busy(btn, true, 'Creating…');
    submitted = true;
    try {
      const t = await S.B.createTicket(data);
      try { sessionStorage.removeItem(DRAFT); } catch { /* ignore */ }
      invalidate('tickets', 'comments');
      toast(`Ticket #${t.number} created`);
      location.hash = `#/tickets/${t.number}`;
    } catch (err) { submitted = false; busy(btn, false); toast(err.friendly || err.message, 'err'); }
  });
  fillDevices(); slaHint();
  if (!pre.title) f.title.focus();
}
