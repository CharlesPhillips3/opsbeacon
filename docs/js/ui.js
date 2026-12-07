// OpsBeacon — UI helpers: escaping, markdown, icons, charts, pills, dialogs, toasts.
import { PRIORITY_NAMES, STATUS_NAMES, fmtDuration } from './model.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- icons (24px stroke)
const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  ticket: '<path d="M3 7a2 2 0 012-2h14a2 2 0 012 2v3a2 2 0 000 4v3a2 2 0 01-2 2H5a2 2 0 01-2-2v-3a2 2 0 000-4z"/><path d="M14 5v2M14 11v2M14 17v2"/>',
  device: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  clients: '<path d="M4 21V5l8-3v19"/><path d="M12 9h8v12"/><path d="M7 8h2M7 12h2M7 16h2M15 13h2M15 17h2M2 21h20"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  book: '<path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2z"/><path d="M4 19V5M8 7h7"/>',
  code: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 015 0c0 2-2.5 2-2.5 4M12 17h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  refresh: '<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 4v7h-7"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/>',
  auto: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18" /><path d="M12 3a9 9 0 010 18z" fill="currentColor" stroke="none"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 012-2h8"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v6H4V6h6"/>',
  play: '<path d="M8 5v14l11-7z"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.5 2.5-2.6-.6-.6-2.6z"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  print: '<path d="M6 9V3h12v6"/><path d="M6 17H4v-6h16v6h-2"/><path d="M8 14h8v7H8z"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  wifi: '<path d="M2 9a15 15 0 0120 0M5 12.5a10 10 0 0114 0M8.5 16a5 5 0 017 0"/><path d="M12 20h.01"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  logout: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>',
  rocket: '<path d="M5 15c-1.5 1-2 4-2 6 2 0 5-.5 6-2M9 18l-3-3c1-4 4-9 12-12-3 8-8 11-12 12z"/><circle cx="15" cy="9" r="1.5"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  inbox: '<path d="M3 13h5l1 3h6l1-3h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  upload: '<path d="M12 20V8M7 13l5-5 5 5M4 4h16"/>',
};
export function icon(name, size = 18) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

// ---------------------------------------------------------------- markdown (safe subset)
export function md(src = '') {
  const lines = e(src).split('\n');
  const out = [];
  let i = 0;
  const inline = (s) => s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|#[^\s)]*|mailto:[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|\s)@([A-Za-z0-9-]{1,39})\b/g, '$1<span class="mention">@$2</span>');
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++; out.push(`<pre><code>${buf.join('\n')}</code></pre>`); continue;
    }
    const h = l.match(/^(#{1,4})\s+(.*)/);
    if (h) { out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`); i++; continue; }
    if (/^\|.*\|\s*$/.test(l) && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const row = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      const head = row(l); i += 2; const body = [];
      while (i < lines.length && /^\|/.test(lines[i])) body.push(row(lines[i++]));
      out.push(`<div class="table-scroll"><table class="md-table"><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^&gt;\s?/.test(l)) {
      const buf = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) buf.push(lines[i++].replace(/^&gt;\s?/, ''));
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`); continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l); const buf = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) buf.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ''));
      const li = (b) => {
        const task = /^\[( |x)\]\s+(.*)$/i.exec(b);
        return task ? `<li class="task"><span class="tick ${task[1] === ' ' ? '' : 'done'}">${task[1] === ' ' ? '' : '✓'}</span>${inline(task[2])}</li>` : `<li>${inline(b)}</li>`;
      };
      out.push(`<${ordered ? 'ol' : 'ul'}>${buf.map(li).join('')}</${ordered ? 'ol' : 'ul'}>`); continue;
    }
    if (!l.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\||&gt;|\s*([-*]|\d+\.)\s)/.test(lines[i])) buf.push(lines[i++]);
    if (!buf.length) buf.push(lines[i++]);
    out.push(`<p>${inline(buf.join('<br>'))}</p>`);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- charts
export function sparkline(values, { h = 56, max = 100, color = 'var(--accent)', label = '' } = {}) {
  if (!values.length) return '<p class="empty small">No data yet</p>';
  const w = 300;
  const step = w / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => [i * step, h - 3 - (Math.min(v ?? 0, max) / max) * (h - 6)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" width="100%" height="${h}" role="img" aria-label="${e(label)}">
    <path d="M0,${h - 3 - 0.8 * (h - 6)} H${w}" class="spark-grid"/><path d="M0,${h - 3 - 0.5 * (h - 6)} H${w}" class="spark-grid"/>
    <path d="${d} L${w},${h} L0,${h} Z" fill="${color}" opacity="0.13"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
}

export function meter(pct, { warn = 80, crit = 90, label = '' } = {}) {
  if (pct == null || !isFinite(pct)) return '<span class="muted">—</span>';
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  const cls = p >= crit ? 'crit' : p >= warn ? 'warn' : 'ok';
  return `<span class="meter-wrap" title="${e(label)} ${p}%"><span class="meter ${cls}"><span style="width:${p}%"></span></span><span class="meter-val">${p}%</span></span>`;
}

export function hbars(rows, { unit = '', color = 'var(--accent)', href } = {}) {
  if (!rows.length) return '<p class="empty small">Nothing to show</p>';
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<div class="hbars">${rows.map((r) => `
    <${r.href ? `a href="${e(r.href)}"` : 'div'} class="hbar-row"><span class="hbar-label" title="${e(r.label)}">${e(r.label)}</span>
      <span class="hbar-track"><span class="hbar-fill" style="width:${(r.value / max) * 100}%;background:${r.color || color}"></span></span>
      <span class="hbar-val">${e(r.display ?? r.value)}${unit}</span></${r.href ? 'a' : 'div'}>`).join('')}</div>`;
}

// ---------------------------------------------------------------- small pieces
export const priorityPill = (p) => `<span class="pill pri-${e(p)}" title="${e(PRIORITY_NAMES[p] || '')}">${e(p)}</span>`;
export const statusPill = (s) => `<span class="pill st-${e(s)}">${e(STATUS_NAMES[s] || s)}</span>`;
export const typePill = (t) => `<span class="pill ty">${e(t)}</span>`;
export const dot = (status, title = status) => `<span class="dot dot-${e(status)}" title="${e(title)}" aria-label="${e(title)}"></span>`;
export const badge = (text, kind = '') => `<span class="badge-s ${kind}">${text}</span>`;

export function slaChip(clock, label) {
  if (!clock) return '';
  const due = clock.due ? ` — due ${new Date(clock.due).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' })}` : '';
  const cal = clock.calendar === 'business' ? ' (business hours)' : '';
  if (clock.met) return `<span class="sla ${clock.breached ? 'sla-bad' : 'sla-ok'}" title="${e(label)} target ${fmtDuration(clock.target)}${cal}">${e(label)} ${clock.breached ? 'missed' : 'met'}</span>`;
  if (clock.paused) return `<span class="sla sla-paused" title="Clock paused while waiting — ${fmtDuration(clock.remaining)} left${cal}">${e(label)} paused</span>`;
  const risky = clock.remaining < Math.max(15, clock.target * 0.25);
  const cls = clock.breached ? 'sla-bad' : risky ? 'sla-risk' : 'sla-ok';
  return `<span class="sla ${cls}" title="${e(label)} target ${fmtDuration(clock.target)}${cal}${due}">${e(label)} ${clock.breached ? 'over ' + fmtDuration(-clock.remaining) : fmtDuration(clock.remaining)}</span>`;
}

export function avatar(login, size = 26) {
  if (login && /\[bot\]$/.test(login)) return `<span class="avatar bot" style="width:${size}px;height:${size}px" title="OpsBeacon monitor">${icon('bolt', Math.round(size * 0.55))}</span>`;
  if (!login) return `<span class="avatar empty" style="width:${size}px;height:${size}px" title="Unassigned">${icon('user', 14)}</span>`;
  let hsh = 0; for (const c of login) hsh = (hsh * 31 + c.charCodeAt(0)) % 360;
  return `<span class="avatar" style="background:hsl(${hsh} 45% 40%);width:${size}px;height:${size}px" title="${e(login)}">${e(login.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase())}</span>`;
}

export function emptyState({ ic = 'inbox', title, text = '', action = '' }) {
  return `<div class="empty-state">${icon(ic, 34)}<h3>${e(title)}</h3>${text ? `<p>${text}</p>` : ''}${action}</div>`;
}

export const fmtBytesGB = (gb) => (gb == null ? '—' : gb >= 1024 ? `${(gb / 1024).toFixed(1)} TB` : `${Math.round(gb)} GB`);
export const fmtUptime = (sec) => (sec ? fmtDuration(sec / 60) : '—');
export const fmtMoney = (n) => (n == null || !isFinite(n) ? '—' : n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }));
export const fmtHours = (min) => `${(min / 60).toFixed(min >= 600 ? 0 : 1)}h`;
export const fmtDate = (iso, opts = {}) => (iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric', ...opts }) : '—');
export const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function download(name, text, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function toCSV(rows) {
  return rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
}

export function busy(btn, on, text) {
  if (!btn) return;
  btn.disabled = on;
  btn.classList.toggle('busy', on);
  if (on && text) { btn.dataset.label = btn.innerHTML; btn.innerHTML = `<span class="spinner"></span> ${e(text)}`; }
  if (!on && btn.dataset.label) { btn.innerHTML = btn.dataset.label; delete btn.dataset.label; }
}

/** Show an error from GitHub/demo in plain words (supports **bold** from ApiError.friendly). */
export const errText = (err) => md((err && (err.friendly || err.message)) || 'Something went wrong.').replace(/^<p>|<\/p>$/g, '');

// ---------------------------------------------------------------- toasts
export function toast(msg, kind = 'ok', { action, onAction, ms = 3800 } = {}) {
  const root = document.getElementById('toasts') || document.body;
  const t = document.createElement('div');
  t.className = `toast toast-${kind}`;
  t.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  t.innerHTML = `<span>${kind === 'err' ? errText({ friendly: msg }) : e(msg)}</span>${action ? `<button class="btn small">${e(action)}</button>` : ''}`;
  if (action) t.querySelector('button').addEventListener('click', () => { onAction && onAction(); t.remove(); });
  root.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, kind === 'err' ? Math.max(ms, 7000) : action ? 12000 : ms);
}

export async function copyText(text, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(`${what} to clipboard`); } catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast(`${what} to clipboard`); } catch { toast('Copy failed — select and copy it manually', 'err'); }
    ta.remove();
  }
}

// ---------------------------------------------------------------- dialogs
let openModals = 0;
const openDialogs = new Set();
/** Close every open dialog (used when the user navigates away). Dialogs busy running an action stay open. */
export function closeModals() { [...openDialogs].forEach((d) => d.dismiss()); }
/**
 * modal({ title, body, actions: [{ label, kind, value, onClick }], size, onOpen }) -> Promise(value)
 * Action onClick may return false to keep the dialog open (e.g. failed validation), or a promise.
 */
export function modal({ title, body = '', actions = [{ label: 'Close', value: null }], size = '', onOpen } = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root') || document.body;
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `<div class="modal ${size}" role="dialog" aria-modal="true" aria-label="${e(title)}">
      <header class="modal-head"><h2>${e(title)}</h2><button class="icon-btn" data-close aria-label="Close">${icon('x')}</button></header>
      <div class="modal-body">${body}</div>
      ${actions.length ? `<footer class="modal-foot">${actions.map((a, i) => `<button class="btn ${a.kind || ''}" data-act="${i}">${a.label}</button>`).join('')}</footer>` : ''}
    </div>`;
    const prevFocus = document.activeElement;
    let closed = false, acting = false;
    const entry = { dismiss: () => { if (!acting) done(null); } };
    const done = (value) => {
      if (closed) return;
      closed = true;
      openDialogs.delete(entry);
      wrap.classList.remove('show');
      document.removeEventListener('keydown', onKey, true);
      setTimeout(() => wrap.remove(), 180);
      openModals = Math.max(0, openModals - 1);
      document.body.classList.toggle('modal-open', openModals > 0);
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(value);
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); done(null); }
      if (ev.key === 'Enter' && ev.target.tagName === 'INPUT' && ev.target.type !== 'checkbox') {
        const primary = actions.findIndex((a) => (a.kind || '').includes('primary') || (a.kind || '').includes('danger'));
        if (primary >= 0) { ev.preventDefault(); wrap.querySelector(`[data-act="${primary}"]`).click(); }
      }
    };
    wrap.addEventListener('click', async (ev) => {
      if (ev.target === wrap || ev.target.closest('[data-close]')) return done(null);
      const btn = ev.target.closest('[data-act]');
      if (!btn) return;
      const a = actions[Number(btn.dataset.act)];
      if (a.onClick) {
        busy(btn, true);
        acting = true;
        let r;
        try { r = await a.onClick(wrap); } catch (err) { acting = false; busy(btn, false); toast(err.friendly || err.message, 'err'); return; }
        acting = false;
        busy(btn, false);
        if (r === false) return;
        return done(r === undefined ? a.value : r);
      }
      done(a.value);
    });
    document.addEventListener('keydown', onKey, true);
    root.appendChild(wrap);
    openDialogs.add(entry);
    openModals += 1;
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => {
      wrap.classList.add('show');
      const f = wrap.querySelector('[autofocus], input:not([type=hidden]):not([type=checkbox]), textarea, select');
      if (f) f.focus(); else wrap.querySelector('.modal').focus?.();
    });
    if (onOpen) onOpen(wrap);
  });
}

export function confirmDialog({ title = 'Are you sure?', message = '', confirm = 'Confirm', danger = false } = {}) {
  return modal({ title, body: `<p>${message}</p>`, actions: [{ label: 'Cancel', value: false }, { label: confirm, kind: danger ? 'danger' : 'primary', value: true }] }).then(Boolean);
}

export function promptDialog({ title, label, value = '', placeholder = '', hint = '', confirm = 'OK' }) {
  return modal({
    title,
    body: `<label class="field">${e(label)}<input name="v" value="${e(value)}" placeholder="${e(placeholder)}" autocomplete="off"></label>${hint ? `<p class="hint">${hint}</p>` : ''}`,
    actions: [{ label: 'Cancel', value: null }, { label: confirm, kind: 'primary', onClick: (w) => { const v = w.querySelector('[name=v]').value.trim(); return v ? v : false; } }],
  });
}

/** Simple tabs: buttons [data-tab=x] toggle panels [data-panel=x] inside root. */
export function bindTabs(root, onChange) {
  const tabs = $$('[data-tab]', root);
  const show = (name) => {
    tabs.forEach((t) => { t.classList.toggle('active', t.dataset.tab === name); t.setAttribute('aria-selected', t.dataset.tab === name); });
    $$('[data-panel]', root).forEach((p) => { p.hidden = p.dataset.panel !== name; });
    if (onChange) onChange(name);
  };
  tabs.forEach((t) => t.addEventListener('click', () => show(t.dataset.tab)));
  return show;
}

/** Keep "x ago" labels fresh: elements with data-ts. */
export function tickRelativeTimes(fmt) {
  $$('[data-ts]').forEach((el) => { el.textContent = fmt(el.dataset.ts); });
}
