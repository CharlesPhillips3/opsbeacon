"""The console (JS) and the monitor (Python) must agree on every SLA clock.

Generates random business-hours calendars, intervals and ticket histories
(across DST changes and several time zones), runs them through both
implementations and compares the results.
"""
import importlib.util, json, pathlib, random, shutil, subprocess, tempfile, unittest
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("monitor", ROOT / "data-template/.github/opsbeacon/monitor.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

TZS = ["America/Detroit", "America/New_York", "America/Los_Angeles", "Europe/London", "Asia/Tokyo", "Australia/Sydney", "UTC"]
DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
T0 = int(datetime(2026, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
YEAR = 365 * 86400000
MIN = 60000


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def rand_bh(r, enabled=True):
    start = r.randrange(5 * 60, 12 * 60, 15)
    end = r.randrange(13 * 60, 22 * 60, 15)
    return {"enabled": enabled, "timezone": r.choice(TZS),
            "days": r.sample(DAYS, r.randint(1, 7)),
            "start": f"{start // 60:02d}:{start % 60:02d}", "end": f"{end // 60:02d}:{end % 60:02d}",
            "holidays": [datetime.fromtimestamp((T0 + r.randrange(YEAR)) / 1000, timezone.utc).date().isoformat() for _ in range(r.randint(0, 4))]}


def rand_ticket_case(r):
    created = T0 + r.randrange(YEAR - 40 * 86400000)
    t = created
    comments, statuses = [], []
    for _ in range(r.randint(0, 7)):
        t += r.randrange(1, 3 * 86400000)
        roll = r.random()
        user = {"login": "github-actions[bot]", "type": "Bot"} if roll < 0.2 else {"login": "tech", "type": "User"}
        if roll < 0.55:
            st = r.choice(["in-progress", "waiting", "waiting", "resolved", "new"])
            statuses.append(st)
            body = f'<!-- ob-event {json.dumps({"changes": {"status": st}})} -->\nstatus'
        else:
            body = "note"
        comments.append({"created_at": iso(t), "user": user, "body": body})
    current = statuses[-1] if statuses else "new"
    closed = r.random() < 0.25
    closed_at = iso(t + r.randrange(1, 86400000)) if closed else None
    ticket = {"priority": r.choice(["P1", "P2", "P3", "P4"]), "status": "closed" if closed else current,
              "created": iso(created), "updated": iso(t), "closedAt": closed_at}
    cfg = {"sla": {"P2": {"response": 30, "resolve": 600}}, "pause_statuses": r.choice([["waiting"], [], ["waiting", "new"]])}
    if r.random() < 0.6:
        cfg["business_hours"] = rand_bh(r)
        if r.random() < 0.3:
            cfg["sla"]["P1"] = {"calendar": "business"}
    now = t + r.randrange(0, 10 * 86400000)
    return {"kind": "sla", "ticket": ticket, "config": cfg, "comments": comments, "now": now}


def python_result(c):
    if c["kind"] == "minutes":
        return m.calendar_minutes(c["a"], c["b"], m.normalize_calendar(c["bh"]))
    if c["kind"] == "add":
        return m.add_calendar_minutes(c["start"], c["minutes"], m.normalize_calendar(c["bh"]))
    return m.sla_state(c["ticket"], c["config"], c["comments"], c["now"])


def close(a, b):
    if a is None or b is None:
        return a is None and b is None
    if isinstance(a, bool) or isinstance(b, bool):
        return a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(a - b) < 1e-6 * max(1, abs(a))
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a) == set(b) and all(close(a[k], b[k]) for k in a)
    return a == b


@unittest.skipUnless(shutil.which("node"), "node not installed")
class Parity(unittest.TestCase):
    def test_js_and_python_agree(self):
        r = random.Random(20261207)
        cases = []
        for _ in range(250):
            bh = rand_bh(r)
            a = T0 + r.randrange(YEAR)
            cases.append({"kind": "minutes", "bh": bh, "a": a, "b": a + r.randrange(0, 40 * 86400000)})
            cases.append({"kind": "add", "bh": bh, "start": a, "minutes": r.randrange(0, 6000)})
        cases.append({"kind": "minutes", "bh": {"enabled": False}, "a": T0, "b": T0 + 90 * MIN})
        cases += [rand_ticket_case(r) for _ in range(400)]
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            json.dump(cases, fh)
        js = json.loads(subprocess.check_output(["node", ROOT / "tests/parity_runner.mjs", fh.name]))
        bad = [(i, c, js[i], python_result(c)) for i, c in enumerate(cases) if not close(js[i], python_result(c))]
        for i, c, a, b in bad[:3]:
            print("\nMISMATCH", i, json.dumps(c)[:600], "\n JS:", a, "\n PY:", b)
        self.assertEqual(len(bad), 0, f"{len(bad)} of {len(cases)} cases differ")

    def test_known_business_hours_values(self):
        bh = {"enabled": True, "timezone": "America/Detroit", "days": ["mon", "tue", "wed", "thu", "fri"], "start": "08:00", "end": "17:00", "holidays": ["2026-12-25"]}
        cal = m.normalize_calendar(bh)
        fri_4pm = int(datetime(2026, 12, 4, 21, 0, tzinfo=timezone.utc).timestamp() * 1000)   # Fri 16:00 EST
        mon_9am = int(datetime(2026, 12, 7, 14, 0, tzinfo=timezone.utc).timestamp() * 1000)   # Mon 09:00 EST
        self.assertEqual(m.calendar_minutes(fri_4pm, mon_9am, cal), 120)                      # 1h Fri + 1h Mon
        self.assertEqual(m.add_calendar_minutes(fri_4pm, 90, cal), mon_9am - 30 * MIN)        # due Mon 08:30
        thu_xmas_eve_4pm = int(datetime(2026, 12, 24, 21, 0, tzinfo=timezone.utc).timestamp() * 1000)
        self.assertEqual(m.add_calendar_minutes(thu_xmas_eve_4pm, 120, cal),                  # skips Fri holiday + weekend
                         int(datetime(2026, 12, 28, 14, 0, tzinfo=timezone.utc).timestamp() * 1000))


if __name__ == "__main__":
    unittest.main()
