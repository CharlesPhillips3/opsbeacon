// OpsBeacon — version info and where this copy of the code lives.
export const APP_VERSION = '2.0.0';
// Latest agent version shipped in agents/ (devices running older ones get an "update" badge).
export const AGENT_VERSION = '2.0.0';
// Template version written into the data repo; lets Settings offer an upgrade.
export const TEMPLATE_VERSION = 2;

const DEFAULT_SOURCE = 'CharlesPhillips3/opsbeacon';

/** owner/repo of the console's own code: taken from <owner>.github.io/<repo>/ when hosted on Pages. */
export function sourceRepo(loc = (typeof location !== 'undefined' ? location : null)) {
  if (!loc) return DEFAULT_SOURCE;
  const host = /^([a-z0-9-]+)\.github\.io$/i.exec(loc.hostname || '');
  const first = (loc.pathname || '').split('/').filter(Boolean)[0];
  if (host && first && !/\.html?$/.test(first)) return `${host[1]}/${first}`;
  return DEFAULT_SOURCE;
}

export const rawBase = (src = sourceRepo()) => `https://raw.githubusercontent.com/${src}/main`;
export const repoUrl = (src = sourceRepo()) => `https://github.com/${src}`;

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Link to GitHub's "new fine-grained token" page with everything pre-filled
 * (you only pick the repository). kind: 'console' | 'agent'.
 */
export function tokenUrl(kind, { owner, label } = {}) {
  const p = new URLSearchParams();
  if (kind === 'agent') {
    p.set('name', `OpsBeacon agent ${label || today()}`.slice(0, 40));
    p.set('description', 'Lets an OpsBeacon agent check in to the data repo (Contents only). Pick ONLY the opsbeacon-data repository.');
    p.set('expires_in', 'none');
    p.set('contents', 'write');
  } else {
    p.set('name', `OpsBeacon console ${today()}`.slice(0, 40));
    p.set('description', 'OpsBeacon web console: tickets, settings, scripts, monitor. Pick ONLY the opsbeacon-data repository.');
    p.set('expires_in', '366');
    p.set('contents', 'write');
    p.set('issues', 'write');
    p.set('actions', 'write');
    p.set('workflows', 'write');
  }
  p.set('metadata', 'read');
  if (owner) p.set('target_name', owner);
  return `https://github.com/settings/personal-access-tokens/new?${p}`;
}

export function newRepoUrl(owner, name = 'opsbeacon-data') {
  const p = new URLSearchParams({ name, visibility: 'private', description: 'OpsBeacon tickets, devices and scripts (keep private)' });
  if (owner) p.set('owner', owner);
  return `https://github.com/new?${p}`;
}
