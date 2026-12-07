// Setup wizard: from nothing to a working help desk + monitoring, all from the browser (phone friendly).
import { S, load, live, me, companies } from '../store.js';
import { tokenUrl, newRepoUrl, sourceRepo } from '../version.js';
import { $, e, icon, toast, busy, errText } from '../ui.js';
import { reconnect, go, renderBanner } from '../app.js';
import { addDeviceDialog } from './devices.js';
import { clientDialog } from './clients.js';

export async function render({ el }) {
  const isLive = live();
  let status = null;
  let devCount = 0;
  if (isLive) {
    try { status = await S.B.repoStatus(); } catch { /* shown below */ }
    try { await load('devices'); devCount = S.cache.devices.length; } catch { /* ignore */ }
  }
  const owner = isLive ? S.B.repo.split('/')[0] : (localStorage.getItem('ob.setup.owner') || sourceRepo().split('/')[0]);
  const repoName = isLive ? S.B.repo.split('/')[1] : 'opsbeacon-data';
  const setUp = isLive && S.B.isSetUp && status && status.upToDate;
  const hasClients = companies().some((c) => c.slug !== 'internal');
  const cls = (done, current) => (done ? 'done' : current ? 'current' : '');
  const step4Current = isLive && !setUp;

  el.innerHTML = `
  <header class="page-head"><div><h1>Set up OpsBeacon</h1><p class="sub">About 10 minutes. Everything happens in your browser — a phone works fine.</p></div></header>
  <div class="panel"><ol class="steps">
    <li class="${cls(isLive, !isLive)}"><h3>Create a private GitHub repo for your data</h3>
      <p class="small muted">It holds your tickets, device check-ins and settings. Keep it <b>private</b>. GitHub opens with everything filled in — just press <b>Create repository</b>.</p>
      ${isLive ? `<p class="ok-text small">${icon('check', 14)} Using <b class="mono">${e(S.B.repo)}</b></p>` : `
      <div class="row"><label class="field">Your GitHub username<input id="owner" value="${e(owner)}" autocapitalize="off" spellcheck="false" style="width:220px"></label>
        <a class="btn primary" id="mk-repo" target="_blank" rel="noopener" href="${e(newRepoUrl(owner, repoName))}" style="align-self:end">${icon('external', 15)} Create the repo on GitHub</a></div>`}</li>
    <li class="${cls(isLive, false)}"><h3>Create an access token for this console</h3>
      <p class="small muted">GitHub opens with the permissions already ticked (Contents, Issues, Actions, Workflows — all read &amp; write). You only need to:</p>
      <ol class="small"><li>Under <b>Repository access</b> choose <b>Only select repositories</b> → <b>${e(repoName)}</b>.</li><li>Press <b>Generate token</b> at the bottom and copy it.</li></ol>
      ${isLive ? `<p class="ok-text small">${icon('check', 14)} Connected as <b>${e(me())}</b></p>` : `<a class="btn" id="mk-token" target="_blank" rel="noopener" href="${e(tokenUrl('console', { owner }))}">${icon('external', 15)} Create the token on GitHub</a>`}</li>
    <li class="${cls(isLive, false)}"><h3>Connect</h3>
      ${isLive ? `<p class="ok-text small">${icon('check', 14)} Connected to ${e(S.B.repo)}. <a href="#/settings?section=connection">Change</a></p>` : `
      <form id="conn" class="stack" style="max-width:520px">
        <label class="field">Data repo<input name="repo" value="${e(`${owner}/${repoName}`)}" required pattern="[A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+" autocapitalize="off" spellcheck="false"></label>
        <label class="field">Token<input name="token" type="password" required placeholder="github_pat_…" autocomplete="off" spellcheck="false"></label>
        <label class="field inline"><input type="checkbox" name="remember" checked> Remember on this device</label>
        <div><button class="btn primary" type="submit">Connect</button></div></form>`}</li>
    <li class="${cls(setUp, step4Current)}"><h3>Set up the repo</h3>
      <p class="small muted">Adds the alert monitor (a GitHub Action), starter scripts, knowledge-base articles, ticket labels and default settings. Safe to run again — it never overwrites your changes.</p>
      ${setUp ? `<p class="ok-text small">${icon('check', 14)} All set.</p>` : `<button class="btn ${step4Current ? 'primary' : ''}" id="do-setup" ${isLive ? '' : 'disabled'}>${icon('upload', 15)} Set it up now</button>`}
      <ul class="progress-log" id="log"></ul></li>
    <li class="${cls(isLive && hasClients, setUp && !hasClients)}"><h3>Add your clients</h3>
      <p class="small muted">The companies or departments you support — with contacts, phone numbers and hourly rates if you bill.</p>
      <button class="btn" id="add-client" ${setUp ? '' : 'disabled'}>${icon('plus', 15)} Add a client</button>${isLive && hasClients ? ` <span class="small ok-text">${companies().length} so far</span>` : ''}</li>
    <li class="${cls(isLive && devCount > 0, setUp && hasClients && !devCount)}"><h3>Install the agent on a device</h3>
      <p class="small muted">Windows PCs and servers, Raspberry Pis and other Linux boxes. You'll get a one-line install command to paste.</p>
      <button class="btn" id="add-device" ${setUp ? '' : 'disabled'}>${icon('device', 15)} Add a device</button>${devCount ? ` <span class="small ok-text">${devCount} reporting</span>` : ''}</li>
    <li class="${cls(isLive && ((S.B.getConfig().alerts.mention || []).length > 0), false)}"><h3>Get alerts on your phone <span class="badge-s">optional</span></h3>
      <p class="small muted">Install the <b>GitHub mobile app</b>, then choose who gets @mentioned on new alerts.</p>
      <a class="btn" href="#/settings?section=alerts" ${setUp ? '' : 'aria-disabled="true"'}>${icon('phone', 15)} Alert settings</a></li>
  </ol></div>
  ${isLive && setUp ? `<div class="callout ok">${icon('check', 15)} You're up and running. <a href="#/home">Go to the dashboard →</a></div>` : ''}`;

  $('#owner')?.addEventListener('input', (ev) => {
    const o = ev.target.value.trim();
    try { localStorage.setItem('ob.setup.owner', o); } catch { /* ignore */ }
    $('#mk-repo').href = newRepoUrl(o, repoName);
    $('#mk-token').href = tokenUrl('console', { owner: o });
    $('#conn').repo.value = `${o}/${repoName}`;
  });
  $('#conn')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    busy(ev.submitter, true, 'Connecting…');
    try {
      await reconnect({ repo: f.repo.trim(), token: f.token.trim(), remember: !!f.remember });
      toast('Connected!');
      go('#/setup');
    } catch (err) {
      busy(ev.submitter, false);
      await reconnect({});
      toast(`Couldn't connect: ${err.friendly || err.message}`, 'err');
    }
  });
  $('#do-setup')?.addEventListener('click', async (ev) => {
    busy(ev.currentTarget, true, 'Setting up…');
    const log = $('#log');
    try {
      await S.B.setupRepo((step) => log.insertAdjacentHTML('beforeend', `<li>${icon('check', 14)} ${e(step)}</li>`));
      toast('Your data repo is ready');
      renderBanner();
      setTimeout(() => go('#/setup'), 700);
    } catch (err) {
      busy(ev.currentTarget, false);
      log.insertAdjacentHTML('beforeend', `<li class="bad-text">${icon('x', 14)} ${errText(err)}</li>`);
    }
  });
  $('#add-client')?.addEventListener('click', () => clientDialog().then((c) => c && go('#/setup')));
  $('#add-device')?.addEventListener('click', () => addDeviceDialog({}));
}
