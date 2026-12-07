// Script library: browse, edit, create, delete, and run on devices.
import { S, load, devStatus, companyName } from '../store.js';
import { scriptDescription } from '../model.js';
import { $, $$, e, icon, toast, busy, modal, confirmDialog, emptyState, dot } from '../ui.js';
import { runScriptDialog } from './devices.js';
import { go } from '../app.js';

const OS = { windows: { label: 'Windows', ext: '.ps1', icon: '⊞' }, linux: { label: 'Linux / Pi', ext: '.sh', icon: '🐧' } };

export async function render({ el, params }) {
  const os = OS[params.get('os')] ? params.get('os') : 'windows';
  const names = await S.B.listScripts(os);
  const texts = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await S.B.getScript(os, n)])));
  const cur = names.includes(params.get('name')) ? params.get('name') : names[0];
  el.innerHTML = `
  <header class="page-head"><div><h1>Scripts</h1><p class="sub">Your library of fixes agents are allowed to run. Scripts run as SYSTEM (Windows) or root (Linux).</p></div>
    <div class="actions"><button class="btn primary" id="new">${icon('plus', 16)} New script</button></div></header>
  <div class="tabs">${Object.entries(OS).map(([k, o]) => `<a class="tab ${k === os ? 'active' : ''}" href="#/scripts?os=${k}">${o.icon} ${o.label}</a>`).join('')}</div>
  <div class="split-left">
    <aside class="panel"><ul class="kb-list" style="text-transform:none">${names.map((n) => `<li><a class="${n === cur ? 'active' : ''}" href="#/scripts?os=${os}&name=${encodeURIComponent(n)}" style="text-transform:none">
      <span class="mono">${e(n)}</span><br><span class="tiny muted">${e(scriptDescription(texts[n]) || '')}</span></a></li>`).join('') || '<li class="muted small">No scripts yet</li>'}</ul></aside>
    <div class="panel">${cur ? `<form id="sc-form">
      <div class="panel-head"><div><b class="mono">${e(cur)}</b><div class="small muted">${e(scriptDescription(texts[cur]) || 'Tip: start the script with a “# What it does” comment line — it becomes the description.')}</div></div>
        <div class="row"><button type="button" class="btn small primary" id="run">${icon('play', 14)} Run on devices…</button><button type="button" class="btn small ghost" id="del" aria-label="Delete script">${icon('trash', 14)}</button></div></div>
      <textarea name="text" class="code" rows="20" spellcheck="false" aria-label="Script source">${e(texts[cur])}</textarea>
      <div class="form-actions"><span class="hint grow">Saved to scripts/${os}/${e(cur)} in your data repo.</span><button class="btn primary" type="submit" id="save" disabled>Save changes</button></div></form>`
      : emptyState({ ic: 'code', title: `No ${OS[os].label} scripts yet`, action: '<button class="btn primary" id="new2">Create one</button>' })}</div>
  </div>`;

  const newScript = () => modal({
    title: 'New script',
    body: `<div class="form-grid"><label class="field">For<select name="os">${Object.entries(OS).map(([k, o]) => `<option value="${k}" ${k === os ? 'selected' : ''}>${o.label}</option>`).join('')}</select></label>
      <label class="field">File name<input name="name" placeholder="e.g. clear-teams-cache" autofocus></label>
      <label class="field span2">What does it do? (one line)<input name="desc" placeholder="e.g. Clears the Microsoft Teams cache for all users"></label></div>
      <p class="hint">Letters, numbers, dots, dashes and underscores only. The right extension is added for you.</p>`,
    actions: [{ label: 'Cancel', value: null }, {
      label: 'Create', kind: 'primary', onClick: async (w) => {
        const o = w.querySelector('[name=os]').value;
        let n = w.querySelector('[name=name]').value.trim().replace(/\s+/g, '-');
        const desc = w.querySelector('[name=desc]').value.trim() || 'Describe what this script does.';
        if (!n) { toast('Give the script a name', 'err'); return false; }
        if (!n.endsWith(OS[o].ext)) n = n.replace(/\.(ps1|sh)$/, '') + OS[o].ext;
        if (!/^[A-Za-z0-9._-]+$/.test(n)) { toast('Only letters, numbers, dots, dashes and underscores', 'err'); return false; }
        const body = o === 'windows' ? `# ${desc}\n\n` : `#!/bin/sh\n# ${desc}\nset -e\n\n`;
        await S.B.saveScript(o, n, body);
        toast(`${n} created`);
        location.hash = `#/scripts?os=${o}&name=${encodeURIComponent(n)}`;
        return true;
      },
    }],
  });
  $('#new').addEventListener('click', newScript);
  $('#new2')?.addEventListener('click', newScript);
  if (!cur) return;
  const f = $('#sc-form');
  f.text.addEventListener('input', () => { $('#save').disabled = f.text.value === texts[cur]; });
  f.text.addEventListener('keydown', (ev) => {
    if (ev.key === 'Tab') { ev.preventDefault(); const s = f.text.selectionStart; f.text.setRangeText('  ', s, f.text.selectionEnd, 'end'); f.text.dispatchEvent(new Event('input')); }
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); f.requestSubmit(); }
  });
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    busy($('#save'), true, 'Saving…');
    try { await S.B.saveScript(os, cur, f.text.value); toast('Script saved'); go(location.hash); } catch (err) { busy($('#save'), false); toast(err.friendly || err.message, 'err'); }
  });
  $('#del').addEventListener('click', async () => {
    if (!(await confirmDialog({ title: `Delete ${cur}?`, message: 'Devices can no longer run it. Past job output stays.', confirm: 'Delete', danger: true }))) return;
    try { await S.B.deleteScript(os, cur); toast('Script deleted'); go(`#/scripts?os=${os}`); } catch (err) { toast(err.friendly || err.message, 'err'); }
  });
  $('#run').addEventListener('click', async () => {
    await load('devices');
    const devs = S.cache.devices.filter((d) => (d.platform === 'windows' ? 'windows' : 'linux') === os && !['retired'].includes(devStatus(d)));
    if (!devs.length) return toast(`No ${OS[os].label} devices yet`, 'err');
    const picked = await modal({
      title: `Run ${cur} on…`,
      body: `<p class="row"><button type="button" class="btn small" id="all">Select all</button><button type="button" class="btn small ghost" id="none">None</button></p>
        <ul class="plain">${devs.map((d) => `<li><label class="field inline"><input type="checkbox" value="${e(d.id)}"> ${dot(devStatus(d))} <b>${e(d.id)}</b> <span class="muted small">${e(companyName(d.client))}${d.allow_jobs === false ? ' · scripts not allowed' : ''}</span></label></li>`).join('')}</ul>`,
      actions: [{ label: 'Cancel', value: null }, { label: 'Next', kind: 'primary', onClick: (w) => { const ids = $$('input[type=checkbox]:checked', w).map((i) => i.value); if (!ids.length) { toast('Pick at least one device', 'err'); return false; } return ids; } }],
      onOpen: (w) => {
        w.querySelector('#all').addEventListener('click', () => $$('input[type=checkbox]', w).forEach((i) => { i.checked = true; }));
        w.querySelector('#none').addEventListener('click', () => $$('input[type=checkbox]', w).forEach((i) => { i.checked = false; }));
      },
    });
    if (picked) runScriptDialog(devs.filter((d) => picked.includes(d.id)), cur);
  });
}
