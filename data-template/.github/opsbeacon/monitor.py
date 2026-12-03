#!/usr/bin/env python3
"""OpsBeacon monitor - runs in GitHub Actions inside the private data repo.

Every run:
  * Reads devices/*.json (written by agents) from the checked-out repo.
  * Works out the active alerts: each device's own alerts, plus "offline"
    when a device hasn't checked in for `offline_minutes`.
  * Opens a ticket (GitHub Issue) for each new alert, de-duplicated by
    alert key, and auto-resolves alert tickets once the condition clears.
  * Checks every open ticket's SLA clocks and labels breaches.

Standard library only. Uses GITHUB_TOKEN / GITHUB_REPOSITORY from Actions.
"""
import glob
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone

API = os.environ.get("OPSBEACON_API_URL", "https://api.github.com")
DEFAULT_SLA = {
    "P1": {"response": 15, "resolve": 240},
    "P2": {"response": 60, "resolve": 480},
    "P3": {"response": 240, "resolve": 1440},
    "P4": {"response": 480, "resolve": 4320},
}
SEVERITY_PRIORITY = {"critical": "P2", "warning": "P3"}
META_RE = re.compile(r"<!--\s*opsbeacon\s+(\{.*?\})\s*-->", re.S)


def parse_time(s):
    return datetime.strptime(s.replace("Z", "+00:00")[:25], "%Y-%m-%dT%H:%M:%S%z") if s else None


def minutes_between(a, b):
    return (b - a).total_seconds() / 60.0


def fmt_minutes(m):
    m = int(round(m))
    d, rem = divmod(m, 1440)
    h, mm = divmod(rem, 60)
    return f"{d}d {h}h" if d else f"{h}h {mm}m" if h else f"{mm}m"


def parse_meta(body):
    m = META_RE.search(body or "")
    if not m:
        return {}
    try:
        return json.loads(m.group(1))
    except ValueError:
        return {}


def label_names(issue):
    return [l["name"] if isinstance(l, dict) else l for l in issue.get("labels", [])]


def label_value(labels, prefix):
    for l in labels:
        if l.startswith(prefix + ":"):
            return l[len(prefix) + 1:]
    return None


# ------------------------------------------------------------------ pure logic (unit tested)

def active_alerts(devices, now, offline_minutes=15):
    """Return {alert_key: alert} for every device."""
    out = {}
    for d in devices:
        if d.get("retired"):
            continue
        dev_id = d.get("id")
        seen = parse_time(d.get("last_seen"))
        base = {"device": dev_id, "client": d.get("client"), "hostname": d.get("hostname") or dev_id}
        if not seen or minutes_between(seen, now) > offline_minutes:
            ago = f"for {fmt_minutes(minutes_between(seen, now))}" if seen else "ever"
            out[f"{dev_id}:offline"] = {**base, "check": "offline", "severity": "critical",
                                        "message": f"{base['hostname']} has not checked in {ago}"}
            continue
        for a in d.get("alerts") or []:
            key = f"{dev_id}:{a.get('check')}"
            out[key] = {**base, "check": a.get("check"), "severity": a.get("severity", "warning"),
                        "message": a.get("message", a.get("check"))}
    return out


def plan_alert_actions(active, open_alert_issues):
    """Decide what to open, close and annotate.

    open_alert_issues: list of issues (dicts) labelled type:alert and still open.
    Returns dict(create=[alert], close=[issue], cleared_note=[issue]).
    """
    by_key = {}
    for iss in open_alert_issues:
        key = parse_meta(iss.get("body")).get("alert_key")
        if key:
            by_key.setdefault(key, iss)
    create = [dict(a, key=k) for k, a in active.items() if k not in by_key]
    close, note = [], []
    for key, iss in by_key.items():
        if key in active:
            continue
        labels = label_names(iss)
        if "alert:cleared" in labels:
            continue
        # Untouched alert tickets close themselves; ones a tech is working get a note instead.
        if (label_value(labels, "status") or "new") == "new" and not iss.get("assignees"):
            close.append(iss)
        else:
            note.append(iss)
    return {"create": create, "close": close, "cleared_note": note}


def alert_title(a):
    msg = a["message"]
    return msg if a["device"] and a["device"].lower() in msg.lower() else f"{msg} on {a['device']}"


def alert_issue_payload(a, priorities=None):
    pri = (priorities or SEVERITY_PRIORITY).get(a["severity"], "P3")
    meta = {"client": a.get("client"), "device": a["device"], "alert_key": a["key"], "source": "monitor",
            "severity": a["severity"]}
    labels = ["ob:ticket", "type:alert", f"priority:{pri}", "status:new"]
    if a.get("client"):
        labels.append(f"client:{a['client']}")
    body = (f"<!-- opsbeacon {json.dumps(meta)} -->\n"
            f"Raised automatically by the OpsBeacon monitor.\n\n"
            f"**Device:** {a['device']}\n**Check:** {a['check']}\n**Severity:** {a['severity']}\n"
            f"**Message:** {a['message']}\n\n"
            f"This ticket closes itself when the condition clears, unless someone has picked it up.")
    return {"title": alert_title(a)[:250], "body": body, "labels": labels}


def is_bot(user):
    return bool(user) and (user.get("type") == "Bot" or str(user.get("login", "")).endswith("[bot]"))


def sla_breach(issue, comments, now, policy=None):
    """Return a human-readable breach description, or None."""
    policy = {**DEFAULT_SLA, **(policy or {})}
    labels = label_names(issue)
    pri = label_value(labels, "priority") or "P3"
    p = policy.get(pri, DEFAULT_SLA["P3"])
    created = parse_time(issue["created_at"])
    age = minutes_between(created, now)
    human = sorted(c["created_at"] for c in comments if not is_bot(c.get("user")))
    status = label_value(labels, "status") or "new"
    if status == "resolved":
        return None
    if human:
        if minutes_between(created, parse_time(human[0])) > p["response"]:
            return f"First response took {fmt_minutes(minutes_between(created, parse_time(human[0])))} (target {fmt_minutes(p['response'])})"
    elif age > p["response"]:
        return f"No response after {fmt_minutes(age)} (target {fmt_minutes(p['response'])})"
    if age > p["resolve"]:
        return f"Open for {fmt_minutes(age)} (resolution target {fmt_minutes(p['resolve'])})"
    return None


# ------------------------------------------------------------------ GitHub I/O

class GitHub:
    def __init__(self, repo, token):
        self.repo, self.token = repo, token

    def req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(f"{API}{path}", data=data, method=method, headers={
            "Authorization": f"Bearer {self.token}", "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "opsbeacon-monitor",
            **({"Content-Type": "application/json"} if data else {})})
        try:
            with urllib.request.urlopen(r, timeout=30) as resp:
                raw = resp.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"GitHub {e.code} {method} {path}: {e.read().decode()[:300]}") from None

    def paged(self, path, pages=10):
        out = []
        for page in range(1, pages + 1):
            sep = "&" if "?" in path else "?"
            batch = self.req("GET", f"{path}{sep}per_page=100&page={page}")
            out.extend(batch)
            if len(batch) < 100:
                break
        return [i for i in out if "pull_request" not in i]


def load_devices(root):
    devices = []
    for f in sorted(glob.glob(os.path.join(root, "devices", "*.json"))):
        try:
            with open(f) as fh:
                devices.append(json.load(fh))
        except (OSError, ValueError) as e:
            print(f"skip {f}: {e}")
    return devices


def main():
    root = os.environ.get("GITHUB_WORKSPACE", ".")
    repo, token = os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_TOKEN"]
    run_id = os.environ.get("GITHUB_RUN_NUMBER", "?")
    cfg = {}
    if os.path.exists(os.path.join(root, "config.json")):
        with open(os.path.join(root, "config.json")) as fh:
            cfg = json.load(fh)
    now = datetime.now(timezone.utc)
    gh = GitHub(repo, token)

    devices = load_devices(root)
    active = active_alerts(devices, now, cfg.get("offline_minutes", 15))
    open_alerts = gh.paged(f"/repos/{repo}/issues?state=open&labels=type:alert")
    plan = plan_alert_actions(active, open_alerts)
    print(f"{len(devices)} devices, {len(active)} active alerts, {len(open_alerts)} open alert tickets")

    for a in plan["create"]:
        issue = gh.req("POST", f"/repos/{repo}/issues", alert_issue_payload(a, cfg.get("alert_priority")))
        gh.req("POST", f"/repos/{repo}/issues/{issue['number']}/comments", {"body": f"Alert opened by monitor run #{run_id}."})
        print(f"opened #{issue['number']}: {issue['title']}")
    stamp = now.strftime("%Y-%m-%d %H:%M UTC")
    for iss in plan["close"]:
        gh.req("POST", f"/repos/{repo}/issues/{iss['number']}/comments", {"body": f"✅ Condition cleared at {stamp} — auto-resolved by monitor run #{run_id}."})
        labels = [l for l in label_names(iss) if not l.startswith("status:")] + ["alert:cleared"]
        gh.req("PATCH", f"/repos/{repo}/issues/{iss['number']}", {"state": "closed", "state_reason": "completed", "labels": labels})
        print(f"closed #{iss['number']}")
    for iss in plan["cleared_note"]:
        gh.req("POST", f"/repos/{repo}/issues/{iss['number']}/comments", {"body": f"✅ Condition cleared at {stamp}. Left open because it's being worked — close it when you're done."})
        gh.req("POST", f"/repos/{repo}/issues/{iss['number']}/labels", {"labels": ["alert:cleared"]})
        print(f"noted cleared on #{iss['number']}")

    # SLA
    policy = cfg.get("sla")
    tickets = gh.paged(f"/repos/{repo}/issues?state=open&labels=ob:ticket")
    breached = 0
    for iss in tickets:
        if "sla:breached" in label_names(iss):
            continue
        comments = gh.paged(f"/repos/{repo}/issues/{iss['number']}/comments", pages=3) if iss.get("comments") else []
        why = sla_breach(iss, comments, now, policy)
        if why:
            gh.req("POST", f"/repos/{repo}/issues/{iss['number']}/labels", {"labels": ["sla:breached"]})
            gh.req("POST", f"/repos/{repo}/issues/{iss['number']}/comments", {"body": f"⚠️ **SLA breached** — {why}."})
            breached += 1
            print(f"SLA breach on #{iss['number']}: {why}")
    print(f"done: {len(plan['create'])} opened, {len(plan['close'])} closed, {breached} new SLA breaches")
    return 0


if __name__ == "__main__":
    sys.exit(main())
