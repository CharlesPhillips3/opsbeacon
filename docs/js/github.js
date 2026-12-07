// OpsBeacon — live backend. Everything is stored in your (private) GitHub data repo:
//   Issues                  -> tickets (labels + a hidden metadata comment)
//   config.json             -> clients, technicians, SLA, alert settings, monitoring policy
//   devices/<id>.json       -> latest agent check-in
//   inventory/<id>.json     -> daily hardware/software inventory
//   jobs/<id>/<job>.json    -> queued / finished script runs
//   scripts/<os>/*          -> script library agents may run
//   kb/*.md                 -> knowledge base
import { ticketFromIssue, buildBody, labelsFor, normalizeConfig, REPO_LABELS, SYSTEM_FILES } from './model.js';
import { TEMPLATE_FILES } from './template-bundle.js';
import { TEMPLATE_VERSION } from './version.js';

const API = 'https://api.github.com';
const enc = (path) => path.split('/').map(encodeURIComponent).join('/');

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob((b64 || '').replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** Which token permission a request needs (used to explain 403s in plain words). */
function permissionFor(method, path) {
  const write = method !== 'GET';
  if (/\/actions\//.test(path)) return write ? 'Actions: Read and write' : 'Actions: Read';
  if (/\.github%2Fworkflows|\.github\/workflows/.test(path)) return 'Workflows: Read and write';
  if (/\/(issues|labels)/.test(path)) return write ? 'Issues: Read and write' : 'Issues: Read';
  if (/\/(contents|git)\//.test(path)) return write ? 'Contents: Read and write' : 'Contents: Read';
  return null;
}

export class ApiError extends Error {
  constructor({ status, message, method, path, need, reset }) {
    super(message || `GitHub error ${status}`);
    Object.assign(this, { status, method, path, need, reset });
    this.friendly = ApiError.explain(this);
  }

  static explain({ status, message = '', need, reset }) {
    if (status === 0) return "Can't reach GitHub — check your internet connection and try again.";
    if (status === 401) return 'GitHub didn\'t accept the access token. It may have expired or been deleted — create a new one in Settings → Connection.';
    if (status === 403 && reset) return `GitHub's hourly API limit is used up. It resets at ${reset}.`;
    if (status === 403) return `Your access token is missing a permission${need ? `: **${need}**` : ''}. On GitHub open Settings → Developer settings → Fine-grained tokens, edit the token and add it.`;
    if (status === 404) return 'Not found. Check the repository name, and that the token has access to it (Repository access → Only select repositories).';
    if (status === 409) return 'Someone changed this at the same moment. Refresh and try again.';
    if (status === 422) return `GitHub couldn't save that: ${message}`;
    if (status >= 500) return `GitHub is having trouble right now (error ${status}). Try again in a minute.`;
    return message;
  }
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

export class GitHubBackend {
  constructor({ repo, token }) {
    this.repo = repo;
    this.token = token;
    this.mode = 'live';
    this._tickets = null;
    this._comments = new Map();
    this._json = new Map(); // blob sha -> parsed JSON (unchanged files are never re-downloaded)
    this.rate = null;
  }

  // ------------------------------------------------------------------ HTTP
  async req(path, { method = 'GET', body, accept, allow404 = false, need } = {}) {
    const url = path.startsWith('http') ? path : API + path;
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: accept || 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch (err) {
      throw new ApiError({ status: 0, message: err.message, method, path });
    }
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (remaining != null) this.rate = { remaining: Number(remaining), limit: Number(res.headers.get('x-ratelimit-limit')), reset: Number(res.headers.get('x-ratelimit-reset')) * 1000 };
    if (allow404 && res.status === 404) return null;
    if (!res.ok) {
      let message = res.statusText;
      try { message = (await res.json()).message || message; } catch { /* ignore */ }
      const reset = res.status === 403 && remaining === '0' ? new Date(this.rate.reset).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
      throw new ApiError({ status: res.status, message, method, path, need: need || permissionFor(method, path), reset });
    }
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async paged(path, max = 10) {
    const out = [];
    for (let page = 1; page <= max; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const batch = await this.req(`${path}${sep}per_page=100&page=${page}`);
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out;
  }

  get R() { return `/repos/${this.repo}`; }

  // ------------------------------------------------------------------ files
  async readFile(path) {
    const f = await this.req(`${this.R}/contents/${enc(path)}`, { allow404: true });
    if (!f || Array.isArray(f)) return null;
    return { text: b64decode(f.content), sha: f.sha };
  }
  async readJSON(path) {
    const f = await this.readFile(path);
    if (!f) return null;
    try { return JSON.parse(f.text); } catch { return null; }
  }
  async readJSONCached(entry) {
    if (!this._json.has(entry.sha)) this._json.set(entry.sha, await this.readJSON(entry.path));
    return this._json.get(entry.sha);
  }
  async listDir(path) {
    const d = await this.req(`${this.R}/contents/${enc(path)}`, { allow404: true });
    return Array.isArray(d) ? d : [];
  }
  async writeFile(path, text, message, sha) {
    if (sha === undefined) {
      const existing = await this.req(`${this.R}/contents/${enc(path)}`, { allow404: true });
      sha = existing && !Array.isArray(existing) ? existing.sha : null;
    }
    return this.req(`${this.R}/contents/${enc(path)}`, {
      method: 'PUT', body: { message, content: b64encode(text), ...(sha ? { sha } : {}) },
    });
  }
  async deleteFile(path, message) {
    const f = await this.req(`${this.R}/contents/${enc(path)}`, { allow404: true });
    if (!f || Array.isArray(f)) return;
    await this.req(`${this.R}/contents/${enc(path)}`, { method: 'DELETE', body: { message, sha: f.sha } });
  }

  /** Write/delete many files in ONE commit (value null = delete). Retries if an agent pushed meanwhile. */
  async commitFiles(changes, message) {
    const branch = (this.repoInfo && this.repoInfo.default_branch) || 'main';
    const entries = Object.entries(changes);
    if (!entries.length) return null;
    for (let attempt = 0; ; attempt++) {
      const ref = await this.req(`${this.R}/git/ref/heads/${enc(branch)}`);
      const parent = ref.object.sha;
      const base = await this.req(`${this.R}/git/commits/${parent}`);
      const tree = entries.map(([path, content]) => (content === null
        ? { path, mode: '100644', type: 'blob', sha: null }
        : { path, mode: /\.sh$/.test(path) ? '100755' : '100644', type: 'blob', content }));
      const newTree = await this.req(`${this.R}/git/trees`, { method: 'POST', body: { base_tree: base.tree.sha, tree } });
      const commit = await this.req(`${this.R}/git/commits`, { method: 'POST', body: { message, tree: newTree.sha, parents: [parent] } });
      try {
        await this.req(`${this.R}/git/refs/heads/${enc(branch)}`, { method: 'PATCH', body: { sha: commit.sha } });
        return commit;
      } catch (err) {
        if ((err.status === 422 || err.status === 409) && attempt < 4) continue; // branch moved (agent check-in) — rebuild on top
        throw err;
      }
    }
  }

  // ------------------------------------------------------------------ session
  async init() {
    this.user = await this.req('/user');
    this.repoInfo = await this.req(this.R, { need: 'access to this repository' });
    await this.loadConfig();
    return this;
  }
  async loadConfig() {
    const f = await this.readFile('config.json');
    this.configSha = f ? f.sha : null;
    let raw = {};
    if (f) { try { raw = JSON.parse(f.text); } catch { this.configError = 'config.json is not valid JSON'; } }
    this.rawConfig = raw;
    this.config = normalizeConfig(raw);
    this.isSetUp = !!f;
    return this.config;
  }
  whoami() { return this.user ? this.user.login : 'unknown'; }
  getConfig() { return this.config; }
  refresh() { this._tickets = null; this._comments.clear(); }

  /** Apply `mutate(config)` to the latest config.json and save it (retries once on a conflict). */
  async updateConfig(mutate, message = 'Update settings') {
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.loadConfig();
      const next = JSON.parse(JSON.stringify(this.rawConfig && Object.keys(this.rawConfig).length ? this.rawConfig : this.config));
      const cfg = normalizeConfig(next);
      mutate(cfg);
      cfg.template_version = cfg.template_version || (this.rawConfig.template_version ?? TEMPLATE_VERSION);
      try {
        const res = await this.writeFile('config.json', JSON.stringify(cfg, null, 2) + '\n', message, this.configSha);
        this.configSha = res.content.sha;
        this.rawConfig = cfg;
        this.config = normalizeConfig(cfg);
        return this.config;
      } catch (err) {
        if ((err.status === 409 || err.status === 422) && attempt === 0) continue;
        throw err;
      }
    }
    return this.config;
  }

  // ------------------------------------------------------------------ tickets
  async listTickets() {
    if (!this._tickets) {
      const issues = await this.paged(`${this.R}/issues?state=all&labels=ob:ticket&sort=updated&direction=desc`, 10);
      this._tickets = issues.filter((i) => !i.pull_request).map(ticketFromIssue);
    }
    return this._tickets;
  }

  /** Repo-wide comments, oldest first. `days` limits how far back (default 120). */
  async listAllComments({ days = 120 } = {}) {
    const key = String(days);
    if (!this._comments.has(key)) {
      const since = new Date(Date.now() - days * 86400000).toISOString();
      const p = this.paged(`${this.R}/issues/comments?sort=created&direction=desc&since=${encodeURIComponent(since)}`, 20)
        .then((list) => list.sort((a, b) => a.created_at.localeCompare(b.created_at)));
      this._comments.set(key, p);
    }
    return this._comments.get(key);
  }

  async getTicket(n) {
    const [issue, comments] = await Promise.all([
      this.req(`${this.R}/issues/${n}`),
      this.paged(`${this.R}/issues/${n}/comments`, 10),
    ]);
    return { ticket: ticketFromIssue(issue), comments };
  }

  async createTicket(f) {
    const t = { labels: [], priority: f.priority || 'P3', status: 'new', type: f.type || 'incident', client: f.client || null };
    const meta = { client: f.client || null, device: f.device || null, contact: f.contact || null, source: 'console' };
    const issue = await this.req(`${this.R}/issues`, {
      method: 'POST',
      body: { title: f.title, body: buildBody(f.description, meta), labels: labelsFor(t), assignees: f.assignee ? [f.assignee] : [] },
    });
    this.refresh();
    return ticketFromIssue(issue);
  }

  /**
   * changes: any of status, priority, type, client, assignees, title, description, device, contact.
   * Field changes are logged as an "ob-event" comment so the SLA clock can see status history.
   */
  async updateTicket(ticket, changes, { note } = {}) {
    const next = { ...ticket, ...changes };
    const body = { labels: labelsFor(next), state: next.status === 'closed' ? 'closed' : 'open' };
    if (changes.assignees) body.assignees = changes.assignees;
    if (next.status === 'closed' && ticket.status !== 'closed') body.state_reason = 'completed';
    if ('title' in changes) body.title = changes.title;
    if ('description' in changes || 'device' in changes || 'contact' in changes || 'client' in changes) {
      body.body = buildBody(next.description, { ...ticket.meta, client: next.client || null, device: next.device || null, contact: next.contact || null });
    }
    const issue = await this.req(`${this.R}/issues/${ticket.number}`, { method: 'PATCH', body });
    const logged = ['status', 'priority', 'type', 'client', 'assignees', 'device'].filter((k) => k in changes && JSON.stringify(changes[k]) !== JSON.stringify(ticket[k]));
    if (logged.length || note) {
      const evChanges = Object.fromEntries(logged.map((k) => [k, changes[k]]));
      const text = logged.map((k) => `**${k}**: ${[].concat(ticket[k] ?? '—').join(', ') || '—'} → ${[].concat(changes[k] ?? '—').join(', ') || '—'}`).join('  \n');
      await this.addComment(ticket.number, `<!-- ob-event ${JSON.stringify({ changes: evChanges })} -->\n${[text, note].filter(Boolean).join('\n\n')}`);
    }
    this.refresh();
    return ticketFromIssue(issue);
  }

  async addComment(n, body) {
    const c = await this.req(`${this.R}/issues/${n}/comments`, { method: 'POST', body: { body } });
    this._comments.clear();
    return c;
  }

  // ------------------------------------------------------------------ devices / RMM
  async listDevices() {
    const files = (await this.listDir('devices')).filter((f) => f.name.endsWith('.json'));
    return (await pool(files, 8, (f) => this.readJSONCached(f))).filter(Boolean);
  }
  async getDevice(id) { return this.readJSON(`devices/${id}.json`); }
  async getInventory(id) { return this.readJSON(`inventory/${id}.json`); }

  async listJobs(deviceId) {
    const files = (await this.listDir(`jobs/${deviceId}`)).filter((f) => f.name.endsWith('.json'));
    const jobs = await pool(files, 8, (f) => this.readJSONCached(f).catch(() => null));
    return jobs.filter(Boolean).sort((a, b) => (b.requested_at || '').localeCompare(a.requested_at || ''));
  }

  /** Queue the same library script on one or more devices (one commit). */
  async queueJobs(deviceIds, platform, script) {
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
    const files = {};
    const jobs = deviceIds.map((device) => {
      const id = `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
      const job = { id, device, platform, script, status: 'queued', requested_by: this.whoami(), requested_at: now.toISOString() };
      files[`jobs/${device}/${id}.json`] = JSON.stringify(job, null, 2) + '\n';
      return job;
    });
    await this.commitFiles(files, deviceIds.length === 1 ? `Queue ${script} on ${deviceIds[0]}` : `Queue ${script} on ${deviceIds.length} devices`);
    return jobs;
  }

  /** Remove a device's check-in, inventory and job history (one commit) and its settings. */
  async deleteDevice(id) {
    const files = {};
    if (await this.req(`${this.R}/contents/devices/${enc(id)}.json`, { allow404: true })) files[`devices/${id}.json`] = null;
    if (await this.req(`${this.R}/contents/inventory/${enc(id)}.json`, { allow404: true })) files[`inventory/${id}.json`] = null;
    for (const f of await this.listDir(`jobs/${id}`)) if (f.type === 'file') files[f.path] = null;
    if (Object.keys(files).length) await this.commitFiles(files, `Remove device ${id}`);
    await this.updateConfig((c) => { delete c.devices[id]; delete c.policy.devices[id]; }, `Remove settings for ${id}`);
  }

  // ------------------------------------------------------------------ scripts
  async listScripts(platform) {
    return (await this.listDir(`scripts/${platform}`)).filter((f) => f.type === 'file').map((f) => f.name).sort();
  }
  async getScript(platform, name) {
    const f = await this.readFile(`scripts/${platform}/${name}`);
    return f ? f.text : '';
  }
  async saveScript(platform, name, text) { await this.commitFiles({ [`scripts/${platform}/${name}`]: text }, `Script: save ${name}`); }
  async deleteScript(platform, name) { await this.deleteFile(`scripts/${platform}/${name}`, `Script: delete ${name}`); }

  // ------------------------------------------------------------------ knowledge base
  async listKB() { return (await this.listDir('kb')).filter((f) => f.name.endsWith('.md')).map((f) => f.name).sort(); }
  async getKB(name) { const f = await this.readFile(`kb/${name}`); return f ? f.text : null; }
  async saveKB(name, text) { await this.writeFile(`kb/${name}`, text, `KB: save ${name}`); }
  async deleteKB(name) { await this.deleteFile(`kb/${name}`, `KB: delete ${name}`); }

  // ------------------------------------------------------------------ repo setup / health
  /** What's missing from the data repo compared with this version of the template. */
  async repoStatus() {
    const root = await this.req(`${this.R}/contents/`, { allow404: true });
    const empty = !Array.isArray(root);
    let existing = new Map();
    if (!empty) {
      const branch = this.repoInfo.default_branch || 'main';
      const tree = await this.req(`${this.R}/git/trees/${enc(branch)}?recursive=1`, { allow404: true });
      existing = new Map(((tree && tree.tree) || []).filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]));
    }
    const missing = Object.keys(TEMPLATE_FILES).filter((p) => !existing.has(p));
    const outdated = [];
    for (const p of SYSTEM_FILES) {
      if (!existing.has(p) || !(p in TEMPLATE_FILES)) continue;
      if (existing.get(p) !== await gitBlobSha(TEMPLATE_FILES[p])) outdated.push(p);
    }
    let labelsMissing = REPO_LABELS.map((l) => l.name);
    try {
      const have = new Set((await this.paged(`${this.R}/labels`, 3)).map((l) => l.name));
      labelsMissing = labelsMissing.filter((n) => !have.has(n));
    } catch { /* reported by health() */ }
    const templateVersion = Number(this.rawConfig && this.rawConfig.template_version) || (this.isSetUp ? 1 : 0);
    return { empty, missing, outdated, labelsMissing, templateVersion, current: TEMPLATE_VERSION, upToDate: !missing.length && !outdated.length && !labelsMissing.length };
  }

  /** Create or upgrade the data repo from the bundled template. Never overwrites your config, scripts or articles. */
  async setupRepo(onStep = () => {}) {
    const status = await this.repoStatus();
    if (status.empty) {
      onStep('Creating the first commit');
      await this.writeFile('README.md', TEMPLATE_FILES['README.md'], 'Initialize OpsBeacon data repo', null);
      this.repoInfo = await this.req(this.R);
    }
    const st = status.empty ? await this.repoStatus() : status;
    const files = {};
    for (const p of [...st.missing, ...st.outdated]) files[p] = TEMPLATE_FILES[p];
    if (files['config.json']) {
      const cfg = JSON.parse(files['config.json']);
      if (this.user && !cfg.technicians.length) cfg.technicians = [{ login: this.user.login, name: this.user.name || '' }];
      cfg.template_version = TEMPLATE_VERSION;
      files['config.json'] = JSON.stringify(cfg, null, 2) + '\n';
    }
    if (Object.keys(files).length) {
      onStep(`Adding ${Object.keys(files).length} files (monitor, scripts, knowledge base, settings)`);
      try {
        await this.commitFiles(files, st.missing.length === Object.keys(TEMPLATE_FILES).length - 1 ? 'Set up OpsBeacon data repo' : 'Update OpsBeacon data repo');
      } catch (err) {
        if (err.status === 403 || err.status === 404 || err.status === 422) {
          err.friendly = `${err.friendly} Setting up needs these token permissions, all "Read and write": Contents, Issues, Workflows (and Actions for the Run-now button).`;
        }
        throw err;
      }
    }
    if (st.labelsMissing.length) {
      onStep(`Creating ${st.labelsMissing.length} ticket labels`);
      for (const l of REPO_LABELS.filter((x) => st.labelsMissing.includes(x.name))) {
        try { await this.req(`${this.R}/labels`, { method: 'POST', body: l }); } catch (err) { if (err.status !== 422) throw err; }
      }
    }
    await this.loadConfig();
    if ((Number(this.rawConfig.template_version) || 0) < TEMPLATE_VERSION) {
      await this.updateConfig((c) => { c.template_version = TEMPLATE_VERSION; }, 'Mark data repo as template v' + TEMPLATE_VERSION);
    }
    onStep('Done');
    return this.repoStatus();
  }

  async monitorStatus() {
    try {
      const r = await this.req(`${this.R}/actions/workflows/monitor.yml/runs?per_page=1`, { allow404: true });
      if (!r) return { state: 'missing' };
      const run = r.workflow_runs && r.workflow_runs[0];
      return run ? { state: 'ok', status: run.status, conclusion: run.conclusion, at: run.created_at, url: run.html_url } : { state: 'never' };
    } catch (err) {
      return { state: err.status === 403 ? 'no-permission' : 'error', error: err };
    }
  }
  async runMonitor() {
    const branch = (this.repoInfo && this.repoInfo.default_branch) || 'main';
    await this.req(`${this.R}/actions/workflows/monitor.yml/dispatches`, { method: 'POST', body: { ref: branch } });
  }

  /** Plain-language checklist for Settings → Health. */
  async health() {
    const out = [];
    const add = (name, ok, detail, fix) => out.push({ name, ok, detail, fix });
    add('Repository', true, `${this.repo} (${this.repoInfo.private ? 'private' : 'PUBLIC'})`);
    if (!this.repoInfo.private) add('Privacy', false, 'This repo is public, so device details and tickets are visible to anyone.', 'Make it private: repo Settings → General → Danger zone → Change visibility.');
    add('Settings file', this.isSetUp && !this.configError, this.configError || (this.isSetUp ? 'config.json found' : 'config.json missing'), this.isSetUp ? null : 'Run "Set up / update data repo" below.');
    try { await this.req(`${this.R}/issues?per_page=1`); add('Tickets (Issues)', true, 'Can read tickets'); } catch (err) { add('Tickets (Issues)', false, err.friendly); }
    const mon = await this.monitorStatus();
    const monText = {
      ok: mon.at ? `Last run ${new Date(mon.at).toLocaleString()} — ${mon.conclusion || mon.status}` : '',
      never: 'Workflow found but has not run yet', missing: 'Monitor workflow not found',
      'no-permission': 'Add "Actions: Read and write" to the token to see and start monitor runs', error: mon.error && mon.error.friendly,
    }[mon.state];
    add('Alert monitor', mon.state === 'ok' && mon.conclusion !== 'failure', monText, mon.state === 'missing' ? 'Run "Set up / update data repo" below.' : null);
    const st = await this.repoStatus();
    add('Template', st.upToDate, st.upToDate ? `Up to date (v${st.current})` : `${st.missing.length} missing, ${st.outdated.length} outdated file(s), ${st.labelsMissing.length} missing label(s)`, st.upToDate ? null : 'Run "Set up / update data repo" below.');
    if (this.rate) add('API usage', this.rate.remaining > 200, `${this.rate.remaining} of ${this.rate.limit} requests left this hour`);
    return out;
  }
}

/** Git blob SHA-1 of a text file, to tell whether a repo file matches the template. */
export async function gitBlobSha(text) {
  const bytes = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head); all.set(bytes, head.length);
  const digest = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
