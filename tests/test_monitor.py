import importlib.util, json, pathlib, unittest
from datetime import datetime, timedelta, timezone

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("monitor", ROOT / "data-template/.github/opsbeacon/monitor.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

NOW = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
iso = lambda dt: dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def issue(num, key, status="new", assignees=(), labels=()):
    meta = json.dumps({"alert_key": key})
    return {"number": num, "body": f"<!-- opsbeacon {meta} -->\nx", "assignees": list(assignees),
            "labels": [{"name": n} for n in ["ob:ticket", "type:alert", f"status:{status}", *labels]]}


class ActiveAlerts(unittest.TestCase):
    def test_offline_and_device_alerts(self):
        devs = [
            {"id": "A", "last_seen": iso(NOW - timedelta(minutes=2)), "alerts": [{"check": "disk:C:", "severity": "critical", "message": "Disk C: is 95% full"}]},
            {"id": "B", "last_seen": iso(NOW - timedelta(minutes=40)), "alerts": [{"check": "cpu", "severity": "warning", "message": "x"}]},
            {"id": "C", "last_seen": iso(NOW - timedelta(minutes=1)), "alerts": []},
            {"id": "D", "retired": True},
        ]
        a = m.active_alerts(devs, NOW, 15)
        self.assertEqual(set(a), {"A:disk:C:", "B:offline"})
        self.assertIn("40m", a["B:offline"]["message"])  # offline replaces stale alerts

    def test_never_seen(self):
        a = m.active_alerts([{"id": "X"}], NOW)
        self.assertEqual(a["X:offline"]["message"], "X has not checked in ever")


class Plan(unittest.TestCase):
    def test_create_close_note(self):
        active = {"A:cpu": {"device": "A", "client": "c", "check": "cpu", "severity": "warning", "message": "CPU high"}}
        open_issues = [issue(1, "A:cpu"), issue(2, "B:offline"), issue(3, "C:av", status="in-progress", assignees=[{"login": "x"}]),
                       issue(4, "D:disk", labels=["alert:cleared"])]
        p = m.plan_alert_actions(active, open_issues)
        self.assertEqual(p["create"], [])                      # A:cpu already ticketed
        self.assertEqual([i["number"] for i in p["close"]], [2])
        self.assertEqual([i["number"] for i in p["cleared_note"]], [3])

    def test_new_alert_payload(self):
        active = {"A:disk:D:": {"device": "A", "client": "acme", "check": "disk:D:", "severity": "critical", "message": "Disk D: is 93% full"}}
        p = m.plan_alert_actions(active, [])
        pay = m.alert_issue_payload(p["create"][0])
        self.assertEqual(pay["title"], "Disk D: is 93% full on A")
        self.assertIn("priority:P2", pay["labels"]); self.assertIn("client:acme", pay["labels"])
        self.assertEqual(m.parse_meta(pay["body"])["alert_key"], "A:disk:D:")


class SLA(unittest.TestCase):
    def mk(self, pri, created_min_ago, status="new"):
        return {"created_at": iso(NOW - timedelta(minutes=created_min_ago)),
                "labels": [{"name": f"priority:{pri}"}, {"name": f"status:{status}"}]}

    def test_no_response(self):
        self.assertIn("No response", m.sla_breach(self.mk("P1", 20), [], NOW))
        self.assertIsNone(m.sla_breach(self.mk("P1", 10), [], NOW))

    def test_bot_comment_does_not_count(self):
        bot = [{"created_at": iso(NOW - timedelta(minutes=19)), "user": {"login": "github-actions[bot]", "type": "Bot"}}]
        self.assertIn("No response", m.sla_breach(self.mk("P1", 20), bot, NOW))

    def test_late_response_and_resolution(self):
        late = [{"created_at": iso(NOW - timedelta(minutes=100)), "user": {"login": "tech", "type": "User"}}]
        self.assertIn("First response took", m.sla_breach(self.mk("P2", 200), late, NOW))
        quick = [{"created_at": iso(NOW - timedelta(minutes=590)), "user": {"login": "tech", "type": "User"}}]
        self.assertIn("Open for", m.sla_breach(self.mk("P2", 600), quick, NOW))
        self.assertIsNone(m.sla_breach(self.mk("P2", 600, "resolved"), quick, NOW))


if __name__ == "__main__":
    unittest.main()
