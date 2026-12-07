// Settings: everything in config.json, plus connection, data repo health/upgrade and appearance.
import { S, cfg, me, live, techLabel, setPref, invalidate } from '../store.js';
import { PRIORITIES, PRIORITY_NAMES, DEFAULT_THRESHOLDS, THRESHOLD_LABELS, fmtDuration, TYPES } from '../model.js';
import { tokenUrl, newRepoUrl, APP_VERSION, TEMPLATE_VERSION } from '../version.js';
import { $, $$, e, icon, toast, busy, confirmDialog, errText } from '../ui.js';
import { reconnect, go, applyTheme, renderBanner } from '../app.js';
import { setTimer } from '../store.js';

const SECTIONS = [
  ['connection', 'Connection', 'logout'], ['team', 'Team', 'user'], ['sla', 'SLA & hours', 'clock'], ['alerts', 'Alerts', 'alert'],
  ['monitoring', 'Monitoring', 'device'], ['replies', 'Replies & templates', 'mail'], ['repo', 'Data repo', 'layers'], ['appearance', 'Appearance', 'sun'],
];

export async function render({ el, params }) {
  const section = SECTIONS.some(([k]) => k === params.get('section')) ? params.get('section') : 'connection';
  el.innerHTML = `
  <header class="page-head"><div><h1>Settings</h1><p class="sub">${live() ? `Saved to <span class="mono">config.json</span> in ${e(S.B.repo)}` : 'Demo mode — changes last until you reload'}</p></div></header>
  <div class="tabs" role="tablist">${SECTIONS.map(([k, l, ic]) => `<a class="tab ${k === section ? 'active' : ''}" href="#/settings?section=${k}">${icon(ic, 15)} ${l}</a>`).join('')}</div>
  <div id="sec"></div>`;
  await ({ connection, team, sla, alerts, monitoring, replies, repo, appearance })[section]($('#sec'));
}

/** Save helper: run mutate on config, toast, re-render. */
async function save(btn, mutate, message, msg = 'Settings saved') {
  busy(btn, true, 'Saving…');
  try { await S.B.updateConfig(mutate, message); toast(live() ? msg : `${msg} (demo — not stored)`); invalidate(); go(location.hash); } catch (err) { busy(btn, false); toast(err.friendly || err.message, 'err'); }
}

// ---------------------------------------------------------------- connection
async function connection(box) {
  let conn = {};
  try { conn = { repo: localStorage.getItem('ob.repo') || sessionStorage.getItem('ob.repo') || '', remembered: !!localStorage.getItem('ob.token') }; } catch { /* ignore */ }
  const owner = (conn.repo || '').split('/')[0] || (live() ? me() : '');
  box.innerHTML = `<section class="grid-2">
    <form class="panel stack" id="conn"><h2>Connect your data repo</h2>
      <p class="small muted">Tickets and device data live in a <b>private</b> GitHub repo you own. New here? The <a href="#/setup">setup guide</a> walks you through it.</p>
      <label class="field">Data repo (owner/name)<input name="repo" value="${e(conn.repo || '')}" placeholder="CharlesPhillips3/opsbeacon-data" required pattern="[A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+" autocapitalize="off" spellcheck="false"></label>
      <label class="field">Access token<span class="row" style="flex-wrap:nowrap"><input name="token" type="password" placeholder="github_pat_…" required autocomplete="off" spellcheck="false" style="flex:1">
        <button type="button" class="btn small" id="show-tok">Show</button></span></label>
      <label class="field inline"><input type="checkbox" name="remember" ${conn.remembered || !conn.repo ? 'checked' : ''}> Remember on this device (otherwise it's forgotten when you close the tab)</label>
      <div class="row"><button class="btn primary" type="submit">Connect</button>
        <a class="btn" id="tok-link" target="_blank" rel="noopener" href="${e(tokenUrl('console', { owner }))}">${icon('external', 15)} Create a token</a></div>
      <p class="hint">The token is stored only in this browser and sent only to api.github.com. On GitHub, pick <b>Only select repositories → your data repo</b> when creating it.</p></form>
    <div class="panel stack"><h2>Right now</h2>
      ${live() ? `<dl class="kv"><dt>Mode</dt><dd><span class="badge live">LIVE</span></dd><dt>Repo</dt><dd class="mono">${e(S.B.repo)} ${S.B.repoInfo && !S.B.repoInfo.private ? '<span class="badge-s bad">PUBLIC</span>' : '<span class="badge-s ok">private</span>'}</dd>
        <dt>Signed in as</dt><dd>${e(me())}</dd><dt>Token</dt><dd>${conn.remembered ? 'remembered on this device' : 'this tab only'}</dd>
        ${S.B.rate ? `<dt>API left</dt><dd>${S.B.rate.remaining} / ${S.B.rate.limit} this hour</dd>` : ''}</dl>
        <div class="row"><button class="btn" id="disconnect">${icon('logout', 15)} Disconnect</button></div>`
        : `<p><span class="badge demo">DEMO</span> You're looking at sample data. Connect your own repo to start using OpsBeacon for real.</p>
        <div class="row"><a class="btn primary" href="#/setup">${icon('rocket', 15)} Start setup</a><a class="btn" target="_blank" rel="noopener" href="${e(newRepoUrl(owner))}">${icon('external', 15)} Create the private repo</a></div>`}
      ${S.connError ? `<div class="callout bad">Last connection attempt to <b>${e(S.connError.repo)}</b> failed: ${errText(S.connError.err)}</div>` : ''}
    </div></section>`;
  $('#show-tok').addEventListener('click', (ev) => { const i = $('#conn').token; i.type = i.type === 'password' ? 'text' : 'password'; ev.target.textContent = i.type === 'password' ? 'Show' : 'Hide'; });
  $('#conn').repo.addEventListener('input', (ev) => { $('#tok-link').href = tokenUrl('console', { owner: ev.target.value.split('/')[0] }); });
  $('#conn').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    busy(ev.submitter, true, 'Connecting…');
    try {
      const b = await reconnect({ repo: f.repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, ''), token: f.token.trim(), remember: !!f.remember });
      toast(`Connected to ${b.repo}`);
      location.hash = b.isSetUp ? '#/home' : '#/setup';
    } catch (err) {
      busy(ev.submitter, false);
      await reconnect({});
      toast(`Couldn't connect: ${err.friendly || err.message}`, 'err');
    }
  });
  $('#disconnect')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Disconnect?', message: 'The token is removed from this browser and the console switches to demo data. Nothing in your repo changes.', confirm: 'Disconnect' }))) return;
    await reconnect({}); toast('Disconnected'); location.hash = '#/home';
  });
}

// ---------------------------------------------------------------- team
async function team(box) {
  const c = cfg();
  const zones = (Intl.supportedValuesOf && Intl.supportedValuesOf('timeZone')) || [];
  box.innerHTML = `<form class="panel" id="f-team">
    <div class="form-grid"><label class="field">Your team / company name<input name="name" value="${e(c.name)}" placeholder="e.g. Acme IT"></label>
      <label class="field">Time zone<input name="timezone" value="${e(c.timezone)}" list="zones"><datalist id="zones">${zones.map((z) => `<option>${e(z)}</option>`).join('')}</datalist></label>
      <label class="field">Call a device offline after (minutes)<input name="offline" type="number" min="6" value="${c.offline_minutes}"><span class="hint">Agents check in every 5 minutes; 15 avoids false alarms.</span></label></div>
    <h3>Technicians</h3>
    <p class="small muted">People who work tickets. Use their <b>GitHub username</b> — they also need access to the data repo (repo Settings → Collaborators) to be assigned and get notifications.</p>
    <div id="techs">${c.technicians.map(techRow).join('')}</div>
    <button type="button" class="btn small" id="add-tech">${icon('plus', 14)} Add technician</button>
    <div class="form-actions"><button class="btn primary" type="submit">Save team</button></div></form>`;
  $('#add-tech').addEventListener('click', () => { $('#techs').insertAdjacentHTML('beforeend', techRow({})); $('#techs .repeat-row:last-child input').focus(); });
  $('#techs').addEventListener('click', (ev) => { if (ev.target.closest('.del')) ev.target.closest('.repeat-row').remove(); });
  $('#f-team').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const technicians = $$('#techs .repeat-row', f).map((r) => ({ login: r.querySelector('[name=login]').value.trim().replace(/^@/, ''), name: r.querySelector('[name=tname]').value.trim() })).filter((t) => t.login);
    save(ev.submitter, (cf) => { cf.name = f.name.value.trim() || 'OpsBeacon'; cf.timezone = f.timezone.value.trim() || cf.timezone; cf.offline_minutes = Math.max(6, Number(f.offline.value) || 15); cf.technicians = technicians; }, 'Update team settings');
  });
}
const techRow = (t) => `<div class="repeat-row two"><input name="login" value="${e(t.login || '')}" placeholder="GitHub username" aria-label="GitHub username" autocapitalize="off">
  <input name="tname" value="${e(t.name || '')}" placeholder="Display name (optional)" aria-label="Display name"><button type="button" class="icon-btn del" aria-label="Remove">${icon('trash', 16)}</button></div>`;

// ---------------------------------------------------------------- SLA & business hours
async function sla(box) {
  const c = cfg();
  const bh = c.business_hours;
  const zones = (Intl.supportedValuesOf && Intl.supportedValuesOf('timeZone')) || [];
  box.innerHTML = `<form class="panel" id="f-sla">
    <h2>Targets</h2>
    <div class="table-scroll"><table class="tbl"><thead><tr><th>Priority</th><th>First reply within (min)</th><th>Fix within (min)</th><th>Clock runs</th></tr></thead><tbody>
      ${PRIORITIES.map((p) => `<tr><td><b>${p}</b> ${PRIORITY_NAMES[p]}</td>
        <td><input type="number" min="1" name="${p}_response" value="${c.sla[p].response}" style="width:110px"> <span class="tiny muted" data-fmt="${p}_response">${fmtDuration(c.sla[p].response)}</span></td>
        <td><input type="number" min="1" name="${p}_resolve" value="${c.sla[p].resolve}" style="width:110px"> <span class="tiny muted" data-fmt="${p}_resolve">${fmtDuration(c.sla[p].resolve)}</span></td>
        <td><select name="${p}_calendar"><option value="24x7" ${(c.sla[p].calendar || (p === 'P1' ? '24x7' : 'business')) === '24x7' ? 'selected' : ''}>24×7</option><option value="business" ${(c.sla[p].calendar || (p === 'P1' ? '24x7' : 'business')) === 'business' ? 'selected' : ''}>Business hours</option></select></td></tr>`).join('')}
    </tbody></table></div>
    <h3>Pausing</h3>
    <label class="field inline"><input type="checkbox" name="pause" ${c.pause_statuses.includes('waiting') ? 'checked' : ''}> Pause the fix clock while a ticket is <b>Waiting</b> (on the client or a vendor)</label>
    <label class="field inline" style="margin-top:8px">Close resolved tickets after <input type="number" name="autoclose" min="0" value="${c.auto_close_resolved_days}" style="width:80px"> days with no reply (0 = never)</label>
    <h3>Business hours</h3>
    <label class="field inline"><input type="checkbox" name="bh" ${bh.enabled ? 'checked' : ''}> Only count business hours for priorities set to “Business hours”</label>
    <div id="bh-box" ${bh.enabled ? '' : 'hidden'} style="margin-top:10px">
      <div class="form-grid"><label class="field">Time zone<input name="tz" value="${e(bh.timezone)}" list="zones2"><datalist id="zones2">${zones.map((z) => `<option>${e(z)}</option>`).join('')}</datalist></label>
        <div class="row"><label class="field">Opens<input type="time" name="start" value="${e(bh.start)}"></label><label class="field">Closes<input type="time" name="end" value="${e(bh.end)}"></label></div></div>
      <p class="field" style="margin-top:10px">Open days</p>
      <div class="days">${['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => `<label><input type="checkbox" name="day" value="${d}" ${bh.days.includes(d) ? 'checked' : ''}> ${d[0].toUpperCase() + d.slice(1)}</label>`).join('')}</div>
      <label class="field" style="margin-top:12px">Holidays (one date per line, YYYY-MM-DD)<textarea name="holidays" rows="4" placeholder="2026-12-25">${e(bh.holidays.join('\n'))}</textarea></label>
    </div>
    <div class="form-actions"><button class="btn primary" type="submit">Save SLA settings</button></div></form>`;
  const f = $('#f-sla');
  f.bh.addEventListener('change', () => { $('#bh-box').hidden = !f.bh.checked; });
  f.addEventListener('input', (ev) => { const s = f.querySelector(`[data-fmt="${ev.target.name}"]`); if (s) s.textContent = fmtDuration(Number(ev.target.value)); });
  f.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const days = $$('[name=day]:checked', f).map((i) => i.value);
    const holidays = f.holidays.value.split(/\s+/).map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
    if (f.bh.checked && !days.length) return toast('Pick at least one open day', 'err');
    if (f.bh.checked && f.end.value <= f.start.value) return toast('Closing time must be after opening time', 'err');
    save(ev.submitter, (cf) => {
      for (const p of PRIORITIES) cf.sla[p] = { response: Number(f[`${p}_response`].value) || cf.sla[p].response, resolve: Number(f[`${p}_resolve`].value) || cf.sla[p].resolve, calendar: f[`${p}_calendar`].value };
      cf.pause_statuses = f.pause.checked ? ['waiting'] : [];
      cf.auto_close_resolved_days = Math.max(0, Number(f.autoclose.value) || 0);
      cf.business_hours = { enabled: f.bh.checked, timezone: f.tz.value.trim() || cf.timezone, days, start: f.start.value || '08:00', end: f.end.value || '17:00', holidays };
    }, 'Update SLA settings', 'SLA settings saved');
  });
}

// ---------------------------------------------------------------- alerts
async function alerts(box) {
  const c = cfg();
  const a = c.alerts;
  const people = [...new Set([...c.technicians.map((t) => t.login), me()].filter(Boolean))];
  box.innerHTML = `<form class="panel" id="f-alerts">
    <h2>When a device raises an alert</h2>
    <div class="form-grid">
      <label class="field">Critical alerts become<select name="crit">${PRIORITIES.map((p) => `<option ${a.priority.critical === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      <label class="field">Warnings become<select name="warn">${PRIORITIES.map((p) => `<option ${a.priority.warning === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      <label class="field">Assign new alert tickets to<select name="assign"><option value="">Nobody (team queue)</option>${people.map((p) => `<option value="${e(p)}" ${a.assign_to === p ? 'selected' : ''}>${e(techLabel(p))}</option>`).join('')}</select></label>
      <label class="field">Reopen a closed alert ticket if it comes back within (hours)<input type="number" name="reopen" min="0" value="${a.reopen_window_hours}"><span class="hint">Stops “flapping” alerts from creating a new ticket every time. 0 = always new.</span></label>
    </div>
    <h3>${icon('phone', 15)} Phone notifications</h3>
    <p class="small muted">The monitor @mentions these people on new alert tickets. GitHub then notifies them by email and as a push notification in the <b>GitHub mobile app</b> (turn on notifications for “Mentions” there).</p>
    <div class="days">${people.map((p) => `<label><input type="checkbox" name="mention" value="${e(p)}" ${(a.mention || []).includes(p) ? 'checked' : ''}> ${e(techLabel(p))}</label>`).join('') || '<span class="muted small">Add technicians under Team first.</span>'}</div>
    <p class="field" style="margin-top:10px">Mention them for</p>
    <div class="days"><label><input type="checkbox" name="on" value="critical" ${(a.mention_on || []).includes('critical') ? 'checked' : ''}> Critical alerts</label><label><input type="checkbox" name="on" value="warning" ${(a.mention_on || []).includes('warning') ? 'checked' : ''}> Warnings</label></div>
    <h3>When the problem goes away</h3>
    <label class="field inline"><input type="checkbox" name="autoclose" ${a.auto_close ? 'checked' : ''}> Close the alert ticket automatically (only if nobody has picked it up — otherwise it gets a note)</label>
    <div class="form-actions"><button class="btn primary" type="submit">Save alert settings</button></div></form>`;
  $('#f-alerts').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    save(ev.submitter, (cf) => {
      cf.alerts = { ...cf.alerts, priority: { critical: f.crit.value, warning: f.warn.value }, assign_to: f.assign.value || null,
        reopen_window_hours: Math.max(0, Number(f.reopen.value) || 0), mention: $$('[name=mention]:checked', f).map((i) => i.value),
        mention_on: $$('[name=on]:checked', f).map((i) => i.value), auto_close: f.autoclose.checked };
    }, 'Update alert settings', 'Alert settings saved');
  });
}

// ---------------------------------------------------------------- monitoring defaults
async function monitoring(box) {
  const c = cfg();
  box.innerHTML = `<form class="panel" id="f-mon"><div class="panel-head"><h2>Defaults for every device</h2><span class="small muted">Override per client (client page) or per device (device → Settings)</span></div>
    <div class="form-grid">${Object.keys(DEFAULT_THRESHOLDS).map((k) => `<label class="field">${THRESHOLD_LABELS[k][0]}${THRESHOLD_LABELS[k][1] ? ` (${THRESHOLD_LABELS[k][1]})` : ''}
      <input type="number" min="0" name="th_${k}" value="${c.policy.thresholds[k] ?? ''}" placeholder="${DEFAULT_THRESHOLDS[k]}"></label>`).join('')}</div>
    <h3>Services watched on every device</h3>
    <div class="form-grid"><label class="field">Windows<input name="svc_windows" value="${e((c.policy.watch_services.windows || []).join(', '))}"><span class="hint">Service names, e.g. Spooler, WinDefend</span></label>
      <label class="field">Linux / Pi<input name="svc_linux" value="${e((c.policy.watch_services.linux || []).join(', '))}"><span class="hint">systemd units, e.g. ssh, cron</span></label></div>
    <div class="form-actions"><span class="hint grow">Agents read this on every check-in — no need to touch the devices.</span><button class="btn primary" type="submit">Save monitoring defaults</button></div></form>`;
  $('#f-mon').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const th = {};
    for (const k of Object.keys(DEFAULT_THRESHOLDS)) { const v = f[`th_${k}`].value; if (v !== '') th[k] = Number(v); }
    const list = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
    save(ev.submitter, (cf) => { cf.policy.thresholds = th; cf.policy.watch_services = { windows: list(f.svc_windows.value), linux: list(f.svc_linux.value) }; }, 'Update monitoring defaults');
  });
}

// ---------------------------------------------------------------- quick replies + templates
async function replies(box) {
  const c = cfg();
  box.innerHTML = `<form class="panel" id="f-rep"><h2>Quick replies</h2><p class="small muted">Canned text you can drop into a ticket update in one tap.</p>
    <div id="qr">${c.quick_replies.map(qrRow).join('')}</div><button type="button" class="btn small" id="add-qr">${icon('plus', 14)} Add quick reply</button>
    <h2 style="margin-top:22px">Ticket templates</h2><p class="small muted">Pre-filled tickets for things you do often (new hire, offboarding, planned change…).</p>
    <div id="tpl">${c.ticket_templates.map(tplRow).join('')}</div><button type="button" class="btn small" id="add-tpl">${icon('plus', 14)} Add template</button>
    <div class="form-actions"><button class="btn primary" type="submit">Save replies &amp; templates</button></div></form>`;
  $('#add-qr').addEventListener('click', () => $('#qr').insertAdjacentHTML('beforeend', qrRow({})));
  $('#add-tpl').addEventListener('click', () => $('#tpl').insertAdjacentHTML('beforeend', tplRow({})));
  box.addEventListener('click', (ev) => { if (ev.target.closest('.del')) ev.target.closest('.rep').remove(); });
  $('#f-rep').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const qr = $$('#qr .rep').map((r) => ({ name: r.querySelector('[name=n]').value.trim(), text: r.querySelector('[name=t]').value.trim() })).filter((x) => x.name && x.text);
    const tpl = $$('#tpl .rep').map((r) => ({ name: r.querySelector('[name=n]').value.trim(), title: r.querySelector('[name=ti]').value, type: r.querySelector('[name=ty]').value, priority: r.querySelector('[name=pr]').value, description: r.querySelector('[name=d]').value })).filter((x) => x.name);
    save(ev.submitter, (cf) => { cf.quick_replies = qr; cf.ticket_templates = tpl; }, 'Update quick replies and templates');
  });
}
const qrRow = (q) => `<div class="rep panel" style="padding:10px;margin-bottom:8px"><div class="row" style="flex-wrap:nowrap"><input name="n" value="${e(q.name || '')}" placeholder="Name" style="flex:1" aria-label="Quick reply name">
  <button type="button" class="icon-btn del" aria-label="Remove">${icon('trash', 16)}</button></div><textarea name="t" rows="2" placeholder="Text" style="margin-top:6px" aria-label="Quick reply text">${e(q.text || '')}</textarea></div>`;
const tplRow = (t) => `<div class="rep panel" style="padding:10px;margin-bottom:8px"><div class="form-grid">
  <label class="field">Template name<input name="n" value="${e(t.name || '')}"></label><label class="field">Ticket title starts with<input name="ti" value="${e(t.title || '')}"></label>
  <label class="field">Type<select name="ty">${TYPES.filter((x) => x !== 'alert').map((x) => `<option ${t.type === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
  <label class="field">Priority<select name="pr">${PRIORITIES.map((p) => `<option ${t.priority === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
  <label class="field span2">Description<textarea name="d" rows="4">${e(t.description || '')}</textarea></label></div>
  <div class="row" style="justify-content:flex-end"><button type="button" class="btn small danger del">${icon('trash', 14)} Remove template</button></div></div>`;

// ---------------------------------------------------------------- data repo health
async function repo(box) {
  box.innerHTML = '<div class="panel"><div class="loading"><span class="spinner"></span> Checking your data repo…</div></div>';
  let health = [];
  let st = null;
  let mon = null;
  try { [health, st, mon] = await Promise.all([S.B.health(), S.B.repoStatus(), S.B.monitorStatus()]); } catch (err) { box.innerHTML = `<div class="callout bad">${errText(err)}</div>`; return; }
  box.innerHTML = `<section class="grid-2">
    <div class="panel"><h2>Health check</h2><ul class="checklist">${health.map((h) => `<li><span class="check ${h.ok ? 'done' : ''}" style="${h.ok ? '' : 'border-color:var(--bad);color:var(--bad)'}">${icon(h.ok ? 'check' : 'x', 14)}</span>
      <div class="grow"><b>${e(h.name)}</b><div class="small muted">${e(h.detail || '')}</div>${h.fix ? `<div class="small warn-text">${e(h.fix)}</div>` : ''}</div></li>`).join('')}</ul></div>
    <div class="panel stack"><h2>Alert monitor</h2>
      <p class="small muted">A GitHub Actions workflow in your data repo turns device alerts into tickets, closes them when fixed and flags SLA breaches. It runs every 30 minutes.</p>
      ${mon && mon.state === 'ok' ? `<p>Last run <b>${new Date(mon.at).toLocaleString()}</b> — ${e(mon.conclusion || mon.status)}${mon.url && mon.url !== '#' ? ` · <a href="${e(mon.url)}" target="_blank" rel="noopener">details</a>` : ''}</p>` : ''}
      <div class="row"><button class="btn" id="run-mon">${icon('play', 15)} Run monitor now</button></div>
      <h2 style="margin-top:10px">Template</h2>
      ${st.upToDate ? `<p class="ok-text">${icon('check', 15)} Your data repo has everything this version of OpsBeacon (v${APP_VERSION}) needs.</p>`
        : `<p>${st.empty ? 'The repo is empty.' : `${st.missing.length} file(s) missing, ${st.outdated.length} system file(s) out of date, ${st.labelsMissing.length} label(s) missing.`}</p>
           <p class="small muted">Setting up adds the alert monitor, starter scripts, knowledge base and ticket labels. It never overwrites your settings, scripts or articles.</p>`}
      <div class="row"><button class="btn ${st.upToDate ? '' : 'primary'}" id="setup">${icon('upload', 15)} ${st.upToDate ? 'Re-check / repair' : st.empty ? 'Set up data repo' : 'Update data repo'}</button></div>
      <ul class="progress-log" id="log"></ul></div></section>`;
  $('#run-mon').addEventListener('click', async (ev) => {
    busy(ev.currentTarget, true, 'Starting…');
    try { await S.B.runMonitor(); toast('Monitor started — it takes about a minute'); } catch (err) { toast(err.friendly || err.message, 'err'); }
    busy(ev.currentTarget, false);
  });
  $('#setup').addEventListener('click', async (ev) => {
    busy(ev.currentTarget, true, 'Working…');
    const log = $('#log');
    try {
      await S.B.setupRepo((step) => log.insertAdjacentHTML('beforeend', `<li>${icon('check', 14)} ${e(step)}</li>`));
      toast('Data repo is up to date'); renderBanner(); invalidate(); setTimeout(() => go(location.hash), 600);
    } catch (err) { busy(ev.currentTarget, false); log.insertAdjacentHTML('beforeend', `<li class="bad-text">${icon('x', 14)} ${errText(err)}</li>`); }
  });
}

// ---------------------------------------------------------------- appearance
async function appearance(box) {
  let t = 'auto';
  try { t = localStorage.getItem('ob.theme') || 'auto'; } catch { /* ignore */ }
  box.innerHTML = `<div class="panel stack"><h2>Theme</h2>
    <div class="chips">${[['auto', 'Match my device'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => `<button class="chip ${t === k ? 'active' : ''}" data-theme-set="${k}">${icon(k === 'auto' ? 'auto' : k === 'light' ? 'sun' : 'moon', 15)} ${l}</button>`).join('')}</div>
    <h2 style="margin-top:14px">This device</h2>
    <div class="row"><button class="btn" id="tips">Show the getting-started list</button><button class="btn" id="timer-clear">Clear a stuck work timer</button></div>
    <p class="small muted">Install OpsBeacon like an app: on iPhone tap <b>Share → Add to Home Screen</b>; on Android/Chrome/Edge use <b>Install app</b> in the browser menu.</p>
    <p class="small muted">OpsBeacon v${APP_VERSION} · data template v${TEMPLATE_VERSION}</p></div>`;
  $$('[data-theme-set]').forEach((b) => b.addEventListener('click', () => { applyTheme(b.dataset.themeSet); $$('[data-theme-set]').forEach((x) => x.classList.toggle('active', x === b)); }));
  $('#tips').addEventListener('click', () => { setPref('hideChecklist', false); toast('The checklist is back on the Home page'); });
  $('#timer-clear').addEventListener('click', () => { setTimer(null); toast('Timer cleared'); });
}

