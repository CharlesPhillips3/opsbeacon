// Device list + shared dialogs: add device (install command builder), run script on many, maintenance mode.
import { S, load, cfg, live, companies, company, companyName, devStatus, devAlerts, devMeta, agentOutdated, maxDisk, STATUS_ORDER, invalidate } from '../store.js';
import { inMaintenance, scriptDescription, timeAgo } from '../model.js';
import { tokenUrl, rawBase, sourceRepo, AGENT_VERSION } from '../version.js';
import { $, $$, e, icon, dot, meter, badge, toast, busy, modal, copyText, confirmDialog, emptyState, debounce, fmtDateTime } from '../ui.js';
import { go } from '../app.js';

const FILTERS = ['q', 'client', 'platform', 'tag'];
const STATUS_CHIPS = [
  ['', 'All'], ['alerting', 'Alerts'], ['offline', 'Offline'], ['maintenance', 'Maintenance'], ['outdated', 'Agent updates'], ['retired', 'Retired'],
];

export async function renderList({ el, params }) {
  await load('devices');
  const st = { status: params.get('status') || '', ...Object.fromEntries(FILTERS.map((k) => [k, params.get(k) || ''])) };
  const selected = new Set();
  const now = Date.now();
  const all = S.cache.devices.map((d) => ({ ...d, _st: devStatus(d), _maint: inMaintenance(devMeta(d.id), now), _meta: devMeta(d.id) }));
  const tags = [...new Set(all.flatMap((d) => d._meta.tags || []))].sort();
  const match = {
    '': (d) => d._st !== 'retired', alerting: (d) => ['critical', 'warning', 'offline'].includes(d._st) && !d._maint,
    offline: (d) => d._st === 'offline', maintenance: (d) => d._maint, outdated: (d) => d._st !== 'retired' && agentOutdated(d),
    retired: (d) => d._st === 'retired', online: (d) => d._st === 'online', warning: (d) => d._st === 'warning', critical: (d) => d._st === 'critical',
  };
  const counts = Object.fromEntries(STATUS_CHIPS.map(([k]) => [k, all.filter(match[k]).length]));
  const live1 = all.filter(match['']);
  const summary = ['online', 'warning', 'critical', 'offline'].map((s) => [s, live1.filter((d) => d._st === s).length]);

  el.innerHTML = `
  <header class="page-head"><div><h1>Devices</h1>
    <p class="sub">${summary.map(([s, n]) => `<span class="row" style="gap:5px">${dot(s)} ${n} ${s}</span>`).join('<span class="faint">·</span>')}</p></div>
    <div class="actions"><button class="btn primary" id="add">${icon('plus', 16)} Add device</button></div></header>
  <div class="chips scroll" style="margin-bottom:12px">${STATUS_CHIPS.filter(([k]) => k !== 'retired' || counts.retired).map(([k, l]) => `<button class="chip ${st.status === k ? 'active' : ''}" data-status="${k}">${l} <span class="n">${counts[k]}</span></button>`).join('')}</div>
  <div class="filters">
    <input type="search" id="f-q" placeholder="Name, IP, user, model…" value="${e(st.q)}" aria-label="Search devices">
    <button class="btn only-mobile" id="f-toggle">${icon('filter', 16)} Filters</button>
    <span class="row" id="f-more">
    <select id="f-client" aria-label="Client"><option value="">All clients</option>${companies().map((c) => `<option value="${e(c.slug)}" ${st.client === c.slug ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select>
    <select id="f-platform" aria-label="Operating system"><option value="">Any OS</option><option value="windows" ${st.platform === 'windows' ? 'selected' : ''}>Windows</option><option value="linux" ${st.platform === 'linux' ? 'selected' : ''}>Linux / Pi</option></select>
    ${tags.length ? `<select id="f-tag" aria-label="Tag"><option value="">Any tag</option>${tags.map((t) => `<option ${st.tag === t ? 'selected' : ''}>${e(t)}</option>`).join('')}</select>` : ''}
    </span>
  </div>
  <div id="bulk"></div>
  <div class="panel flush"><div class="list devices" id="dv-list"></div></div>`;

  const filtered = () => {
    let list = all.filter(match[st.status] || match['']);
    if (st.client) list = list.filter((d) => d.client === st.client);
    if (st.platform) list = list.filter((d) => d.platform === st.platform);
    if (st.tag) list = list.filter((d) => (d._meta.tags || []).includes(st.tag));
    if (st.q) {
      const q = st.q.toLowerCase();
      list = list.filter((d) => `${d.id} ${d.hostname} ${d.os} ${d.model} ${(d.network?.ips || []).join(' ')} ${d.logged_in_user || ''} ${d._meta.location || ''}`.toLowerCase().includes(q));
    }
    return list.sort((a, b) => STATUS_ORDER.indexOf(a._st) - STATUS_ORDER.indexOf(b._st) || a.id.localeCompare(b.id));
  };
  const syncUrl = () => {
    const p = new URLSearchParams();
    if (st.status) p.set('status', st.status);
    for (const k of FILTERS) if (st[k]) p.set(k, st[k]);
    history.replaceState(null, '', `#/devices${p.toString() ? '?' + p : ''}`);
  };
  const draw = () => {
    const list = filtered();
    $('#dv-list').innerHTML = list.length ? `
      <div class="li-head"><input type="checkbox" class="sel" id="sel-all" aria-label="Select all"><span></span><span>Device</span><span class="c-client">Client</span><span>CPU</span><span>Memory</span><span>Disk</span><span class="c-patch">Patches</span><span class="right">Last seen</span></div>
      ${list.map((d) => {
        const off = d._st === 'offline' || d._st === 'retired';
        const alerts = devAlerts(d).filter((a) => a.check !== 'offline');
        return `<div class="li ${selected.has(d.id) ? 'selected' : ''}" data-id="${e(d.id)}">
          <input type="checkbox" class="sel" ${selected.has(d.id) ? 'checked' : ''} aria-label="Select ${e(d.id)}">
          ${dot(d._st)}
          <div class="li-main"><div class="li-title">${e(d.id)} ${d._maint ? badge(`${icon('wrench', 12)} maintenance`, 'info') : ''}${agentOutdated(d) && d._st !== 'retired' ? badge('agent update', 'warn') : ''}${d._st === 'retired' ? badge('retired') : ''}</div>
            <div class="li-sub"><span>${d.platform === 'windows' ? '⊞' : '🐧'} ${e(d.os || '')}</span><span class="mono">${e((d.network?.ips || [])[0] || '')}</span>${d.logged_in_user ? `<span>· ${e(d.logged_in_user)}</span>` : ''}
              ${alerts.length && !off ? `<span class="${alerts.some((a) => a.severity === 'critical') ? 'bad-text' : 'warn-text'}">· ${e(alerts[0].message)}${alerts.length > 1 ? ` (+${alerts.length - 1})` : ''}</span>` : ''}</div></div>
          <span class="c-client small">${e(companyName(d.client))}</span>
          <span class="c-cpu"><span class="d-only">${off ? '<span class="muted">—</span>' : meter(d.cpu?.percent, { label: 'CPU' })}</span>
            <span class="m-all">${off ? `<span>${e(companyName(d.client))}</span>` : `<span>CPU ${Math.round(d.cpu?.percent ?? 0)}%</span><span>RAM ${Math.round(d.memory?.percent ?? 0)}%</span>`}<span>Disk ${Math.round(maxDisk(d))}%</span>${d.updates?.pending ? `<span class="warn-text">${d.updates.pending} updates</span>` : ''}</span></span>
          <span class="c-mem">${off ? '<span class="muted">—</span>' : meter(d.memory?.percent, { warn: 85, crit: 95, label: 'Memory' })}</span>
          <span class="c-disk">${meter(maxDisk(d), { warn: 85, crit: 92, label: 'Fullest disk' })}</span>
          <span class="c-patch small">${d.updates?.pending ? badge(`${d.updates.pending} pending`, 'warn') : '<span class="muted">up to date</span>'}${d.reboot_required ? ' ' + badge('reboot', 'warn') : ''}</span>
          <span class="li-time ${d._st === 'offline' ? 'bad-text' : ''}" data-ts="${e(d.last_seen || '')}">${timeAgo(d.last_seen)}</span>
        </div>`;
      }).join('')}`
      : all.length ? emptyState({ ic: 'device', title: 'No devices match', text: 'Try clearing the search or filters.' })
        : emptyState({ ic: 'device', title: 'No devices yet', text: 'Install the agent on a Windows PC or Raspberry Pi and it shows up here within 5 minutes.', action: '<button class="btn primary" id="add-empty">Add your first device</button>' });
    drawBulk();
    $('#add-empty')?.addEventListener('click', () => addDeviceDialog());
  };
  const drawBulk = () => {
    const box = $('#bulk');
    if (!selected.size) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="bulkbar"><b>${selected.size} selected</b>
      <button class="btn small" id="b-run">${icon('code', 14)} Run script…</button>
      <button class="btn small" id="b-maint">${icon('wrench', 14)} Maintenance…</button>
      <button class="btn small" id="b-retire">Retire</button>
      <button class="btn small ghost" id="b-clear">Clear</button></div>`;
    const pick = () => all.filter((d) => selected.has(d.id));
    $('#b-clear').addEventListener('click', () => { selected.clear(); draw(); });
    $('#b-run').addEventListener('click', () => runScriptDialog(pick()));
    $('#b-maint').addEventListener('click', () => maintenanceDialog(pick().map((d) => d.id)));
    $('#b-retire').addEventListener('click', () => retireDevices(pick().map((d) => d.id), true));
  };

  $$('[data-status]').forEach((b) => b.addEventListener('click', () => {
    st.status = b.dataset.status;
    $$('[data-status]').forEach((x) => x.classList.toggle('active', x === b));
    selected.clear(); syncUrl(); draw();
  }));
  $('#f-q').addEventListener('input', debounce((ev) => { st.q = ev.target.value; syncUrl(); draw(); }, 180));
  for (const k of ['client', 'platform', 'tag']) $('#f-' + k)?.addEventListener('change', (ev) => { st[k] = ev.target.value; syncUrl(); draw(); });
  $('#add').addEventListener('click', () => addDeviceDialog({ client: st.client }));
  if (matchMedia('(max-width: 860px)').matches && !st.client && !st.platform && !st.tag) $('#f-more').hidden = true;
  $('#f-toggle').addEventListener('click', () => { $('#f-more').hidden = !$('#f-more').hidden; });
  $('#dv-list').addEventListener('click', (ev) => {
    if (ev.target.id === 'sel-all') { filtered().forEach((d) => (ev.target.checked ? selected.add(d.id) : selected.delete(d.id))); draw(); return; }
    const row = ev.target.closest('.li');
    if (!row) return;
    if (ev.target.classList.contains('sel')) {
      if (ev.target.checked) selected.add(row.dataset.id); else selected.delete(row.dataset.id);
      row.classList.toggle('selected', ev.target.checked);
      drawBulk();
      return;
    }
    location.hash = `#/devices/${encodeURIComponent(row.dataset.id)}`;
  });
  draw();
  if (params.get('add')) { history.replaceState(null, '', '#/devices'); addDeviceDialog({ client: params.get('client') || '' }); }
}

// ---------------------------------------------------------------- add device (install command builder)
export function addDeviceDialog({ client = '' } = {}) {
  const dataRepo = live() ? S.B.repo : 'YOUR-USER/opsbeacon-data';
  const owner = dataRepo.split('/')[0];
  const base = rawBase(sourceRepo());
  const st = { os: 'windows' };
  modal({
    title: 'Add a device',
    size: 'wide',
    body: `<ol class="steps">
      <li><h3>What kind of computer?</h3><div class="chips"><button type="button" class="chip active" data-os="windows">⊞ Windows 10 / 11 / Server</button><button type="button" class="chip" data-os="linux">🐧 Raspberry Pi / Linux</button></div></li>
      <li><h3>Which client is it for?</h3><select name="client" aria-label="Client">${companies().map((c) => `<option value="${e(c.slug)}" ${c.slug === client ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select></li>
      <li><h3>Make an agent token</h3>
        <p class="small muted">The token lets the device write its check-ins — nothing else. GitHub opens with the right permission ticked; under <b>Repository access</b> pick <b>Only select repositories → ${e(dataRepo.split('/')[1])}</b>, then press <b>Generate token</b> and copy it.</p>
        <p class="row"><a class="btn" target="_blank" rel="noopener" id="tok-link">${icon('external', 16)} Create agent token on GitHub</a></p>
        <label class="field">Paste the token here (it's only used to build the command below — it never leaves this browser)
          <input name="token" type="password" placeholder="github_pat_…" autocomplete="off" spellcheck="false"></label></li>
      <li><h3>Options</h3>
        <div class="form-grid"><label class="field">Device name (optional)<input name="id" placeholder="Leave blank to use the computer's name" pattern="[A-Za-z0-9_.\\-]*" autocomplete="off"></label>
          <label class="field inline" style="align-self:end"><input type="checkbox" name="jobs" checked> Allow scripts from the library (restart services, cleanups, updates…)</label></div></li>
      <li><h3>Run this on the computer</h3><p class="small muted" id="how"></p>
        <div class="cmd-wrap"><pre class="cmd" id="cmd"></pre><button type="button" class="btn small copy" id="copy">${icon('copy', 14)} Copy</button></div>
        <p class="hint">It appears under Devices within about 5 minutes. ${live() ? '' : '<b>This is the demo</b> — set up your own data repo first to use real devices.'}</p></li>
    </ol>`,
    actions: [{ label: 'Done', kind: 'primary', value: true }],
    onOpen: (w) => {
      const q = (s) => w.querySelector(s);
      const update = () => {
        const token = q('[name=token]').value.trim() || 'PASTE_AGENT_TOKEN';
        const slug = q('[name=client]').value;
        const id = q('[name=id]').value.trim().replace(/[^A-Za-z0-9._-]/g, '');
        const jobs = q('[name=jobs]').checked;
        q('#tok-link').href = tokenUrl('agent', { owner, label: id || slug });
        if (st.os === 'windows') {
          q('#how').innerHTML = 'Right-click the <b>Start</b> button → <b>Terminal (Admin)</b> (or Windows PowerShell (Admin)), paste, press Enter.';
          q('#cmd').textContent = `[Net.ServicePointManager]::SecurityProtocol='Tls12'; & ([scriptblock]::Create((irm ${base}/agents/windows/install.ps1))) -Repo ${dataRepo} -Token ${token} -Client ${slug}${id ? ` -DeviceId ${id}` : ''}${jobs ? ' -AllowJobs' : ''} -Base ${base}`;
        } else {
          q('#how').innerHTML = 'Open a terminal on the Pi (or SSH in), paste, press Enter. It asks for your sudo password if needed.';
          q('#cmd').textContent = `curl -fsSL ${base}/agents/linux/install.sh | sudo sh -s -- --repo ${dataRepo} --token ${token} --client ${slug}${id ? ` --device-id ${id}` : ''}${jobs ? ' --allow-jobs' : ''} --base ${base}`;
        }
      };
      $$('[data-os]', w).forEach((b) => b.addEventListener('click', () => { st.os = b.dataset.os; $$('[data-os]', w).forEach((x) => x.classList.toggle('active', x === b)); update(); }));
      w.addEventListener('input', update);
      w.addEventListener('change', update);
      q('#copy').addEventListener('click', () => {
        if (!q('[name=token]').value.trim()) toast('Tip: paste the agent token first so the command is ready to run', 'info');
        copyText(q('#cmd').textContent, 'Install command copied');
      });
      update();
    },
  });
}

// ---------------------------------------------------------------- run a library script on devices
export async function runScriptDialog(devs, preselect = '') {
  if (!devs.length) return;
  const platforms = [...new Set(devs.map((d) => d.platform === 'windows' ? 'windows' : 'linux'))];
  let platform = platforms.length === 1 ? platforms[0] : null;
  if (!platform) {
    platform = await modal({ title: 'Mixed operating systems', body: '<p>Scripts are written for one operating system. Which devices should run it?</p>',
      actions: [{ label: 'Cancel', value: null }, { label: `Windows (${devs.filter((d) => d.platform === 'windows').length})`, kind: 'primary', value: 'windows' }, { label: `Linux / Pi (${devs.filter((d) => d.platform !== 'windows').length})`, kind: 'primary', value: 'linux' }] });
    if (!platform) return;
  }
  const targets = devs.filter((d) => (d.platform === 'windows' ? 'windows' : 'linux') === platform);
  const ok = targets.filter((d) => d.allow_jobs !== false);
  const blocked = targets.filter((d) => d.allow_jobs === false);
  const names = await S.B.listScripts(platform);
  if (!names.length) return toast(`No ${platform} scripts in your library yet — add one under Scripts`, 'err');
  const texts = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await S.B.getScript(platform, n)])));
  return modal({
    title: `Run a script on ${ok.length} device${ok.length === 1 ? '' : 's'}`,
    size: 'wide',
    body: `<label class="field">Script<select name="script">${names.map((n) => `<option value="${e(n)}" ${n === preselect ? 'selected' : ''}>${e(n)} — ${e(scriptDescription(texts[n]) || 'no description')}</option>`).join('')}</select></label>
      <pre class="script-preview" id="sp"></pre>
      <p class="small muted">Devices: ${ok.map((d) => e(d.id)).join(', ') || 'none'}. Each picks the job up on its next check-in (within ~5 minutes) and the output appears on its <b>Scripts</b> tab.</p>
      ${blocked.length ? `<div class="callout warn">${blocked.map((d) => e(d.id)).join(', ')} ${blocked.length === 1 ? "doesn't" : "don't"} allow scripts, so ${blocked.length === 1 ? 'it' : 'they'} will be skipped. To allow it, reinstall the agent with “Allow scripts” ticked.</div>` : ''}`,
    actions: [{ label: 'Cancel', value: null }, {
      label: `${icon('play', 15)} Queue job`, kind: 'primary', onClick: async (w) => {
        if (!ok.length) { toast('None of these devices allow scripts', 'err'); return false; }
        const script = w.querySelector('[name=script]').value;
        await S.B.queueJobs(ok.map((d) => d.id), platform, script);
        toast(`Queued ${script} on ${ok.length} device${ok.length === 1 ? '' : 's'}`);
        return script;
      },
    }],
    onOpen: (w) => {
      const sel = w.querySelector('[name=script]');
      const show = () => { w.querySelector('#sp').textContent = texts[sel.value] || ''; };
      sel.addEventListener('change', show); show();
    },
  });
}

// ---------------------------------------------------------------- maintenance + retire
export function maintenanceDialog(ids, onDone) {
  const opts = [[1, '1 hour'], [4, '4 hours'], [8, 'Rest of the work day (8 h)'], [24, '24 hours'], [72, '3 days'], [168, '1 week']];
  return modal({
    title: `Maintenance mode — ${ids.length === 1 ? ids[0] : ids.length + ' devices'}`,
    body: `<p class="small muted">No new alert tickets (including “offline”) while it's on. It switches off by itself.</p>
      <div class="chips" style="margin:10px 0">${opts.map(([h, l], i) => `<label class="chip ${i === 1 ? 'active' : ''}"><input type="radio" name="h" value="${h}" ${i === 1 ? 'checked' : ''} hidden>${l}</label>`).join('')}</div>
      <label class="field">Note (optional)<input name="note" placeholder="e.g. Replacing the UPS battery"></label>`,
    actions: [{ label: 'Cancel', value: null }, {
      label: `${icon('wrench', 15)} Start maintenance`, kind: 'primary', onClick: async (w) => {
        const hours = Number(w.querySelector('[name=h]:checked').value);
        const until = new Date(Date.now() + hours * 3600000).toISOString();
        const note = w.querySelector('[name=note]').value.trim();
        await S.B.updateConfig((c) => { for (const id of ids) c.devices[id] = { ...(c.devices[id] || {}), maintenance_until: until, maintenance_note: note || undefined }; }, `Maintenance mode for ${ids.join(', ')}`);
        toast(`Maintenance on until ${fmtDateTime(until)}`);
        invalidate('devices'); onDone ? onDone() : go(location.hash);
        return true;
      },
    }],
    onOpen: (w) => w.addEventListener('change', (ev) => { if (ev.target.name === 'h') $$('.chip', w).forEach((c) => c.classList.toggle('active', c.contains(ev.target))); }),
  });
}

export async function endMaintenance(ids) {
  await S.B.updateConfig((c) => { for (const id of ids) if (c.devices[id]) { delete c.devices[id].maintenance_until; delete c.devices[id].maintenance_note; } }, `End maintenance for ${ids.join(', ')}`);
  toast('Maintenance mode ended');
}

export async function retireDevices(ids, retire) {
  if (retire && !(await confirmDialog({ title: `Retire ${ids.length === 1 ? ids[0] : ids.length + ' devices'}?`, message: 'Retired devices stop raising alerts (including “offline”) and are hidden from the device list. Their history stays. You can un-retire any time.', confirm: 'Retire' }))) return false;
  await S.B.updateConfig((c) => { for (const id of ids) c.devices[id] = { ...(c.devices[id] || {}), retired: retire || undefined }; }, `${retire ? 'Retire' : 'Restore'} ${ids.join(', ')}`);
  toast(retire ? `Retired ${ids.length} device${ids.length === 1 ? '' : 's'}` : 'Device restored');
  invalidate('devices'); go(location.hash);
  return true;
}

export { AGENT_VERSION, company };
