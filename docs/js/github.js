// OpsBeacon — live backend. Everything is stored in a (private) GitHub repo:
//   Issues                -> tickets
//   config.json           -> companies, technicians, SLA policy
//   devices/<id>.json     -> latest agent check-in (+ short metric history)
//   jobs/<id>/<job>.json  -> queued / finished script runs
//   scripts/<os>/*        -> script library agents are allowed to run
//   kb/*.md               -> knowledge base
import { ticketFromIssue, buildBody, labelsFor, DEFAULT_SLA } from './model.js';

const API = 'https://api.github.com';

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob((b64 || '').replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export class GitHubBackend {
  constructor({ repo, token }) {
    this.repo = repo;
    this.token = token;
    this.mode = 'live';
    this._tickets = null;
    this._comments = null;
  }

  async req(path, { method = 'GET', body, accept, allow404 = false } = {}) {
    const res = await fetch(path.startsWith('http') ? path : API + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: accept || 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).message || msg; } catch { /* ignore */ }
      throw new Error(`GitHub ${res.status}: ${msg} (${method} ${path})`);
    }
    if (res.status === 204) return null;
    return res.json();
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

  // ---- files ----
  async readFile(path) {
    const f = await this.req(`/repos/${this.repo}/contents/${encodeURI(path)}`, { allow404: true });
    if (!f) return null;
    return { text: b64decode(f.content), sha: f.sha };
  }
  async readJSON(path) {
    const f = await this.readFile(path);
    return f ? JSON.parse(f.text) : null;
  }
  async listDir(path) {
    const d = await this.req(`/repos/${this.repo}/contents/${encodeURI(path)}`, { allow404: true });
    return Array.isArray(d) ? d : [];
  }
  async writeFile(path, text, message) {
    const existing = await this.req(`/repos/${this.repo}/contents/${encodeURI(path)}`, { allow404: true });
    return this.req(`/repos/${this.repo}/contents/${encodeURI(path)}`, {
      method: 'PUT',
      body: { message, content: b64encode(text), ...(existing ? { sha: existing.sha } : {}) },
    });
  }

  // ---- session ----
  async init() {
    this.user = await this.req('/user');
    const repo = await this.req(`/repos/${this.repo}`);
    this.repoInfo = repo;
    this.config = (await this.readJSON('config.json')) || {};
    this.config.sla = { ...DEFAULT_SLA, ...(this.config.sla || {}) };
    return this;
  }
  whoami() { return this.user ? this.user.login : 'unknown'; }
  getConfig() { return this.config; }
  refresh() { this._tickets = null; this._comments = null; }

  // ---- tickets ----
  async listTickets() {
    if (!this._tickets) {
      const issues = await this.paged(`/repos/${this.repo}/issues?state=all&labels=ob:ticket&sort=created&direction=desc`, 5);
      this._tickets = issues.filter((i) => !i.pull_request).map(ticketFromIssue);
    }
    return this._tickets;
  }

  async listAllComments() {
    if (!this._comments) {
      this._comments = await this.paged(`/repos/${this.repo}/issues/comments?sort=created&direction=asc`, 10);
    }
    return this._comments;
  }

  async getTicket(n) {
    const [issue, comments] = await Promise.all([
      this.req(`/repos/${this.repo}/issues/${n}`),
      this.paged(`/repos/${this.repo}/issues/${n}/comments`, 5),
    ]);
    return { ticket: ticketFromIssue(issue), comments };
  }

  async createTicket(f) {
    const t = {
      labels: [], priority: f.priority, status: 'new', type: f.type, client: f.client || null,
    };
    const meta = { client: f.client || null, device: f.device || null, contact: f.contact || null, source: 'console' };
    const issue = await this.req(`/repos/${this.repo}/issues`, {
      method: 'POST',
      body: {
        title: f.title,
        body: buildBody(f.description, meta),
        labels: labelsFor(t),
        assignees: f.assignee ? [f.assignee] : [],
      },
    });
    this.refresh();
    return ticketFromIssue(issue);
  }

  async updateTicket(ticket, changes) {
    const next = { ...ticket, ...changes };
    const body = {
      labels: labelsFor(next),
      state: next.status === 'closed' ? 'closed' : 'open',
    };
    if (changes.assignees) body.assignees = changes.assignees;
    if (next.status === 'closed') body.state_reason = 'completed';
    const issue = await this.req(`/repos/${this.repo}/issues/${ticket.number}`, { method: 'PATCH', body });
    const diffs = Object.keys(changes).filter((k) => JSON.stringify(changes[k]) !== JSON.stringify(ticket[k]));
    if (diffs.length) {
      const text = diffs.map((k) => `**${k}**: ${[].concat(ticket[k] ?? '—').join(', ')} → ${[].concat(changes[k] ?? '—').join(', ')}`).join('  \n');
      await this.addComment(ticket.number, `<!-- ob-event ${JSON.stringify({ changes })} -->\n${text}`);
    }
    this.refresh();
    return ticketFromIssue(issue);
  }

  async addComment(n, body) {
    const c = await this.req(`/repos/${this.repo}/issues/${n}/comments`, { method: 'POST', body: { body } });
    this._comments = null;
    return c;
  }

  // ---- devices / RMM ----
  async listDevices() {
    const files = (await this.listDir('devices')).filter((f) => f.name.endsWith('.json'));
    const devices = await Promise.all(files.map((f) => this.readJSON(f.path).catch(() => null)));
    return devices.filter(Boolean);
  }
  async getDevice(id) { return this.readJSON(`devices/${id}.json`); }

  async listJobs(deviceId) {
    const files = (await this.listDir(`jobs/${deviceId}`)).filter((f) => f.name.endsWith('.json'));
    const jobs = await Promise.all(files.map((f) => this.readJSON(f.path).catch(() => null)));
    return jobs.filter(Boolean).sort((a, b) => (b.requested_at || '').localeCompare(a.requested_at || ''));
  }

  async queueJob(deviceId, platform, script) {
    const id = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6);
    const job = {
      id, device: deviceId, platform, script, status: 'queued',
      requested_by: this.whoami(), requested_at: new Date().toISOString(),
    };
    await this.writeFile(`jobs/${deviceId}/${id}.json`, JSON.stringify(job, null, 2), `Queue ${script} on ${deviceId}`);
    return job;
  }

  async listScripts(platform) {
    return (await this.listDir(`scripts/${platform}`)).filter((f) => f.type === 'file').map((f) => f.name);
  }
  async getScript(platform, name) {
    const f = await this.readFile(`scripts/${platform}/${name}`);
    return f ? f.text : '';
  }

  // ---- knowledge base ----
  async listKB() {
    return (await this.listDir('kb')).filter((f) => f.name.endsWith('.md')).map((f) => f.name);
  }
  async getKB(name) {
    const f = await this.readFile(`kb/${name}`);
    return f ? f.text : null;
  }
  async saveKB(name, text) {
    await this.writeFile(`kb/${name}`, text, `KB: update ${name}`);
  }
}
