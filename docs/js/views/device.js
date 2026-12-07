// Device detail: overview, inventory, scripts/jobs, settings (policy, probes, maintenance), tickets.
import { S, load, cfg, live, isOpen, companyName, devStatus, devAlerts, devMeta, agentOutdated, invalidate } from '../store.js';
import { effectivePolicy, diskForecast, inMaintenance, THRESHOLD_LABELS, DEFAULT_THRESHOLDS, timeAgo, fmtDuration, STATUS_NAMES } from '../model.js';
import { AGENT_VERSION } from '../version.js';
import { $, $$, e, icon, dot, meter, sparkline, badge, toast, busy, confirmDialog, emptyState, bindTabs, fmtBytesGB, fmtUptime, fmtDateTime, fmtDate, priorityPill, statusPill, debounce } from '../ui.js';
import { runScriptDialog, maintenanceDialog, endMaintenance, retireDevices } from './devices.js';
import { go } from '../app.js';

export async function render({ el, parts, params }) {
  const id = parts[1];
  const [d] = await Promise.all([S.B.getDevice(id), load('tickets', 'comments').catch(() => {})]);
  if (!d) {
    el.innerHTML = emptyState({ ic: 'device', title: `No device called ${id}`, text: 'It may have been deleted, or it hasn\'t checked in yet.', action: '<a class="btn" href="#/devices">Back to devices</a>' });
    return;
  }
  const c = cfg();
  const meta = devMeta(d.id);
  const st = devStatus(d);
  const maint = inMaintenance(meta);
  const alerts = devAlerts(d);
  const win = d.platform === 'windows';
  const related = (S.cache.tickets || []).filter((t) => t.device === d.id).sort((a, b) => (isOpen(b) - isOpen(a)) || b.number - a.number);
  const openRel = related.filter(isOpen).length;
  const tab = params.get('tab') || 'overview';

  el.innerHTML = `
  <header class="page-head"><div style="min-width:0">
    <p class="crumbs"><a href="#/devices">Devices</a> / ${e(d.id)}</p>
    <h1 class="row">${dot(st)} ${e(d.id)} ${maint ? badge(`${icon('wrench', 12)} maintenance`, 'info') : ''}${st === 'retired' ? badge('retired') : ''}</h1>
    <p class="sub"><a href="#/clients/${e(d.client || '')}">${e(companyName(d.client))}</a><span>· ${win ? '⊞' : '🐧'} ${e(d.os || '')}</span><span>· ${e(d.model || '')}</span>
      <span>· agent ${e(d.agent_version || '?')}</span>${agentOutdated(d) ? badge(`update to ${AGENT_VERSION}`, 'warn') : ''}</p></div>
    <div class="actions"><a class="btn" href="#/new?device=${encodeURIComponent(d.id)}&client=${e(d.client || '')}">${icon('plus', 16)} Ticket</a>
      <button class="btn primary" id="run">${icon('code', 16)} Run script</button></div></header>
  ${maint ? `<div class="banner">${icon('wrench')}<span class="grow">Maintenance mode until <b>${fmtDateTime(meta.maintenance_until)}</b>${meta.maintenance_note ? ` — ${e(meta.maintenance_note)}` : ''}. No new alert tickets until then.</span><button class="btn small" id="end-maint">End now</button></div>` : ''}
  ${alerts.length ? `<div class="alert-strip">${alerts.map((a) => `<div class="alert-item ${a.suppressed ? 'suppressed' : a.severity}">${dot(a.severity === 'critical' ? 'critical' : 'warning')} <span class="grow">${e(a.message)}</span>${a.suppressed ? '<span class="tiny">muted (maintenance)</span>' : ''}</div>`).join('')}</div>` : ''}
  <div class="tabs" role="tablist">
    <button class="tab" data-tab="overview">${icon('chart', 15)} Overview</button>
    <button class="tab" data-tab="inventory">${icon('layers', 15)} Inventory</button>
    <button class="tab" data-tab="jobs">${icon('code', 15)} Scripts</button>
    <button class="tab" data-tab="settings">${icon('gear', 15)} Settings</button>
    <button class="tab" data-tab="tickets">${icon('ticket', 15)} Tickets${openRel ? ` <span class="badge-s warn">${openRel}</span>` : ''}</button>
  </div>
  <div data-panel="overview">${overview(d, meta)}</div>
  <div data-panel="inventory" hidden><div class="loading"><span class="spinner"></span> Loading inventory…</div></div>
  <div data-panel="jobs" hidden></div>
  <div data-panel="settings" hidden>${settingsPanel(d, meta, c)}</div>
  <div data-panel="tickets" hidden>${ticketsPanel(d, related)}</div>`;

  const loaded = {};
  const show = bindTabs(el, (name) => {
    history.replaceState(null, '', `#/devices/${encodeURIComponent(d.id)}${name === 'overview' ? '' : `?tab=${name}`}`);
    if (name === 'inventory' && !loaded.inv) { loaded.inv = true; inventory(d); }
    if (name === 'jobs' && !loaded.jobs) { loaded.jobs = true; jobs(d); }
  });
  show(['overview', 'inventory', 'jobs', 'settings', 'tickets'].includes(tab) ? tab : 'overview');
  $('#run').addEventListener('click', () => runScriptDialog([d]).then((s) => { if (s) { loaded.jobs = false; show('jobs'); } }));
  $('#end-maint')?.addEventListener('click', async (ev) => { busy(ev.currentTarget, true); await endMaintenance([d.id]); go(location.hash); });
  bindSettings(d, meta, c, () => { loaded.jobs = false; show('jobs'); });
}

function overview(d, meta) {
  const off = ['offline', 'retired'].includes(devStatus(d));
  const hist = d.history || [];
  const win = d.platform === 'windows';
  const sec = d.security || {};
  const updates = d.updates || {};
  const disks = (d.disks || []).map((x) => {
    const fc = diskForecast(d.disk_trend || [], x.mount);
    return `<div class="disk"><div class="disk-top"><b class="mono">${e(x.mount)}</b>${x.label ? `<span class="muted small">${e(x.label)}</span>` : ''}
      <span class="muted small grow">${e(x.fs || '')} · ${fmtBytesGB(x.used_gb)} of ${fmtBytesGB(x.total_gb)} used · ${fmtBytesGB(x.free_gb ?? (x.total_gb - x.used_gb))} free</span>
      ${fc ? `<span class="badge-s ${fc.days < 30 ? 'bad' : fc.days < 90 ? 'warn' : ''}" title="Growing about ${fc.perDay.toFixed(2)}% a day over the last 30 days">full in ~${fc.days} days</span>` : ''}</div>
      ${meter(x.percent, { warn: 85, crit: 92, label: x.mount })}</div>`;
  }).join('');
  const health = [];
  for (const r of d.raid || []) health.push(`<li>${dot(r.degraded ? 'critical' : r.state && /resync|recover/.test(r.state) ? 'warning' : 'online')} <b class="mono">${e(r.name)}</b> ${e(r.level || '')} ${e(r.status || '')} <span class="muted small">${e(r.state || '')} · ${e((r.members || []).join(', '))}</span></li>`);
  for (const h of d.disk_health || []) health.push(`<li>${dot(h.health === 'Healthy' ? 'online' : 'critical')} ${e(h.name)} <span class="muted small">${e(h.media || '')} · ${e(h.health || '?')}</span></li>`);
  if (d.power) health.push(`<li>${dot(d.power.under_voltage || d.power.throttled_now ? 'warning' : 'online')} Power ${d.power.under_voltage ? '<b class="warn-text">under-voltage</b> — check the power supply' : d.power.throttled_now ? '<b class="warn-text">throttled</b>' : 'OK'} <span class="muted small mono">${e(d.power.throttled || '')}</span></li>`);
  return `
  <section class="kpis">
    <div class="kpi"><span class="kpi-label">Status</span><span class="kpi-val cap" style="font-size:22px">${e(devStatus(d))}</span><span class="kpi-sub">checked in ${timeAgo(d.last_seen)}</span></div>
    <div class="kpi"><span class="kpi-label">Uptime</span><span class="kpi-val" style="font-size:22px">${off ? '—' : fmtUptime(d.uptime_sec)}</span><span class="kpi-sub">since ${fmtDate(d.boot_time)}</span></div>
    <div class="kpi ${updates.pending ? 'warn' : 'ok'}"><span class="kpi-label">Updates</span><span class="kpi-val" style="font-size:22px">${updates.pending ?? '—'}<small> pending</small></span><span class="kpi-sub">${d.reboot_required ? '<span class="warn-text">reboot required</span>' : 'no reboot pending'}</span></div>
    ${win ? `<div class="kpi ${sec.av_enabled === false ? 'bad' : 'ok'}"><span class="kpi-label">${icon('shield', 15)} Security</span><span class="kpi-val" style="font-size:22px">${sec.av_enabled === false ? '<span class="bad-text">AV off</span>' : 'Protected'}</span>
        <span class="kpi-sub">Firewall ${sec.firewall_enabled === false ? '<b class="bad-text">off</b>' : 'on'} · BitLocker ${e(sec.bitlocker || '?')}${sec.av_signature_age_days != null ? ` · definitions ${sec.av_signature_age_days}d old` : ''}</span></div>`
      : `<div class="kpi"><span class="kpi-label">Temperature</span><span class="kpi-val" style="font-size:22px">${d.temperature_c != null ? Math.round(d.temperature_c) + '°C' : '—'}</span><span class="kpi-sub">${d.power ? (d.power.under_voltage ? '<span class="warn-text">under-voltage!</span>' : 'power OK') : (d.cpu?.load ? `load ${d.cpu.load.join(' / ')}` : '')}</span></div>`}
  </section>
  <section class="grid-2">
    <div class="panel"><h2>CPU <span class="muted">${off ? '' : Math.round(d.cpu?.percent ?? 0) + '% now ·'} ${e(d.cpu?.model || '')} · ${d.cpu?.cores || '?'} cores</span></h2>${sparkline(hist.map((x) => x.cpu), { label: 'CPU last 4 hours' })}<div class="axis"><span>4 h ago</span><span>now</span></div></div>
    <div class="panel"><h2>Memory <span class="muted">${off ? '' : Math.round(d.memory?.percent ?? 0) + '% of'} ${Math.round((d.memory?.total_mb || 0) / 1024)} GB</span></h2>${sparkline(hist.map((x) => x.mem), { color: 'var(--violet)', label: 'Memory last 4 hours' })}<div class="axis"><span>4 h ago</span><span>now</span></div></div>
  </section>
  <section class="grid-2">
    <div class="panel"><h2>Storage</h2>${disks || '<p class="muted">No disks reported.</p>'}${health.length ? `<h3>Health</h3><ul class="plain">${health.join('')}</ul>` : ''}</div>
    <div class="panel"><h2>Network &amp; services</h2>
      <dl class="kv"><dt>IP</dt><dd class="mono">${e((d.network?.ips || []).join(', ') || '—')}</dd><dt>Hostname</dt><dd>${e(d.hostname || '')}</dd>
        ${d.logged_in_user ? `<dt>Signed in</dt><dd>${e(d.logged_in_user)}</dd>` : ''}${meta.location ? `<dt>Location</dt><dd>${e(meta.location)}</dd>` : ''}${d.serial ? `<dt>Serial</dt><dd class="mono">${e(d.serial)}</dd>` : ''}</dl>
      ${(d.probes || []).length ? `<h3>${icon('wifi', 15)} Network checks</h3><ul class="plain">${d.probes.map((p) => `<li>${dot(p.ok ? 'online' : 'critical')} <b>${e(p.name)}</b> <span class="mono small muted">${e(p.target)}</span>
        <span class="grow"></span><span class="small ${p.ok ? 'muted' : 'bad-text'}">${p.ok ? (p.latency_ms != null ? `${p.latency_ms} ms` : 'up') : `down${p.fails ? ` ×${p.fails}` : ''}`}</span></li>`).join('')}</ul>` : ''}
      <h3>Watched services</h3><ul class="plain">${(d.services || []).map((s) => `<li>${dot(/running|active/.test(s.status) ? 'online' : 'critical')} <span class="mono">${e(s.name)}</span> <span class="muted small">${e(s.status)}</span></li>`).join('') || '<li class="muted">None — add some under Settings.</li>'}</ul></div>
  </section>
  ${(updates.titles || []).length ? `<div class="panel"><details><summary><b>${updates.titles.length} pending update${updates.titles.length === 1 ? '' : 's'}</b> <span class="muted small">checked ${timeAgo(updates.checked_at)}</span></summary>
    <ul class="plain small" style="margin-top:8px">${updates.titles.map((x) => `<li>${icon('download', 13)} ${e(x)}</li>`).join('')}</ul>
    <p class="small muted">Install them with <b>${d.platform === 'windows' ? 'install-windows-updates.ps1' : 'apt-upgrade.sh'}</b> from the Scripts tab.</p></details></div>` : ''}`;
}

async function inventory(d) {
  const box = $('[data-panel="inventory"]');
  let inv;
  try { inv = await S.B.getInventory(d.id); } catch (err) { box.innerHTML = `<div class="callout bad">${e(err.friendly || err.message)}</div>`; return; }
  if (!inv) { box.innerHTML = emptyState({ ic: 'layers', title: 'No inventory yet', text: `Agents ${d.agent_version && d.agent_version >= '2' ? 'send' : 'from version 2.0 send'} a hardware and software inventory once a day.${agentOutdated(d) ? ' Update this agent to get it.' : ''}` }); return; }
  const hw = inv.hardware || {};
  box.innerHTML = `<section class="grid-2">
    <div class="panel"><h2>Hardware</h2><dl class="kv">
      <dt>Make / model</dt><dd>${e([hw.manufacturer, hw.model].filter(Boolean).join(' '))}</dd><dt>Serial</dt><dd class="mono">${e(hw.serial || '—')}</dd>
      <dt>CPU</dt><dd>${e(hw.cpu || '')} (${hw.cores || '?'} cores)</dd><dt>Memory</dt><dd>${hw.memory_gb || '?'} GB</dd><dt>BIOS / firmware</dt><dd>${e(hw.bios || '—')}</dd>
      ${(hw.disks || []).map((x) => `<dt>Disk ${e(x.name)}</dt><dd>${e(x.model || '')} · ${fmtBytesGB(x.size_gb)}${x.type ? ' · ' + e(x.type) : ''}${x.health ? ' · ' + e(x.health) : ''}</dd>`).join('')}
      ${(hw.nics || []).map((n) => `<dt>${e(n.name)}</dt><dd class="mono small">${e(n.mac || '')} ${e((n.ips || []).join(', '))}</dd>`).join('')}</dl></div>
    <div class="panel"><h2>Operating system</h2><dl class="kv"><dt>Name</dt><dd>${e(inv.os?.name || d.os)}</dd><dt>Version</dt><dd>${e(inv.os?.version || '—')}</dd>
      ${inv.os?.kernel ? `<dt>Kernel</dt><dd class="mono small">${e(inv.os.kernel)}</dd>` : ''}<dt>Installed</dt><dd>${e(inv.os?.install_date || '—')}</dd>
      <dt>Inventory taken</dt><dd>${fmtDateTime(inv.collected_at)}</dd></dl></div></section>
  <div class="panel"><div class="panel-head"><h2>${d.platform === 'windows' ? 'Installed software' : 'Manually installed packages'} · ${inv.software_count ?? (inv.software || []).length}</h2>
    <input type="search" id="sw-q" placeholder="Filter…" style="max-width:220px" aria-label="Filter software"></div>
    <div class="sw-list table-scroll"><table class="tbl compact"><thead><tr><th>Name</th><th>Version</th><th class="hide-sm">Publisher</th></tr></thead><tbody id="sw-body"></tbody></table></div></div>`;
  const drawSw = () => {
    const q = ($('#sw-q').value || '').toLowerCase();
    const list = (inv.software || []).filter((s) => !q || `${s.name} ${s.publisher || ''}`.toLowerCase().includes(q));
    $('#sw-body').innerHTML = list.map((s) => `<tr><td>${e(s.name)}</td><td class="mono small">${e(s.version || '')}</td><td class="hide-sm small muted">${e(s.publisher || '')}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Nothing matches.</td></tr>';
  };
  $('#sw-q').addEventListener('input', debounce(drawSw, 120));
  drawSw();
}

async function jobs(d) {
  const box = $('[data-panel="jobs"]');
  box.innerHTML = '<div class="loading"><span class="spinner"></span> Loading jobs…</div>';
  let list = [];
  try { list = await S.B.listJobs(d.id); } catch (err) { box.innerHTML = `<div class="callout bad">${e(err.friendly || err.message)}</div>`; return; }
  box.innerHTML = `
    ${d.allow_jobs === false ? `<div class="callout warn">${icon('alert', 15)} This device doesn't allow scripts. Reinstall the agent with <b>Allow scripts</b> ticked to enable it.</div>` : ''}
    <div class="panel"><div class="panel-head"><h2>Script runs</h2><div class="row"><button class="btn small" id="jobs-refresh">${icon('refresh', 14)} Refresh</button>
      <button class="btn small primary" id="jobs-run">${icon('play', 14)} Run script</button></div></div>
      ${list.length ? list.map((j) => `<details class="job" ${j === list[0] ? 'open' : ''}><summary>${dot(j.status === 'done' ? 'online' : j.status === 'failed' ? 'critical' : 'warning')} <b class="mono">${e(j.script)}</b>
        <span class="muted small">${e(j.status)}${j.exit_code != null && j.status !== 'queued' ? ` (exit ${j.exit_code})` : ''} · ${e(j.requested_by || '')} · ${timeAgo(j.requested_at)}</span></summary>
        <pre>${e(j.output || (j.status === 'queued' ? 'Waiting for the device to check in (up to ~5 minutes)…' : '(no output)'))}</pre></details>`).join('')
        : emptyState({ ic: 'code', title: 'No scripts run yet', text: 'Pick one from your library — cleanups, restarts, updates, diagnostics.' })}</div>`;
  $('#jobs-refresh').addEventListener('click', () => { S.B.refresh(); jobs(d); });
  if (list.some((j) => j.status === 'queued')) {
    setTimeout(() => { if (document.body.contains(box) && !box.hidden && !document.body.classList.contains('modal-open')) jobs(d); }, live() ? 30000 : 5000);
  }
  $('#jobs-run').addEventListener('click', () => runScriptDialog([d]).then((s) => s && jobs(d)));
}

function settingsPanel(d, meta, c) {
  const pol = effectivePolicy(c, d);
  const own = (c.policy.devices || {})[d.id] || {};
  const ownTh = own.thresholds || {};
  const inheritedTh = effectivePolicy({ ...c, policy: { ...c.policy, devices: {} } }, d).thresholds;
  const relevant = Object.keys(DEFAULT_THRESHOLDS).filter((k) => (d.platform === 'windows' ? !/^temp/.test(k) : k !== 'av_signature_days'));
  return `
  <section class="grid-2">
    <form class="panel stack" id="meta-form"><h2>About this device</h2>
      <label class="field">Notes<textarea name="notes" rows="3" placeholder="Anything the next tech should know">${e(meta.notes || '')}</textarea></label>
      <div class="form-grid"><label class="field">Location<input name="location" value="${e(meta.location || '')}" placeholder="e.g. Front office"></label>
        <label class="field">Tags<input name="tags" value="${e((meta.tags || []).join(', '))}" placeholder="server, imaging"></label></div>
      <div class="form-actions"><button class="btn primary" type="submit">Save</button></div></form>
    <div class="panel stack"><h2>Maintenance &amp; lifecycle</h2>
      ${inMaintenance(meta) ? `<p>${icon('wrench', 15)} In maintenance until <b>${fmtDateTime(meta.maintenance_until)}</b>.</p><button class="btn" id="maint-end">End maintenance now</button>`
        : `<p class="small muted">Planned work? Mute this device's alerts for a while.</p><button class="btn" id="maint">${icon('wrench', 16)} Start maintenance mode…</button>`}
      <h3>Agent</h3>
      <p class="small">Version <b>${e(d.agent_version || '?')}</b>${agentOutdated(d) ? ` — <span class="warn-text">version ${AGENT_VERSION} is available</span>` : ' — up to date'}. Scripts ${d.allow_jobs === false ? '<b>not allowed</b>' : 'allowed'}.</p>
      ${agentOutdated(d) ? `<button class="btn" id="update-agent" ${d.allow_jobs === false ? 'disabled title="This device does not allow scripts"' : ''}>${icon('upload', 16)} Update agent</button>` : ''}
      <h3>Danger zone</h3>
      <div class="row">${devStatus(d) === 'retired' ? '<button class="btn" id="unretire">Restore device</button>' : '<button class="btn" id="retire">Retire device</button>'}
        <button class="btn danger" id="delete">${icon('trash', 15)} Delete</button></div>
      <p class="hint">Retire = keep history, stop alerts. Delete = remove its files from the data repo (uninstall the agent first or it will come back).</p></div>
  </section>
  <form class="panel" id="policy-form"><div class="panel-head"><h2>Monitoring for this device</h2><span class="small muted">Blank = use the ${d.client ? 'client' : 'global'} default (shown in grey)</span></div>
    <div class="form-grid">${relevant.map((k) => `<label class="field">${THRESHOLD_LABELS[k][0]}${THRESHOLD_LABELS[k][1] ? ` (${THRESHOLD_LABELS[k][1]})` : ''}
      <input type="number" name="th_${k}" value="${ownTh[k] ?? ''}" placeholder="${inheritedTh[k]}" min="0"></label>`).join('')}</div>
    <h3>Watched services</h3>
    <p class="small muted">Always watched: ${pol.watch_services.filter((s) => !(own.watch_services || []).includes(s)).map((s) => `<code>${e(s)}</code>`).join(' ') || 'none'}. Add more for this device (comma separated${d.platform === 'windows' ? ', Windows service names like <code>MSSQLSERVER</code>' : ', systemd units like <code>smbd</code>'}):</p>
    <input name="services" value="${e((own.watch_services || []).join(', '))}" style="width:100%" placeholder="${d.platform === 'windows' ? 'e.g. MSSQLSERVER, DentrixService' : 'e.g. smbd, docker'}">
    <h3>${icon('wifi', 15)} Network checks run from this device</h3>
    <p class="small muted">Watch routers, cameras, printers, NAS… Leave the port blank to ping. An alert fires after ${pol.thresholds.probe_failures} failed checks in a row.</p>
    <div id="probes">${(own.probes || []).map(probeRow).join('')}</div>
    <button type="button" class="btn small" id="add-probe">${icon('plus', 14)} Add a check</button>
    <div class="form-actions"><span class="hint grow">Changes reach the device on its next check-in (≤ 5 min).</span><button class="btn primary" type="submit">Save monitoring settings</button></div>
  </form>`;
}

const probeRow = (p = {}) => `<div class="repeat-row probe"><input name="p_name" placeholder="Name (e.g. Main router)" value="${e(p.name || '')}" aria-label="Check name">
  <input name="p_host" placeholder="Host or IP" value="${e(p.host || '')}" aria-label="Host or IP"><input name="p_port" type="number" min="1" max="65535" placeholder="Port" value="${e(p.port || '')}" aria-label="Port">
  <button type="button" class="icon-btn del" aria-label="Remove check">${icon('trash', 16)}</button></div>`;

function bindSettings(d, meta, c, showJobs) {
  const done = (msg) => { toast(msg); invalidate('devices'); go(location.hash); };
  $('#meta-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    busy(ev.submitter, true, 'Saving…');
    try {
      await S.B.updateConfig((cf) => {
        const m = { ...(cf.devices[d.id] || {}), notes: f.notes.trim() || undefined, location: f.location.trim() || undefined, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean) };
        if (!m.tags.length) delete m.tags;
        cf.devices[d.id] = m;
      }, `Device notes for ${d.id}`);
      done('Saved');
    } catch (err) { busy(ev.submitter, false); toast(err.friendly || err.message, 'err'); }
  });
  $('#maint')?.addEventListener('click', () => maintenanceDialog([d.id]));
  $('#maint-end')?.addEventListener('click', async (ev) => { busy(ev.currentTarget, true); await endMaintenance([d.id]); go(location.hash); });
  $('#retire')?.addEventListener('click', () => retireDevices([d.id], true));
  $('#unretire')?.addEventListener('click', () => retireDevices([d.id], false));
  $('#delete').addEventListener('click', async () => {
    if (!(await confirmDialog({ title: `Delete ${d.id}?`, message: `This removes ${d.id}'s check-ins, inventory, job history and settings from the data repo. Tickets are kept. <b>Uninstall the agent first</b>, or the device reappears on its next check-in.`, confirm: 'Delete device', danger: true }))) return;
    try { await S.B.deleteDevice(d.id); invalidate('devices'); toast(`${d.id} deleted`); location.hash = '#/devices'; } catch (err) { toast(err.friendly || err.message, 'err'); }
  });
  $('#update-agent')?.addEventListener('click', async (ev) => {
    busy(ev.currentTarget, true, 'Queuing…');
    try {
      const script = d.platform === 'windows' ? 'update-agent.ps1' : 'update-agent.sh';
      await S.B.queueJobs([d.id], d.platform === 'windows' ? 'windows' : 'linux', script);
      toast(`Queued ${script} — the device updates itself on its next check-in`);
      showJobs();
    } catch (err) { busy(ev.currentTarget, false); toast(err.friendly || err.message, 'err'); }
  });
  $('#add-probe').addEventListener('click', () => { $('#probes').insertAdjacentHTML('beforeend', probeRow()); $('#probes .probe:last-child input').focus(); });
  $('#probes').addEventListener('click', (ev) => { if (ev.target.closest('.del')) ev.target.closest('.probe').remove(); });
  $('#policy-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const thresholds = {};
    for (const k of Object.keys(DEFAULT_THRESHOLDS)) { const inp = f.querySelector(`[name=th_${k}]`); if (inp && inp.value !== '') thresholds[k] = Number(inp.value); }
    const services = f.services.value.split(',').map((s) => s.trim()).filter(Boolean);
    const probes = $$('.probe', f).map((r) => ({ name: r.querySelector('[name=p_name]').value.trim(), host: r.querySelector('[name=p_host]').value.trim(), port: Number(r.querySelector('[name=p_port]').value) || undefined }))
      .filter((p) => p.host).map((p) => ({ ...p, name: p.name || p.host }));
    if (probes.some((p) => !/^[A-Za-z0-9.:_-]+$/.test(p.host))) return toast('A host can only contain letters, numbers, dots, dashes and colons', 'err');
    busy(ev.submitter, true, 'Saving…');
    try {
      await S.B.updateConfig((cf) => {
        const own = { ...(cf.policy.devices[d.id] || {}) };
        if (Object.keys(thresholds).length) own.thresholds = thresholds; else delete own.thresholds;
        if (services.length) own.watch_services = services; else delete own.watch_services;
        if (probes.length) own.probes = probes; else delete own.probes;
        if (Object.keys(own).length) cf.policy.devices[d.id] = own; else delete cf.policy.devices[d.id];
      }, `Monitoring settings for ${d.id}`);
      toast('Monitoring settings saved — the device picks them up on its next check-in');
      busy(ev.submitter, false);
    } catch (err) { busy(ev.submitter, false); toast(err.friendly || err.message, 'err'); }
  });
}

function ticketsPanel(d, related) {
  return `<div class="panel"><div class="panel-head"><h2>Tickets for ${e(d.id)}</h2><a class="btn small primary" href="#/new?device=${encodeURIComponent(d.id)}&client=${e(d.client || '')}">${icon('plus', 14)} New ticket</a></div>
    ${related.length ? `<div class="attn">${related.map((t) => `<a href="#/tickets/${t.number}">${priorityPill(t.priority)}<span class="t"><b>#${t.number} ${e(t.title)}</b><span>${e(STATUS_NAMES[t.status])} · ${timeAgo(t.updated)}</span></span>${statusPill(t.status)}</a>`).join('')}</div>`
      : '<p class="empty">No tickets for this device.</p>'}</div>`;
}

export { live, fmtDuration };
