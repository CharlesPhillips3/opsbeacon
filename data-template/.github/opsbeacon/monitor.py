#!/usr/bin/env python3
"""OpsBeacon monitor - runs in GitHub Actions inside the private data repo.

Every run:
  * Reads devices/*.json (written by agents) from the checked-out repo.
  * Works out active alerts: each device's own alerts, plus "offline" when a
    device hasn't checked in for `offline_minutes`. Retired devices are skipped;
    devices in maintenance mode never get new alert tickets.
  * Opens one ticket per alert (de-duplicated by alert key). Reopens a recently
    closed ticket instead of making a new one when an alert flaps. Raises the
    priority when an alert escalates to critical. Optionally assigns and
    @mentions technicians (GitHub then notifies them, including GitHub Mobile).
  * Auto-resolves alert tickets once the condition clears (tickets someone has
    picked up get a note instead).
  * Checks every open ticket's SLA (business hours + pause-while-waiting aware,
    identical to the console) and labels breaches.
  * Closes tickets left in "resolved" with no activity for N days.

Standard library only. Uses GITHUB_TOKEN / GITHUB_REPOSITORY from Actions.
"""
import glob
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover - Python < 3.9
    ZoneInfo = None

VERSION = "2.0.0"
API = os.environ.get("OPSBEACON_API_URL", "https://api.github.com")
PRIORITIES = ["P1", "P2", "P3", "P4"]
DEFAULT_SLA = {
    "P1": {"response": 15, "resolve": 240},
    "P2": {"response": 60, "resolve": 480},
    "P3": {"response": 240, "resolve": 1440},
    "P4": {"response": 480, "resolve": 4320},
}
DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
META_RE = re.compile(r"<!--\s*opsbeacon\s+(\{.*?\})\s*-->", re.S)
EVENT_RE = re.compile(r"<!--\s*ob-event\s+(\{.*?\})\s*-->", re.S)
MIN = 60000.0
INF = float("inf")


# ------------------------------------------------------------------ small helpers

def parse_time(s):
    """ISO-8601 -> epoch milliseconds (int), or None."""
    if not s:
        return None
    s = s.strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        dt = datetime.strptime(s[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(round(dt.timestamp() * 1000))


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def fmt_minutes(m):
    if m is None or m in (INF, -INF):
        return "—"
    neg = m < 0
    m = int(round(abs(m)))
    d, rem = divmod(m, 1440)
    h, mm = divmod(rem, 60)
    s = f"{d}d {h}h" if d else f"{h}h {mm}m" if h else f"{mm}m"
    return "-" + s if neg else s


def parse_meta(body):
    m = META_RE.search(body or "")
    if not m:
        return {}
    try:
        return json.loads(m.group(1))
    except ValueError:
        return {}


def parse_event(body):
    m = EVENT_RE.search(body or "")
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except ValueError:
        return None


def label_names(issue):
    return [l["name"] if isinstance(l, dict) else l for l in issue.get("labels", [])]


def label_value(labels, prefix):
    for l in labels:
        if l.startswith(prefix + ":"):
            return l[len(prefix) + 1:]
    return None


def is_bot(user):
    return bool(user) and (user.get("type") == "Bot" or str(user.get("login", "")).endswith("[bot]"))


# ------------------------------------------------------------------ config (mirrors model.js normalizeConfig)

def normalize_config(raw):
    c = json.loads(json.dumps(raw)) if isinstance(raw, dict) else {}
    c["offline_minutes"] = c.get("offline_minutes") if isinstance(c.get("offline_minutes"), (int, float)) and c["offline_minutes"] > 0 else 15
    sla = {}
    for p in PRIORITIES:
        sla[p] = {**DEFAULT_SLA[p], **((c.get("sla") or {}).get(p) or {})}
    c["sla"] = sla
    tz = c.get("timezone") or "America/Detroit"
    c["business_hours"] = {"enabled": False, "timezone": tz, "days": ["mon", "tue", "wed", "thu", "fri"],
                           "start": "08:00", "end": "17:00", "holidays": [], **(c.get("business_hours") or {})}
    if not isinstance(c.get("pause_statuses"), list):
        c["pause_statuses"] = ["waiting"]
    if c.get("auto_close_resolved_days") is None:
        c["auto_close_resolved_days"] = 3
    alerts = c.get("alerts") if isinstance(c.get("alerts"), dict) else {}
    c["alerts"] = {"assign_to": None, "mention": [], "mention_on": ["critical"], "auto_close": True,
                   "reopen_window_hours": 24, **alerts,
                   "priority": {"critical": "P2", "warning": "P3", **(c.get("alert_priority") or {}), **(alerts.get("priority") or {})}}
    c["devices"] = c.get("devices") if isinstance(c.get("devices"), dict) else {}
    return c


# ------------------------------------------------------------------ calendar (mirrors docs/js/calendar.js)

def valid_tz(tz):
    if not tz or ZoneInfo is None:
        return False
    try:
        ZoneInfo(tz)
        return True
    except Exception:
        return False


def _parse_hm(s, fallback):
    m = re.match(r"^(\d{1,2}):(\d{2})$", str(s or "").strip())
    if not m:
        return fallback
    v = int(m.group(1)) * 60 + int(m.group(2))
    return v if 0 <= v <= 1440 else fallback


def normalize_calendar(bh):
    if not bh or not bh.get("enabled"):
        return None
    tz = bh.get("timezone") if valid_tz(bh.get("timezone")) else "UTC"
    if ZoneInfo is None:
        return None
    days = set()
    for d in bh.get("days") or ["mon", "tue", "wed", "thu", "fri"]:
        key = str(d)[:3].lower()
        if key in DAY_NAMES:
            days.add(DAY_NAMES.index(key))
    start = _parse_hm(bh.get("start"), 480)
    end = _parse_hm(bh.get("end"), 1020)
    if not days or end <= start:
        return None
    return {"tz": tz, "days": days, "start": start, "end": end, "holidays": set(str(h) for h in bh.get("holidays") or [])}


def _zoned_to_utc(day, minutes, tz):
    dt = datetime(day.year, day.month, day.day, minutes // 60, minutes % 60, tzinfo=ZoneInfo(tz))
    return int(round(dt.timestamp() * 1000))


def _local_day(ms, tz):
    dt = datetime.fromtimestamp(ms / 1000, ZoneInfo(tz))
    return date(dt.year, dt.month, dt.day)


def _window(day, cal):
    dow = (day.weekday() + 1) % 7  # Python Monday=0 -> JS Sunday=0
    if dow not in cal["days"] or day.isoformat() in cal["holidays"]:
        return None
    return _zoned_to_utc(day, cal["start"], cal["tz"]), _zoned_to_utc(day, cal["end"], cal["tz"])


def calendar_minutes(a, b, cal):
    if not (b > a):
        return 0
    if not cal:
        return (b - a) / MIN
    total = 0
    first = _local_day(a, cal["tz"])
    span = (_local_day(b, cal["tz"]) - first).days
    for i in range(0, min(span, 3700) + 1):
        w = _window(first + timedelta(days=i), cal)
        if not w:
            continue
        lo = max(w[0], a)
        hi = min(w[1], b)
        if hi > lo:
            total += (hi - lo) / MIN
    return total


def add_calendar_minutes(start, minutes, cal):
    if not cal:
        return start + minutes * MIN
    if minutes <= 0:
        return start
    left = minutes * MIN
    day = _local_day(start, cal["tz"])
    for _ in range(3700):
        w = _window(day, cal)
        day = day + timedelta(days=1)
        if not w:
            continue
        frm = max(w[0], start)
        avail = w[1] - frm
        if avail <= 0:
            continue
        if left <= avail:
            return frm + left
        left -= avail
    return None


def overlap_minutes(a, b, intervals, cal):
    total = 0
    for s, e in intervals:
        lo = max(a, s)
        hi = min(b, e)
        if hi > lo:
            total += calendar_minutes(lo, hi, cal)
    return total


# ------------------------------------------------------------------ SLA (mirrors model.js slaState)

def ticket_from_issue(issue):
    labels = label_names(issue)
    closed = issue.get("state") == "closed"
    return {
        "number": issue.get("number"),
        "priority": label_value(labels, "priority") or "P3",
        "status": "closed" if closed else (label_value(labels, "status") or "new"),
        "created": issue.get("created_at"),
        "updated": issue.get("updated_at"),
        "closedAt": issue.get("closed_at"),
    }


def first_response_at(comments):
    human = sorted(c["created_at"] for c in comments if not is_bot(c.get("user")))
    return human[0] if human else None


def status_timeline(ticket, comments):
    out = [{"at": parse_time(ticket["created"]), "status": "new"}]
    events = []
    for c in comments:
        ev = parse_event(c.get("body"))
        if ev and isinstance(ev.get("changes"), dict) and isinstance(ev["changes"].get("status"), str):
            events.append((parse_time(c["created_at"]), ev["changes"]["status"]))
    events.sort(key=lambda x: x[0])
    for at, st in events:
        out.append({"at": at, "status": st})
    closed_at = parse_time(ticket.get("closedAt"))
    if ticket["status"] == "closed" and closed_at and out[-1]["status"] != "closed":
        out.append({"at": max(closed_at, out[-1]["at"]), "status": "closed"})
    return out


def sla_calendar_for(config, priority):
    cal = normalize_calendar((config or {}).get("business_hours"))
    if not cal:
        return None
    mode = ((config.get("sla") or {}).get(priority) or {}).get("calendar") or ("24x7" if priority == "P1" else "business")
    return cal if mode == "business" else None


def sla_state(ticket, config, comments, now):
    sla = {**DEFAULT_SLA, **((config or {}).get("sla") or {})}
    target = {**DEFAULT_SLA.get(ticket["priority"], DEFAULT_SLA["P3"]), **(sla.get(ticket["priority"]) or {})}
    cal = sla_calendar_for(config or {}, ticket["priority"])
    created = parse_time(ticket["created"])
    timeline = status_timeline(ticket, comments)
    ps = (config or {}).get("pause_statuses")
    pause_set = set(ps if isinstance(ps, list) else ["waiting"]) | {"resolved", "closed"}
    done = ticket["status"] in ("resolved", "closed")

    paused = []
    for i, t in enumerate(timeline):
        if t["status"] not in pause_set:
            continue
        end = timeline[i + 1]["at"] if i + 1 < len(timeline) else INF
        paused.append((t["at"], end))
    resolved_at = None
    if done:
        for t in reversed(timeline):
            if t["status"] in ("resolved", "closed"):
                resolved_at = t["at"]
            else:
                break
        if resolved_at is None:
            resolved_at = parse_time(ticket.get("closedAt")) or parse_time(ticket.get("updated")) or now

    fr = first_response_at(comments)
    resp_at = parse_time(fr) if fr else (resolved_at if done else None)
    response = {"target": target["response"], "calendar": "business" if cal else "24x7"}
    if resp_at is not None:
        response["elapsed"] = calendar_minutes(created, resp_at, cal)
        response.update(met=True, breached=response["elapsed"] > target["response"],
                        remaining=target["response"] - response["elapsed"], due=None)
    else:
        response["elapsed"] = calendar_minutes(created, now, cal)
        response["remaining"] = target["response"] - response["elapsed"]
        response.update(met=False, breached=response["remaining"] < 0,
                        due=add_calendar_minutes(created, target["response"], cal))

    resolve = {"target": target["resolve"], "calendar": response["calendar"]}
    end = resolved_at if resolved_at is not None else now
    pauses = [(s, min(e, end)) for s, e in paused if min(e, end) > s]
    resolve["elapsed"] = max(0, calendar_minutes(created, end, cal) - overlap_minutes(created, end, pauses, cal))
    resolve["remaining"] = target["resolve"] - resolve["elapsed"]
    if resolved_at is not None:
        resolve.update(met=True, breached=resolve["elapsed"] > target["resolve"], paused=False, due=None)
    else:
        is_paused = ticket["status"] in pause_set
        resolve.update(met=False, breached=resolve["remaining"] < 0, paused=is_paused,
                       due=add_calendar_minutes(now, resolve["remaining"], cal) if (not is_paused and resolve["remaining"] >= 0) else None)
    return {"response": response, "resolve": resolve}


def sla_breach(issue, comments, now, config=None):
    """Human-readable breach description for an open ticket, or None."""
    t = ticket_from_issue(issue)
    if t["status"] in ("resolved", "closed"):
        return None
    s = sla_state(t, config or {}, comments, now)
    r, f = s["response"], s["resolve"]
    hours = " (business hours)" if r["calendar"] == "business" else ""
    if r["breached"] and not r["met"]:
        return f"No response after {fmt_minutes(r['elapsed'])}{hours} (target {fmt_minutes(r['target'])})"
    if r["breached"] and r["met"]:
        return f"First response took {fmt_minutes(r['elapsed'])}{hours} (target {fmt_minutes(r['target'])})"
    if f["breached"]:
        return f"Open for {fmt_minutes(f['elapsed'])}{hours} not counting paused time (resolution target {fmt_minutes(f['target'])})"
    return None


# ------------------------------------------------------------------ alerts (pure logic, unit tested)

def device_meta(cfg, dev_id):
    return (cfg.get("devices") or {}).get(dev_id) or {}


def in_maintenance(meta, now):
    until = parse_time(meta.get("maintenance_until")) if meta.get("maintenance_until") else None
    return bool(until and until > now)


def active_alerts(devices, now, cfg):
    """Return {alert_key: alert} for every device. `now` is epoch ms."""
    out = {}
    offline = cfg.get("offline_minutes", 15)
    for d in devices:
        dev_id = d.get("id")
        meta = device_meta(cfg, dev_id)
        if d.get("retired") or meta.get("retired"):
            continue
        suppressed = in_maintenance(meta, now)
        seen = parse_time(d.get("last_seen"))
        base = {"device": dev_id, "client": d.get("client"), "hostname": d.get("hostname") or dev_id, "suppressed": suppressed}
        if not seen or (now - seen) / MIN > offline:
            ago = f"for {fmt_minutes((now - seen) / MIN)}" if seen else "ever"
            out[f"{dev_id}:offline"] = {**base, "check": "offline", "severity": "critical",
                                        "message": f"{base['hostname']} has not checked in {ago}"}
            continue
        for a in d.get("alerts") or []:
            out[f"{dev_id}:{a.get('check')}"] = {**base, "check": a.get("check"), "severity": a.get("severity", "warning"),
                                                "message": a.get("message", a.get("check"))}
    return out


def _priority_rank(p):
    return PRIORITIES.index(p) if p in PRIORITIES else 2


def plan_alert_actions(active, open_alert_issues, recently_closed=(), cfg=None, now=None):
    """Decide what to do with alert tickets.

    active: {key: alert} (alerts with suppressed=True never open/reopen tickets and keep theirs open).
    Returns dict(create=[alert], reopen=[(issue, alert)], escalate=[(issue, alert, priority)],
                 close=[issue], cleared_note=[issue]).
    """
    cfg = cfg or normalize_config({})
    by_key = {}
    for iss in open_alert_issues:
        key = parse_meta(iss.get("body")).get("alert_key")
        if key:
            by_key.setdefault(key, iss)
    closed_by_key = {}
    for iss in sorted(recently_closed, key=lambda i: i.get("closed_at") or "", reverse=True):
        key = parse_meta(iss.get("body")).get("alert_key")
        if key and key not in closed_by_key:
            closed_by_key[key] = iss
    prio_map = cfg["alerts"]["priority"]
    create, reopen, escalate, close, note = [], [], [], [], []
    for key, a in active.items():
        if key in by_key:
            iss = by_key[key]
            want = prio_map.get(a["severity"], "P3")
            have = label_value(label_names(iss), "priority") or "P3"
            if not a.get("suppressed") and _priority_rank(want) < _priority_rank(have):
                escalate.append((iss, dict(a, key=key), want))
            continue
        if a.get("suppressed"):
            continue
        if key in closed_by_key:
            reopen.append((closed_by_key[key], dict(a, key=key)))
        else:
            create.append(dict(a, key=key))
    for key, iss in by_key.items():
        if key in active:
            continue
        labels = label_names(iss)
        if "alert:cleared" in labels:
            continue
        assigned = [a.get("login") for a in (iss.get("assignees") or [])]
        auto = cfg["alerts"].get("assign_to")
        # "Untouched" = nobody has started work: still New, and only assigned by the monitor itself (if at all).
        untouched = (label_value(labels, "status") or "new") == "new" and (not assigned or assigned == [auto])
        if untouched and cfg["alerts"].get("auto_close", True):
            close.append(iss)
        else:
            note.append(iss)
    return {"create": create, "reopen": reopen, "escalate": escalate, "close": close, "cleared_note": note}


def alert_title(a):
    msg = a["message"]
    return msg if a["device"] and a["device"].lower() in msg.lower() else f"{msg} on {a['device']}"


def alert_issue_payload(a, cfg=None):
    cfg = cfg or normalize_config({})
    pri = cfg["alerts"]["priority"].get(a["severity"], "P3")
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
    payload = {"title": alert_title(a)[:250], "body": body, "labels": labels}
    if cfg["alerts"].get("assign_to"):
        payload["assignees"] = [cfg["alerts"]["assign_to"]]
    return payload


def mention_text(a, cfg):
    who = [m if str(m).startswith("@") else f"@{m}" for m in (cfg["alerts"].get("mention") or []) if m]
    if who and a["severity"] in (cfg["alerts"].get("mention_on") or ["critical"]):
        return " " + " ".join(who) + " heads up."
    return ""


def resolved_stale(issue, now, days):
    """True if a ticket has sat in 'resolved' with no activity for `days`."""
    if not days:
        return False
    labels = label_names(issue)
    if issue.get("state") == "closed" or (label_value(labels, "status") or "new") != "resolved":
        return False
    updated = parse_time(issue.get("updated_at"))
    return bool(updated) and (now - updated) / MIN > days * 1440


# ------------------------------------------------------------------ GitHub I/O

class GitHub:
    def __init__(self, repo, token):
        self.repo, self.token = repo, token

    def req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(f"{API}{path}", data=data, method=method, headers={
            "Authorization": f"Bearer {self.token}", "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28", "User-Agent": f"opsbeacon-monitor/{VERSION}",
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

    def comment(self, number, text):
        return self.req("POST", f"/repos/{self.repo}/issues/{number}/comments", {"body": text})

    def patch(self, number, body):
        return self.req("PATCH", f"/repos/{self.repo}/issues/{number}", body)

    def add_labels(self, number, labels):
        return self.req("POST", f"/repos/{self.repo}/issues/{number}/labels", {"labels": labels})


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
    raw = {}
    if os.path.exists(os.path.join(root, "config.json")):
        with open(os.path.join(root, "config.json")) as fh:
            raw = json.load(fh)
    cfg = normalize_config(raw)
    now = int(datetime.now(timezone.utc).timestamp() * 1000)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    gh = GitHub(repo, token)

    devices = load_devices(root)
    active = active_alerts(devices, now, cfg)
    open_alerts = gh.paged(f"/repos/{repo}/issues?state=open&labels=type:alert")
    window_h = cfg["alerts"].get("reopen_window_hours") or 0
    recent = []
    if window_h:
        since = iso(now - window_h * 3600 * 1000)
        recent = [i for i in gh.paged(f"/repos/{repo}/issues?state=closed&labels=type:alert&since={urllib.parse.quote(since)}", pages=3)
                  if (parse_time(i.get("closed_at")) or 0) >= now - window_h * 3600 * 1000]
    plan = plan_alert_actions(active, open_alerts, recent, cfg, now)
    print(f"{len(devices)} devices, {len(active)} active alerts ({sum(1 for a in active.values() if a.get('suppressed'))} in maintenance), "
          f"{len(open_alerts)} open alert tickets")

    for a in plan["create"]:
        issue = gh.req("POST", f"/repos/{repo}/issues", alert_issue_payload(a, cfg))
        gh.comment(issue["number"], f"Alert opened by monitor run #{run_id}.{mention_text(a, cfg)}")
        print(f"opened #{issue['number']}: {issue['title']}")
    for iss, a in plan["reopen"]:
        pri = cfg["alerts"]["priority"].get(a["severity"], "P3")
        labels = [l for l in label_names(iss) if not l.startswith(("status:", "priority:")) and l != "alert:cleared"]
        gh.patch(iss["number"], {"state": "open", "labels": labels + ["status:new", f"priority:{pri}"]})
        gh.comment(iss["number"], f"🔁 Alert came back at {stamp}: {a['message']} — reopened by monitor run #{run_id}.{mention_text(a, cfg)}")
        print(f"reopened #{iss['number']}")
    for iss, a, pri in plan["escalate"]:
        labels = [l for l in label_names(iss) if not l.startswith("priority:")] + [f"priority:{pri}"]
        gh.patch(iss["number"], {"labels": labels})
        gh.comment(iss["number"], f"⬆️ Escalated to {pri}: {a['message']} (monitor run #{run_id}).{mention_text(a, cfg)}")
        print(f"escalated #{iss['number']} to {pri}")
    for iss in plan["close"]:
        gh.comment(iss["number"], f"✅ Condition cleared at {stamp} — auto-resolved by monitor run #{run_id}.")
        labels = [l for l in label_names(iss) if not l.startswith("status:")] + ["alert:cleared"]
        gh.patch(iss["number"], {"state": "closed", "state_reason": "completed", "labels": labels})
        print(f"closed #{iss['number']}")
    for iss in plan["cleared_note"]:
        gh.comment(iss["number"], f"✅ Condition cleared at {stamp}. Left open because it's being worked — close it when you're done.")
        gh.add_labels(iss["number"], ["alert:cleared"])
        print(f"noted cleared on #{iss['number']}")

    # SLA breaches + stale resolved tickets
    tickets = gh.paged(f"/repos/{repo}/issues?state=open&labels=ob:ticket")
    breached = closed_stale = 0
    for iss in tickets:
        labels = label_names(iss)
        if resolved_stale(iss, now, cfg.get("auto_close_resolved_days")):
            gh.comment(iss["number"], f"Closing: resolved with no further activity for {cfg['auto_close_resolved_days']} days. Reopen any time.")
            gh.patch(iss["number"], {"state": "closed", "state_reason": "completed",
                                     "labels": [l for l in labels if not l.startswith("status:")]})
            closed_stale += 1
            continue
        if "sla:breached" in labels:
            continue
        comments = gh.paged(f"/repos/{repo}/issues/{iss['number']}/comments", pages=3) if iss.get("comments") else []
        why = sla_breach(iss, comments, now, cfg)
        if why:
            gh.add_labels(iss["number"], ["sla:breached"])
            gh.comment(iss["number"], f"⚠️ **SLA breached** — {why}.")
            breached += 1
            print(f"SLA breach on #{iss['number']}: {why}")
    print(f"done: {len(plan['create'])} opened, {len(plan['reopen'])} reopened, {len(plan['escalate'])} escalated, "
          f"{len(plan['close'])} closed, {breached} new SLA breaches, {closed_stale} stale resolved closed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
