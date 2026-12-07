// OpsBeacon — console shell: backend selection, navigation, router, search, shortcuts, theme, timer, PWA.
import { GitHubBackend } from './github.js';
import { DemoBackend } from './demo.js';
import { APP_VERSION, repoUrl } from './version.js';
import { timeAgo, slaOpenBreach } from './model.js';
import { $, $$, e, icon, avatar, toast, errText, modal, closeModals, tickRelativeTimes, debounce } from './ui.js';
import { S, load, invalidate, live, isOpen, me, companies, companyName, devAlerts, getTimer, setTimer, timerMinutes } from './store.js';
import * as dashboard from './views/dashboard.js';
import * as tickets from './views/tickets.js';
import * as ticket from './views/ticket.js';
import * as devices from './views/devices.js';
import * as device from './views/device.js';
import * as clients from './views/clients.js';
import * as time from './views/time.js';
import * as reports from './views/reports.js';
import * as kb from './views/kb.js';
import * as scripts from './views/scripts.js';
import * as settings from './views/settings.js';
import * as setup from './views/setup.js';
import * as help from './views/help.js';

const NAV = [
  ['Service desk'],
  ['home', 'Home', 'home'], ['tickets', 'Tickets', 'ticket'], ['clients', 'Clients', 'clients'],
  ['time', 'Time & billing', 'clock'], ['reports', 'Reports', 'chart'], ['kb', 'Knowledge base', 'book'],
  ['Monitoring'],
  ['devices', 'Devices', 'device'], ['scripts', 'Scripts', 'code'],
  ['Admin'],
  ['settings', 'Settings', 'gear'], ['help', 'Help', 'help'],
];

const ROUTES = {
  home: dashboard.render, dashboard: dashboard.render,
  tickets: (ctx) => (ctx.parts[1] ? ticket.render(ctx) : tickets.renderList(ctx)),
  new: tickets.renderNew,
  devices: (ctx) => (ctx.parts[1] ? device.render(ctx) : devices.renderList(ctx)),
  clients: (ctx) => (ctx.parts[1] ? clients.renderClient(ctx) : clients.renderList(ctx)),
  time: time.render, reports: reports.render, kb: kb.render, scripts: scripts.render,
  settings: settings.render, setup: setup.render, help: help.render,
};

// ---------------------------------------------------------------- boot
function storedConn() {
  try {
    const repo = localStorage.getItem('ob.repo') || sessionStorage.getItem('ob.repo');
    const token = localStorage.getItem('ob.token') || sessionStorage.getItem('ob.token');
    return repo && token ? { repo, token } : null;
  } catch { return null; }
}

async function boot() {
  renderChrome();
  const conn = storedConn();
  S.connError = null;
  if (conn) {
    try { S.B = await new GitHubBackend(conn).init(); } catch (err) { S.connError = { repo: conn.repo, err }; }
  }
  if (!S.B) S.B = await new DemoBackend().init();
  renderMode();
  renderBanner();
  window.addEventListener('hashchange', () => route());
  route();
  updateCounts();
  setInterval(() => tickRelativeTimes(timeAgo), 30000);
  setInterval(autoRefresh, 60000);
  registerServiceWorker();
}

function renderChrome() {
  $('#nav').innerHTML = NAV.map(([key, label, ic]) => (label
    ? `<a href="#/${key}" data-nav="${key}">${icon(ic)}<span>${label}</span><span class="count" data-count="${key}" hidden></span></a>`
    : `<span class="nav-h">${key}</span>`)).join('');
  $('#tabbar').innerHTML = [['home', 'Home', 'home'], ['tickets', 'Tickets', 'ticket'], ['devices', 'Devices', 'device'], ['clients', 'Clients', 'clients']]
    .map(([k, l, ic]) => `<a href="#/${k}" data-nav="${k}">${icon(ic, 22)}<span>${l}</span><span class="count" data-count="${k}" hidden></span></a>`).join('')
    + `<button type="button" id="more-btn" aria-label="More">${icon('menu', 22)}<span>More</span></button>`;
  $('#refresh').innerHTML = icon('refresh');
  $('#fab').innerHTML = icon('plus', 26);
  $('#new-btn').innerHTML = `${icon('plus', 16)} New ticket`;
  $('#version').innerHTML = `OpsBeacon v${APP_VERSION} · <a href="${repoUrl()}" target="_blank" rel="noopener">source</a>`;
  renderThemeButton();
  $('#refresh').addEventListener('click', () => { invalidate(); route(); updateCounts(); toast('Refreshed from GitHub'); });
  $('#theme-btn').addEventListener('click', cycleTheme);
  $('#more-btn').addEventListener('click', moreSheet);
  setupSearch();
  setupShortcuts();
  window.addEventListener('ob-timer', renderTimer);
  setInterval(renderTimer, 1000);
  renderTimer();
}

function renderMode() {
  $('#mode').innerHTML = S.B.mode === 'demo'
    ? '<a class="badge demo" href="#/setup" title="Showing sample data — click to set up your own">DEMO</a>'
    : `<span class="badge live">LIVE</span> <span class="repo hide-mobile">${e(S.B.repo)}</span>`;
  $('#me').innerHTML = `${avatar(me())}<span>${e(me())}</span>`;
}

export function renderBanner() {
  const b = $('#banner');
  if (S.connError) {
    b.innerHTML = `<div class="banner bad">${icon('alert')}<span class="grow">Couldn't connect to <b>${e(S.connError.repo)}</b>: ${errText(S.connError.err)} Showing demo data for now.</span>
      <a class="btn small" href="#/settings?section=connection">Fix connection</a></div>`;
  } else if (S.B.mode === 'demo') {
    let hidden = false;
    try { hidden = sessionStorage.getItem('ob.hideDemo') === '1'; } catch { /* ignore */ }
    b.innerHTML = hidden ? '' : `<div class="banner">${icon('rocket')}<span class="grow">You're exploring <b>demo data</b> — fictional companies and devices; changes aren't saved.</span>
      <a class="btn small primary" href="#/setup">Set up your own</a><button class="icon-btn" id="hide-demo" aria-label="Hide this message">${icon('x', 16)}</button></div>`;
    b.querySelector('#hide-demo')?.addEventListener('click', () => { try { sessionStorage.setItem('ob.hideDemo', '1'); } catch { /* ignore */ } b.innerHTML = ''; });
  } else if (!S.B.isSetUp) {
    b.innerHTML = `<div class="banner warn">${icon('alert')}<span class="grow">Connected to <b>${e(S.B.repo)}</b>, but it isn't set up for OpsBeacon yet.</span>
      <a class="btn small primary" href="#/setup">Finish setup</a></div>`;
  } else b.innerHTML = '';
}

// ---------------------------------------------------------------- router
let routeSeq = 0;
export async function route({ silent = false } = {}) {
  const raw = location.hash.slice(1).split('#')[0] || '/home';
  const [path, qs] = raw.split('?');
  const params = new URLSearchParams(qs || '');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const name = ROUTES[parts[0]] ? parts[0] : 'home';
  const navKey = name === 'dashboard' ? 'home' : name === 'new' ? 'tickets' : name;
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === navKey));
  closeSearch();
  if (!silent) closeModals();
  const el = $('#view');
  const seq = ++routeSeq;
  const scroll = window.scrollY;
  if (!silent) el.innerHTML = '<div class="loading"><span class="spinner"></span> Loading…</div>';
  const ctx = { parts, params, el, silent, stale: () => seq !== routeSeq, refresh: () => route({ silent: true }) };
  try {
    await ROUTES[name](ctx);
    if (seq !== routeSeq) return;
    if (silent) window.scrollTo(0, scroll); else window.scrollTo(0, 0);
    document.title = `${(el.querySelector('h1') || {}).textContent || 'OpsBeacon'} · OpsBeacon`;
    tickRelativeTimes(timeAgo);
  } catch (err) {
    console.error(err);
    if (seq !== routeSeq) return;
    el.innerHTML = `<div class="panel">${''}<div class="empty-state">${icon('alert', 34)}<h3>That didn't load</h3><p>${errText(err)}</p>
      <div class="row" style="justify-content:center"><button class="btn" id="retry">${icon('refresh', 16)} Try again</button>
      <a class="btn" href="#/settings?section=connection">Connection settings</a></div></div></div>`;
    $('#retry').addEventListener('click', () => { invalidate(); route(); });
  }
}
export const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

function autoRefresh() {
  if (S.B.mode !== 'live' || document.hidden || document.body.classList.contains('modal-open')) return;
  const a = document.activeElement;
  if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.id !== 'search') return;
  const name = (location.hash.slice(2).split(/[/?]/)[0]) || 'home';
  if (!['home', 'dashboard', 'devices', 'tickets'].includes(name) || /tickets\/\d/.test(location.hash)) return;
  invalidate('devices', 'tickets', 'comments');
  route({ silent: true });
  updateCounts();
}

/** Badges on the nav: open tickets needing attention, device alerts. */
export async function updateCounts() {
  try {
    await load('tickets', 'comments', 'devices');
    const open = S.cache.tickets.filter(isOpen);
    const hot = open.filter((t) => slaOpenBreach(t.sla)).length;
    const alerts = S.cache.devices.flatMap((d) => devAlerts(d)).filter((a) => !a.suppressed).length;
    const set = (key, n, isHot) => $$(`[data-count="${key}"]`).forEach((c) => { c.hidden = !n; c.textContent = n; c.classList.toggle('hot', !!isHot); });
    set('tickets', hot || open.length, hot > 0);
    set('devices', alerts, alerts > 0);
  } catch { /* the page itself shows errors */ }
}

// ---------------------------------------------------------------- global search
let searchSel = -1;
function setupSearch() {
  const input = $('#search');
  const box = $('#search-results');
  const run = debounce(async () => {
    const q = input.value.trim().toLowerCase();
    if (!q) return closeSearch();
    try { await load('tickets', 'devices'); } catch { /* still search what we have */ }
    const tk = (S.cache.tickets || []).filter((t) => `#${t.number} ${t.title} ${t.device || ''} ${t.contact || ''}`.toLowerCase().includes(q.replace(/^#/, '#'))).slice(0, 6);
    const dv = (S.cache.devices || []).filter((d) => `${d.id} ${d.hostname} ${(d.network?.ips || []).join(' ')} ${d.logged_in_user || ''}`.toLowerCase().includes(q)).slice(0, 5);
    const cl = companies().filter((c) => `${c.name} ${c.slug} ${(c.contacts || []).map((x) => x.name).join(' ')}`.toLowerCase().includes(q)).slice(0, 4);
    let kbNames = [];
    try { kbNames = (await S.B.listKB()).filter((n) => n.replace(/-/g, ' ').includes(q)).slice(0, 3); } catch { /* ignore */ }
    const sec = (title, items) => (items.length ? `<div class="sr-h">${title}</div>${items.join('')}` : '');
    const html = sec('Tickets', tk.map((t) => `<a href="#/tickets/${t.number}">${icon('ticket', 16)}<span><b>#${t.number}</b> ${e(t.title)}</span><span class="sr-sub">${e(companyName(t.client))}</span></a>`))
      + sec('Devices', dv.map((d) => `<a href="#/devices/${encodeURIComponent(d.id)}">${icon('device', 16)}<span>${e(d.id)}</span><span class="sr-sub">${e((d.network?.ips || [])[0] || '')} · ${e(companyName(d.client))}</span></a>`))
      + sec('Clients', cl.map((c) => `<a href="#/clients/${encodeURIComponent(c.slug)}">${icon('clients', 16)}<span>${e(c.name)}</span></a>`))
      + sec('Knowledge base', kbNames.map((n) => `<a href="#/kb/${encodeURIComponent(n)}">${icon('book', 16)}<span class="cap">${e(n.replace(/\.md$/, '').replace(/-/g, ' '))}</span></a>`))
      + `<div class="sr-h">More</div><a href="#/tickets?view=all&q=${encodeURIComponent(input.value.trim())}">${icon('search', 16)}<span>Search all tickets for “${e(input.value.trim())}”</span></a>`;
    box.innerHTML = html;
    box.hidden = false;
    searchSel = -1;
  }, 150);
  input.addEventListener('input', run);
  input.addEventListener('focus', () => { if (input.value.trim()) run(); load('tickets', 'devices').catch(() => {}); });
  input.addEventListener('keydown', (ev) => {
    const links = $$('a', box);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      searchSel = Math.max(0, Math.min(links.length - 1, searchSel + (ev.key === 'ArrowDown' ? 1 : -1)));
      links.forEach((l, i) => l.classList.toggle('on', i === searchSel));
    } else if (ev.key === 'Enter') {
      const target = links[searchSel] || links[0];
      if (target) { location.hash = target.getAttribute('href'); input.blur(); }
    } else if (ev.key === 'Escape') { input.value = ''; closeSearch(); input.blur(); }
  });
  box.addEventListener('click', (ev) => { if (ev.target.closest('a')) { input.value = ''; closeSearch(); } });
  document.addEventListener('click', (ev) => { if (!ev.target.closest('.search-wrap')) closeSearch(); });
}
function closeSearch() { const b = $('#search-results'); if (b) b.hidden = true; }

// ---------------------------------------------------------------- keyboard shortcuts
function setupShortcuts() {
  let g = 0;
  document.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || document.body.classList.contains('modal-open')) return;
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.activeElement.isContentEditable) return;
    const k = ev.key;
    if (k === '/') { ev.preventDefault(); $('#search').focus(); return; }
    if (k === '?') { ev.preventDefault(); help.shortcutsDialog(); return; }
    if (Date.now() - g < 1200) {
      const map = { h: 'home', t: 'tickets', d: 'devices', c: 'clients', b: 'time', r: 'reports', k: 'kb', s: 'settings', x: 'scripts' };
      g = 0;
      if (map[k]) { location.hash = `#/${map[k]}`; return; }
    }
    if (k === 'g') { g = Date.now(); return; }
    if (k === 'n') { location.hash = '#/new'; return; }
    if (k === 'r') { $('#refresh').click(); }
  });
}

// ---------------------------------------------------------------- theme
function themePref() { try { return localStorage.getItem('ob.theme') || 'auto'; } catch { return 'auto'; } }
export function applyTheme(pref = themePref()) {
  try { localStorage.setItem('ob.theme', pref); } catch { /* ignore */ }
  const t = pref === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : pref;
  document.documentElement.setAttribute('data-theme', t);
  renderThemeButton();
}
function cycleTheme() {
  const next = { auto: 'light', light: 'dark', dark: 'auto' }[themePref()] || 'auto';
  applyTheme(next);
  toast(`Theme: ${next === 'auto' ? 'match my device' : next}`);
}
function renderThemeButton() {
  const p = themePref();
  $('#theme-btn').innerHTML = icon(p === 'light' ? 'sun' : p === 'dark' ? 'moon' : 'auto');
}
matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => { if (themePref() === 'auto') applyTheme('auto'); });

// ---------------------------------------------------------------- work timer chip
function renderTimer() {
  const t = getTimer();
  const chip = $('#timer-chip');
  if (!t) { chip.hidden = true; return; }
  const sec = Math.floor((Date.now() - t.start) / 1000);
  const hh = Math.floor(sec / 3600); const mm = Math.floor((sec % 3600) / 60); const ss = sec % 60;
  chip.hidden = false;
  chip.href = `#/tickets/${t.ticket}`;
  chip.title = `Timer running on #${t.ticket} ${t.title || ''} — open the ticket to stop and log it`;
  chip.innerHTML = `${icon('timer', 15)} #${t.ticket} ${hh ? hh + ':' : ''}${String(mm).padStart(hh ? 2 : 1, '0')}:${String(ss).padStart(2, '0')}`;
}
export { setTimer, getTimer, timerMinutes };

// ---------------------------------------------------------------- "More" sheet (phones)
function moreSheet() {
  const links = [['time', 'Time & billing', 'clock'], ['reports', 'Reports', 'chart'], ['kb', 'Knowledge base', 'book'],
    ['scripts', 'Scripts', 'code'], ['settings', 'Settings', 'gear'], ['help', 'Help', 'help'], ['setup', live() ? 'Setup' : 'Set up your own', 'rocket']];
  modal({
    title: 'More',
    body: `<div class="sheet-links">${links.map(([k, l, ic]) => `<a href="#/${k}" data-close>${icon(ic, 22)}<span>${l}</span></a>`).join('')}
      <a href="#" id="sheet-theme" data-close>${icon('auto', 22)}<span>Theme</span></a></div>`,
    actions: [],
    onOpen: (w) => w.querySelector('#sheet-theme').addEventListener('click', (ev) => { ev.preventDefault(); cycleTheme(); }),
  });
}

// ---------------------------------------------------------------- installable app + update prompt
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !(location.protocol === 'https:' || location.hostname === 'localhost')) return;
  if (/[?&]nosw/.test(location.search)) return;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const prompt = (w) => toast('A new version of OpsBeacon is ready.', 'info', { action: 'Update now', onAction: () => w.postMessage('skip-waiting') });
    if (reg.waiting && navigator.serviceWorker.controller) prompt(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) prompt(w); });
    });
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
}

/** Switch backends after connecting / disconnecting (used by Settings + Setup). */
export async function reconnect({ repo, token, remember }) {
  ['ob.repo', 'ob.token'].forEach((k) => { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch { /* ignore */ } });
  if (repo && token) {
    const store = remember ? localStorage : sessionStorage;
    store.setItem('ob.repo', repo); store.setItem('ob.token', token);
  }
  S.B = null; S.cache = {}; S.connError = null;
  const conn = storedConn();
  if (conn) S.B = await new GitHubBackend(conn).init();
  else S.B = await new DemoBackend().init();
  renderMode(); renderBanner(); updateCounts();
  return S.B;
}

boot();
