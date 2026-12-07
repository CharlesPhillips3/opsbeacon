// Ticket detail: timeline, reply + time logging, timer, resolve, editable details, SLA, contact + device cards.
import { S, load, cfg, me, isOpen, companies, company, companyName, techs, techLabel, invalidate, devStatus, getTimer, setTimer, timerMinutes } from '../store.js';
import {
  PRIORITIES, PRIORITY_NAMES, STATUSES, STATUS_NAMES, TYPES, slaState, parseTimeEntry, parseEvent, cleanCommentBody, isBot,
  timeEntryBody, fmtDuration, timeAgo,
} from '../model.js';
import { $, $$, e, md, icon, priorityPill, statusPill, typePill, slaChip, avatar, dot, toast, busy, modal, copyText, fmtDateTime, emptyState } from '../ui.js';
import { go } from '../app.js';

export async function render({ el, parts }) {
  const n = Number(parts[1]);
  const [{ ticket: t, comments }] = await Promise.all([S.B.getTicket(n), load('devices', 'tickets').catch(() => {})]);
  const c = cfg();
  const sla = slaState(t, c, comments);
  const entries = comments.map(parseTimeEntry).filter(Boolean);
  const total = entries.reduce((a, x) => a + x.minutes, 0);
  const co = company(t.client);
  const contact = co && (co.contacts || []).find((x) => x.name === t.contact);
  const dev = t.device && (S.cache.devices || []).find((d) => d.id === t.device);
  const related = (S.cache.tickets || []).filter((x) => x.number !== t.number && isOpen(x) && ((t.device && x.device === t.device) || (!t.device && t.client && x.client === t.client))).slice(0, 5);
  const timer = getTimer();
  const timing = timer && timer.ticket === t.number;
  const mine = t.assignees.includes(me());
  const open = isOpen(t);

  el.innerHTML = `
  <header class="page-head"><div style="min-width:0;flex:1">
    <p class="crumbs"><a href="#/tickets">Tickets</a> / #${t.number}</p>
    <div id="title-box"><h1>${e(t.title)} <button class="icon-btn" id="edit-title" title="Edit title" aria-label="Edit title">${icon('edit', 16)}</button></h1></div>
    <p class="sub">${priorityPill(t.priority)} ${statusPill(t.status)} ${typePill(t.type)} <span>· ${e(companyName(t.client))}</span>
      <span>· opened by ${e(/\[bot\]$/.test(t.author) ? 'the OpsBeacon monitor' : techLabel(t.author))} <span title="${e(fmtDateTime(t.created))}">${timeAgo(t.created)}</span></span></p></div>
    <div class="actions">
      ${open && !mine ? `<button class="btn" id="take">${icon('user', 16)} Assign to me</button>` : ''}
      ${open ? `<button class="btn" id="timer">${icon(timing ? 'stop' : 'play', 16)} ${timing ? `Stop timer (${timerMinutes(timer)}m)` : 'Start timer'}</button>` : ''}
      ${open ? `<button class="btn primary" id="resolve">${icon('check', 16)} Resolve</button>` : `<button class="btn" id="reopen">${icon('refresh', 16)} Reopen</button>`}
      <button class="icon-btn" id="more" title="More actions" aria-label="More actions">${icon('more')}</button>
    </div></header>
  <div class="split">
    <div>
      <div class="panel"><div class="panel-head"><h2>Description</h2><button class="btn small ghost" id="edit-desc">${icon('edit', 14)} Edit</button></div>
        <div id="desc"><div class="md">${md(t.description) || '<p class="muted">No description.</p>'}</div></div></div>
      <div class="panel"><h2>Timeline</h2>
        <ol class="timeline">${comments.map(renderComment).join('') || '<li class="muted">No updates yet — post the first one below.</li>'}</ol>
        <form id="reply" class="composer">
          <textarea name="body" rows="4" placeholder="Write an update, note or reply… (Markdown supported)"></textarea>
          <div class="composer-row">
            ${c.quick_replies.length ? `<select id="quick" aria-label="Insert quick reply"><option value="">Quick reply…</option>${c.quick_replies.map((q, i) => `<option value="${i}">${e(q.name)}</option>`).join('')}</select>` : ''}
            <label>${icon('clock', 15)} <input name="minutes" type="number" min="0" step="5" placeholder="min" aria-label="Minutes worked"></label>
            <label><input name="billable" type="checkbox" checked> Billable</label>
            ${timing ? `<button type="button" class="btn small" id="use-timer">${icon('timer', 14)} Use timer (${timerMinutes(timer)}m)</button>` : ''}
            <span class="grow"></span>
            <select name="then" aria-label="Then set status"><option value="">Keep status</option>${STATUSES.filter((s) => s !== t.status && s !== 'new').map((s) => `<option value="${s}">Then: ${STATUS_NAMES[s]}</option>`).join('')}</select>
            <button class="btn primary" type="submit">Post</button>
          </div>
        </form>
      </div>
    </div>
    <aside>
      <div class="panel"><h2>Details</h2>
        <form id="props" class="props">
          <label class="field">Status<select name="status">${STATUSES.map((s) => `<option value="${s}" ${s === t.status ? 'selected' : ''}>${STATUS_NAMES[s]}</option>`).join('')}</select></label>
          <label class="field">Priority<select name="priority">${PRIORITIES.map((p) => `<option value="${p}" ${p === t.priority ? 'selected' : ''}>${p} — ${PRIORITY_NAMES[p]}</option>`).join('')}</select></label>
          <label class="field">Owner<select name="assignee"><option value="">Unassigned</option>${[...new Set([...techs(), ...t.assignees, me()])].map((x) => `<option value="${e(x)}" ${t.assignees[0] === x ? 'selected' : ''}>${e(techLabel(x))}</option>`).join('')}</select></label>
          <label class="field">Type<select name="type">${TYPES.map((x) => `<option value="${x}" ${x === t.type ? 'selected' : ''}>${x[0].toUpperCase() + x.slice(1)}</option>`).join('')}</select></label>
          <label class="field">Client<select name="client"><option value="">—</option>${companies().map((x) => `<option value="${e(x.slug)}" ${x.slug === t.client ? 'selected' : ''}>${e(x.name)}</option>`).join('')}</select></label>
          <label class="field">Contact<input name="contact" list="tk-contacts" value="${e(t.contact || '')}"><datalist id="tk-contacts">${((co && co.contacts) || []).map((x) => `<option value="${e(x.name)}">`).join('')}</datalist></label>
          <label class="field">Device<select name="device"><option value="">None</option>${(S.cache.devices || []).filter((d) => !t.client || d.client === t.client || d.id === t.device).map((d) => `<option value="${e(d.id)}" ${d.id === t.device ? 'selected' : ''}>${e(d.id)}</option>`).join('')}</select></label>
          <button class="btn primary" type="submit" id="save-props" disabled>Save changes</button>
        </form></div>
      <div class="panel"><h2>SLA</h2>
        <div class="sla-box">
          <div><span class="muted small">First reply · target ${fmtDuration(sla.response.target)}</span>${slaChip(sla.response, 'Reply')}${sla.response.due && !sla.response.met ? `<span class="tiny muted">due ${fmtDateTime(new Date(sla.response.due).toISOString())}</span>` : ''}</div>
          <div><span class="muted small">Resolution · target ${fmtDuration(sla.resolve.target)}</span>${slaChip(sla.resolve, 'Fix')}
            <span class="tiny muted">${fmtDuration(sla.resolve.elapsed)} counted${sla.resolve.paused ? ' · paused while waiting' : ''}${sla.resolve.due ? ` · due ${fmtDateTime(new Date(sla.resolve.due).toISOString())}` : ''}</span></div>
          ${sla.response.calendar === 'business' ? '<span class="tiny muted">Counting business hours only.</span>' : ''}
        </div></div>
      <div class="panel"><div class="panel-head"><h2>Time logged</h2><span class="big" style="margin:0">${fmtDuration(total)}</span></div>
        ${entries.length ? `<ul class="plain small">${entries.map((x) => `<li>${avatar(x.tech, 20)} ${e(techLabel(x.tech))} · ${x.minutes}m ${x.billable ? '' : '<span class="muted">(non-billable)</span>'}<span class="grow"></span><span class="muted">${timeAgo(x.at)}</span></li>`).join('')}</ul>` : '<p class="muted small">No time logged yet.</p>'}</div>
      ${t.client ? `<div class="panel"><h2>Contact</h2>
        <p><a href="#/clients/${e(t.client)}"><b>${e(companyName(t.client))}</b></a>${co && co.plan ? ` <span class="badge-s">${e(co.plan)}</span>` : ''}</p>
        ${t.contact ? `<p>${icon('user', 14)} ${e(t.contact)}${contact && contact.role ? ` <span class="muted">· ${e(contact.role)}</span>` : ''}</p>` : ''}
        ${[(contact && contact.phone) || (co && co.phone), (contact && contact.email) || (co && co.email)].some(Boolean) ? `<p class="row">
          ${(contact && contact.phone) || (co && co.phone) ? `<a class="btn small" href="tel:${e((contact && contact.phone) || co.phone)}">${icon('phone', 14)} Call</a>` : ''}
          ${(contact && contact.email) || (co && co.email) ? `<a class="btn small" href="mailto:${e((contact && contact.email) || co.email)}?subject=${encodeURIComponent(`[#${t.number}] ${t.title}`)}">${icon('mail', 14)} Email</a>` : ''}</p>` : ''}
        ${co && co.notes ? `<p class="small muted">${e(co.notes)}</p>` : ''}</div>` : ''}
      ${t.device ? `<div class="panel"><h2>Device</h2>${dev ? `<a href="#/devices/${encodeURIComponent(dev.id)}" class="row">${dot(devStatus(dev))} <b>${e(dev.id)}</b></a>
        <p class="small muted">${e(dev.os || '')} · seen ${timeAgo(dev.last_seen)}${dev.logged_in_user ? ` · ${e(dev.logged_in_user)}` : ''}</p>
        <a class="btn small" href="#/devices/${encodeURIComponent(dev.id)}?tab=jobs">${icon('code', 14)} Run a script</a>` : `<p>${e(t.device)} <span class="muted small">(not reporting)</span></p>`}</div>` : ''}
      ${related.length ? `<div class="panel"><h2>Also open for this ${t.device ? 'device' : 'client'}</h2><div class="attn">${related.map((x) => `<a href="#/tickets/${x.number}">${priorityPill(x.priority)}<span class="t"><b>#${x.number} ${e(x.title)}</b><span>${e(STATUS_NAMES[x.status])}</span></span></a>`).join('')}</div></div>` : ''}
    </aside>
  </div>`;

  const after = async (msg, fn) => { try { await fn(); invalidate('tickets', 'comments'); toast(msg); go(location.hash); } catch (err) { toast(err.friendly || err.message, 'err'); } };

  // title + description editing
  $('#edit-title').addEventListener('click', () => {
    $('#title-box').innerHTML = `<form class="title-edit" id="title-form"><input name="title" value="${e(t.title)}" maxlength="200" aria-label="Title" required>
      <button class="btn primary small" type="submit">Save</button><button class="btn small" type="button" id="title-cancel">Cancel</button></form>`;
    const f = $('#title-form');
    f.title.focus(); f.title.select();
    $('#title-cancel').addEventListener('click', () => go(location.hash));
    f.addEventListener('submit', (ev) => { ev.preventDefault(); busy(ev.submitter, true); after('Title updated', () => S.B.updateTicket(t, { title: f.title.value.trim() })); });
  });
  $('#edit-desc').addEventListener('click', () => {
    $('#desc').innerHTML = `<form id="desc-form"><textarea name="d" rows="10">${e(t.description)}</textarea>
      <div class="form-actions"><button class="btn" type="button" id="desc-cancel">Cancel</button><button class="btn primary" type="submit">Save description</button></div></form>`;
    $('#desc-form').d.focus();
    $('#desc-cancel').addEventListener('click', () => go(location.hash));
    $('#desc-form').addEventListener('submit', (ev) => { ev.preventDefault(); busy(ev.submitter, true); after('Description saved', () => S.B.updateTicket(t, { description: $('#desc-form').d.value })); });
  });

  // header actions
  $('#take')?.addEventListener('click', (ev) => { busy(ev.currentTarget, true); after('Assigned to you', () => S.B.updateTicket(t, { assignees: [me()], ...(t.status === 'new' ? { status: 'in-progress' } : {}) })); });
  $('#timer')?.addEventListener('click', () => {
    const cur = getTimer();
    if (cur && cur.ticket === t.number) {
      setTimer(null);
      const f = $('#reply');
      f.minutes.value = timerMinutes(cur);
      f.body.focus();
      toast(`Timer stopped — ${timerMinutes(cur)} min added to your update`);
      $('#timer').innerHTML = `${icon('play', 16)} Start timer`;
      return;
    }
    const start = () => { setTimer({ ticket: t.number, title: t.title, start: Date.now() }); go(location.hash); toast('Timer started — it keeps running if you leave this page'); };
    if (cur) {
      modal({ title: 'Switch timer?', body: `<p>A timer is already running on #${cur.ticket} (${timerMinutes(cur)} min). Starting a new one discards it.</p>`,
        actions: [{ label: 'Cancel', value: null }, { label: `Open #${cur.ticket}`, value: 'open' }, { label: 'Start here', kind: 'primary', value: 'start' }] })
        .then((v) => { if (v === 'start') start(); if (v === 'open') location.hash = `#/tickets/${cur.ticket}`; });
    } else start();
  });
  $('#resolve')?.addEventListener('click', () => resolveDialog(t, after));
  $('#reopen')?.addEventListener('click', (ev) => { busy(ev.currentTarget, true); after('Ticket reopened', () => S.B.updateTicket(t, { status: 'in-progress' })); });
  $('#more').addEventListener('click', () => {
    modal({
      title: `Ticket #${t.number}`,
      body: `<div class="stack">
        ${t.url && t.url !== '#' ? `<a class="btn" href="${e(t.url)}" target="_blank" rel="noopener">${icon('external', 16)} Open on GitHub</a>` : ''}
        <button class="btn" data-act-copy>${icon('copy', 16)} Copy link to this ticket</button>
        <a class="btn" href="#/new?client=${e(t.client || '')}&device=${e(t.device || '')}" data-close>${icon('plus', 16)} New ticket for the same ${t.device ? 'device' : 'client'}</a>
        ${t.status !== 'closed' ? `<button class="btn danger" data-act-close>${icon('x', 16)} Close without resolving</button>` : ''}</div>`,
      actions: [],
      onOpen: (w) => {
        w.querySelector('[data-act-copy]').addEventListener('click', () => copyText(location.href, 'Link copied'));
        w.querySelector('[data-act-close]')?.addEventListener('click', () => { w.querySelector('[data-close]').click(); after('Ticket closed', () => S.B.updateTicket(t, { status: 'closed' })); });
      },
    });
  });

  // reply composer
  const reply = $('#reply');
  $('#quick')?.addEventListener('change', (ev) => {
    const q = c.quick_replies[Number(ev.target.value)];
    if (q) { reply.body.value = (reply.body.value ? reply.body.value.trimEnd() + '\n\n' : '') + q.text; reply.body.focus(); }
    ev.target.value = '';
  });
  $('#use-timer')?.addEventListener('click', () => { const cur = getTimer(); reply.minutes.value = timerMinutes(cur); setTimer(null); toast('Timer stopped'); $('#use-timer').remove(); });
  reply.body.addEventListener('keydown', (ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') reply.requestSubmit(); });
  reply.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = reply.body.value.trim();
    const minutes = Number(reply.minutes.value || 0);
    const then = reply.then.value;
    if (!text && !minutes && !then) return toast('Write an update or log some time first', 'err');
    const btn = reply.querySelector('[type=submit]');
    busy(btn, true, 'Posting…');
    await after(then === 'resolved' ? 'Update posted and ticket resolved' : 'Update posted', async () => {
      if (text || minutes) await S.B.addComment(t.number, minutes > 0 ? timeEntryBody(minutes, !!reply.billable.checked, me(), text) : text);
      const changes = {};
      if (then) changes.status = then;
      else if (t.status === 'new') changes.status = 'in-progress';
      if (!t.assignees.length && (text || minutes)) changes.assignees = [me()];
      if (Object.keys(changes).length) await S.B.updateTicket(t, changes);
    });
    busy(btn, false);
  });

  // details form
  const props = $('#props');
  const initial = JSON.stringify(Object.fromEntries(new FormData(props)));
  props.addEventListener('input', () => { $('#save-props').disabled = JSON.stringify(Object.fromEntries(new FormData(props))) === initial; });
  props.addEventListener('change', () => { $('#save-props').disabled = JSON.stringify(Object.fromEntries(new FormData(props))) === initial; });
  props.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(props));
    const changes = {};
    for (const k of ['status', 'priority', 'type']) if (f[k] !== t[k]) changes[k] = f[k];
    if ((f.client || null) !== t.client) changes.client = f.client || null;
    if ((f.contact || null) !== (t.contact || null)) changes.contact = f.contact || null;
    if ((f.device || null) !== (t.device || null)) changes.device = f.device || null;
    const a = f.assignee ? [f.assignee] : [];
    if (JSON.stringify(a) !== JSON.stringify(t.assignees)) changes.assignees = a;
    if (!Object.keys(changes).length) return;
    busy($('#save-props'), true, 'Saving…');
    after('Ticket updated', () => S.B.updateTicket(t, changes));
  });
}

function renderComment(cm) {
  const ev = parseEvent(cm);
  const te = parseTimeEntry(cm);
  const who = techLabel(cm.user?.login) || cm.user?.login;
  const when = `<span title="${e(fmtDateTime(cm.created_at))}" data-ts="${e(cm.created_at)}">${timeAgo(cm.created_at)}</span>`;
  if (ev) {
    const said = Object.entries(ev.changes || {}).map(([k, v]) => describeChange(k, v)).filter(Boolean);
    const note = cleanCommentBody(cm.body).split('\n').filter((l) => !/^\*\*(status|priority|type|client|assignees|device)\*\*:/.test(l.trim())).join('\n').trim();
    return `<li class="tl-event">${avatar(cm.user?.login, 22)}<div class="tl-body"><div class="tl-meta"><span><b>${e(who)}</b> ${said.length ? said.join(', ') : 'updated the ticket'}</span><span>· ${when}</span></div>
      ${note ? `<div class="md">${md(note)}</div>` : ''}</div></li>`;
  }
  return `<li class="${te ? 'tl-time' : isBot(cm.user) ? 'tl-bot' : ''}">${avatar(cm.user?.login)}<div class="tl-body">
    <div class="tl-meta"><b>${e(isBot(cm.user) ? 'OpsBeacon monitor' : who)}</b> · ${when}${te ? ` · ${icon('clock', 13)} ${te.minutes} min${te.billable ? '' : ' non-billable'}` : ''}</div>
    <div class="md">${md(cleanCommentBody(cm.body).replace(/^⏱ \*\*\d+ min\*\*( \(non-billable\))?( — )?/, ''))}</div></div></li>`;
}

function describeChange(k, v) {
  if (k === 'status') return `set status to <b>${e(STATUS_NAMES[v] || v)}</b>`;
  if (k === 'priority') return `set priority to <b>${e(v)}</b>`;
  if (k === 'type') return `changed the type to <b>${e(v)}</b>`;
  if (k === 'client') return v ? `moved it to <b>${e(companyName(v))}</b>` : 'cleared the client';
  if (k === 'device') return v ? `linked device <b>${e(v)}</b>` : 'unlinked the device';
  if (k === 'assignees') return (v || []).length ? `assigned it to <b>${e(v.map(techLabel).join(', '))}</b>` : 'unassigned it';
  return null;
}

function resolveDialog(t, after) {
  const timer = getTimer();
  const timing = timer && timer.ticket === t.number;
  const c = cfg();
  modal({
    title: `Resolve #${t.number}`,
    body: `<div class="stack">
      <label class="field">What fixed it?<textarea name="note" rows="4" placeholder="e.g. Replaced the toner and cleared the queue. Confirmed with Dana." autofocus></textarea></label>
      ${c.quick_replies.length ? `<select name="quick" aria-label="Insert quick reply"><option value="">Insert a quick reply…</option>${c.quick_replies.map((q, i) => `<option value="${i}">${e(q.name)}</option>`).join('')}</select>` : ''}
      <div class="row"><label class="field inline">${icon('clock', 15)} Time spent <input name="minutes" type="number" min="0" step="5" value="${timing ? timerMinutes(timer) : ''}" style="width:90px"> min</label>
        <label class="field inline"><input name="billable" type="checkbox" checked> Billable</label></div>
      <label class="field inline"><input name="close" type="checkbox"> Close it now (skip the “resolved — waiting for confirmation” step)</label>
      <p class="hint">Resolved tickets close automatically after ${c.auto_close_resolved_days || 3} days with no reply.</p></div>`,
    actions: [{ label: 'Cancel', value: null }, {
      label: 'Resolve ticket', kind: 'primary', onClick: async (w) => {
        const note = w.querySelector('[name=note]').value.trim();
        const minutes = Number(w.querySelector('[name=minutes]').value || 0);
        if (!note) { toast('Add a short note about the fix — future you will thank you', 'err'); return false; }
        const body = `**Resolution:** ${note}`;
        const status = w.querySelector('[name=close]').checked ? 'closed' : 'resolved';
        await after(status === 'closed' ? 'Ticket resolved and closed' : 'Ticket resolved', async () => {
          await S.B.addComment(t.number, minutes > 0 ? timeEntryBody(minutes, w.querySelector('[name=billable]').checked, me(), body) : body);
          await S.B.updateTicket(t, { status, ...(t.assignees.length ? {} : { assignees: [me()] }) });
          if (timing) setTimer(null);
        });
        return true;
      },
    }],
    onOpen: (w) => w.querySelector('[name=quick]')?.addEventListener('change', (ev) => {
      const q = c.quick_replies[Number(ev.target.value)];
      const ta = w.querySelector('[name=note]');
      if (q) ta.value = (ta.value ? ta.value + '\n\n' : '') + q.text;
      ev.target.value = '';
    }),
  });
}

