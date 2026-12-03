// OpsBeacon — small UI helpers: escaping, markdown, SVG charts, pills.
import { PRIORITY_NAMES, fmtDuration } from './model.js';

export const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function md(src = '') {
  const lines = e(src).split('\n');
  const out = [];
  let i = 0;
  const inline = (s) => s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|#[^\s)]*)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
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
      out.push(`<table class="md-table"><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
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
      out.push(`<${ordered ? 'ol' : 'ul'}>${buf.map((b) => `<li>${inline(b)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`); continue;
    }
    if (!l.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\||&gt;|\s*([-*]|\d+\.)\s)/.test(lines[i])) buf.push(lines[i++]);
    if (!buf.length) { buf.push(lines[i++]); }
    out.push(`<p>${inline(buf.join('<br>'))}</p>`);
  }
  return out.join('\n');
}

export function sparkline(values, { w = 220, h = 48, max = 100, color = 'var(--accent)', fill = true } = {}) {
  if (!values.length) return '';
  const step = w / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => [i * step, h - 2 - (Math.min(v, max) / max) * (h - 4)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const area = `${d} L${w},${h} L0,${h} Z`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" width="100%" height="${h}" aria-hidden="true">
    ${fill ? `<path d="${area}" fill="${color}" opacity="0.12"/>` : ''}
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/></svg>`;
}

export function meter(pct, { warn = 80, crit = 90 } = {}) {
  const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const cls = p >= crit ? 'crit' : p >= warn ? 'warn' : 'ok';
  return `<div class="meter ${cls}" title="${p}%"><span style="width:${p}%"></span></div><span class="meter-val">${p}%</span>`;
}

export function hbars(rows, { unit = '', color = 'var(--accent)' } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<div class="hbars">${rows.map((r) => `
    <div class="hbar-row"><span class="hbar-label">${e(r.label)}</span>
      <span class="hbar-track"><span class="hbar-fill" style="width:${(r.value / max) * 100}%;background:${r.color || color}"></span></span>
      <span class="hbar-val">${e(r.display ?? r.value)}${unit}</span></div>`).join('')}</div>`;
}

export const priorityPill = (p) => `<span class="pill pri-${p}" title="${PRIORITY_NAMES[p] || ''}">${p}</span>`;
export const statusPill = (s) => `<span class="pill st-${s}">${s.replace('-', ' ')}</span>`;
export const typePill = (t) => `<span class="pill ty">${t}</span>`;
export const dot = (status) => `<span class="dot dot-${status}" title="${status}"></span>`;

export function slaChip(clock, label) {
  if (!clock) return '';
  if (clock.met) return `<span class="sla ${clock.breached ? 'sla-bad' : 'sla-ok'}" title="${label}">${label} ${clock.breached ? 'missed' : 'met'}</span>`;
  const cls = clock.breached ? 'sla-bad' : clock.remainingMin < 60 ? 'sla-risk' : 'sla-ok';
  return `<span class="sla ${cls}" title="${label} due ${new Date(clock.due).toLocaleString()}">${label} ${clock.breached ? 'over ' + fmtDuration(-clock.remainingMin) : fmtDuration(clock.remainingMin)}</span>`;
}

export function avatar(login) {
  if (!login) return '<span class="avatar empty">—</span>';
  let hsh = 0; for (const c of login) hsh = (hsh * 31 + c.charCodeAt(0)) % 360;
  return `<span class="avatar" style="background:hsl(${hsh} 45% 38%)" title="${e(login)}">${e(login.slice(0, 2).toUpperCase())}</span>`;
}

export function toast(msg, kind = 'ok') {
  const t = document.createElement('div');
  t.className = `toast toast-${kind}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3200);
}

export function fmtBytesGB(gb) { return gb >= 1024 ? `${(gb / 1024).toFixed(1)} TB` : `${Math.round(gb)} GB`; }
export function fmtUptime(sec) { return sec ? fmtDuration(sec / 60) : '—'; }
