import importlib.util, json, pathlib, unittest
from datetime import datetime, timedelta, timezone

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("monitor", ROOT / "data-template/.github/opsbeacon/monitor.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

NOW_DT = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
NOW = int(NOW_DT.timestamp() * 1000)
iso = lambda dt: dt.strftime("%Y-%m-%dT%H:%M:%SZ")
CFG = m.normalize_config({})


def issue(num, key, status="new", assignees=(), labels=(), priority="P3", closed_at=None):
    meta = json.dumps({"alert_key": key})
    return {"number": num, "body": f"<!-- opsbeacon {meta} -->\nx", "assignees": list(assignees), "closed_at": closed_at,
            "labels": [{"name": n} for n in ["ob:ticket", "type:alert", f"status:{status}", f"priority:{priority}", *labels]]}


class ActiveAlerts(unittest.TestCase):
    def test_offline_and_device_alerts(self):
        devs = [
            {"id": "A", "last_seen": iso(NOW_DT - timedelta(minutes=2)), "alerts": [{"check": "disk:C:", "severity": "critical", "message": "Disk C: is 95% full"}]},
            {"id": "B", "last_seen": iso(NOW_DT - timedelta(minutes=40)), "alerts": [{"check": "cpu", "severity": "warning", "message": "x"}]},
            {"id": "C", "last_seen": iso(NOW_DT - timedelta(minutes=1)), "alerts": []},
            {"id": "D", "retired": True},
        ]
        a = m.active_alerts(devs, NOW, CFG)
        self.assertEqual(set(a), {"A:disk:C:", "B:offline"})
        self.assertIn("40m", a["B:offline"]["message"])  # offline replaces stale alerts

    def test_never_seen(self):
        self.assertEqual(m.active_alerts([{"id": "X"}], NOW, CFG)["X:offline"]["message"], "X has not checked in ever")

    def test_retired_and_maintenance_from_config(self):
        cfg = m.normalize_config({"devices": {"R": {"retired": True}, "M": {"maintenance_until": iso(NOW_DT + timedelta(hours=2))},
                                              "OLD": {"maintenance_until": iso(NOW_DT - timedelta(hours=2))}}})
        devs = [{"id": i, "last_seen": iso(NOW_DT - timedelta(hours=3))} for i in ("R", "M", "OLD")]
        a = m.active_alerts(devs, NOW, cfg)
        self.assertEqual(set(a), {"M:offline", "OLD:offline"})
        self.assertTrue(a["M:offline"]["suppressed"])
        self.assertFalse(a["OLD:offline"]["suppressed"])


class Plan(unittest.TestCase):
    def test_create_close_note(self):
        active = {"A:cpu": {"device": "A", "client": "c", "check": "cpu", "severity": "warning", "message": "CPU high"}}
        open_issues = [issue(1, "A:cpu"), issue(2, "B:offline"), issue(3, "C:av", status="in-progress", assignees=[{"login": "x"}]),
                       issue(4, "D:disk", labels=["alert:cleared"])]
        p = m.plan_alert_actions(active, open_issues, [], CFG, NOW)
        self.assertEqual(p["create"], [])                      # A:cpu already ticketed
        self.assertEqual([i["number"] for i in p["close"]], [2])
        self.assertEqual([i["number"] for i in p["cleared_note"]], [3])

    def test_auto_assigned_alert_still_auto_closes(self):
        cfg = m.normalize_config({"alerts": {"assign_to": "bot-tech"}})
        p = m.plan_alert_actions({}, [issue(5, "X:cpu", assignees=[{"login": "bot-tech"}]), issue(6, "Y:cpu", assignees=[{"login": "someone"}])], [], cfg, NOW)
        self.assertEqual([i["number"] for i in p["close"]], [5])
        self.assertEqual([i["number"] for i in p["cleared_note"]], [6])

    def test_auto_close_off_notes_instead(self):
        cfg = m.normalize_config({"alerts": {"auto_close": False}})
        p = m.plan_alert_actions({}, [issue(2, "B:offline")], [], cfg, NOW)
        self.assertEqual(p["close"], [])
        self.assertEqual([i["number"] for i in p["cleared_note"]], [2])

    def test_flapping_alert_reopens_recent_ticket(self):
        active = {"A:cpu": {"device": "A", "client": "c", "check": "cpu", "severity": "warning", "message": "CPU high"}}
        p = m.plan_alert_actions(active, [], [issue(9, "A:cpu", labels=["alert:cleared"], closed_at=iso(NOW_DT))], CFG, NOW)
        self.assertEqual(p["create"], [])
        self.assertEqual(p["reopen"][0][0]["number"], 9)

    def test_escalation_and_maintenance(self):
        active = {"A:disk:D:": {"device": "A", "client": "c", "check": "disk:D:", "severity": "critical", "message": "Disk D: 93%"},
                  "B:cpu": {"device": "B", "client": "c", "check": "cpu", "severity": "warning", "message": "x", "suppressed": True},
                  "M:offline": {"device": "M", "client": "c", "check": "offline", "severity": "critical", "message": "x", "suppressed": True}}
        p = m.plan_alert_actions(active, [issue(1, "A:disk:D:", priority="P3"), issue(2, "B:cpu")], [], CFG, NOW)
        self.assertEqual([(i["number"], pri) for i, _, pri in p["escalate"]], [(1, "P2")])
        self.assertEqual(p["create"], [])         # M is in maintenance: no new ticket
        self.assertEqual(p["close"], [])          # B still active (suppressed) -> ticket kept

    def test_new_alert_payload_assign_and_mention(self):
        cfg = m.normalize_config({"alerts": {"assign_to": "CharlesPhillips3", "mention": ["CharlesPhillips3"], "priority": {"critical": "P1"}}})
        active = {"A:disk:D:": {"device": "A", "client": "acme", "check": "disk:D:", "severity": "critical", "message": "Disk D: is 93% full"}}
        p = m.plan_alert_actions(active, [], [], cfg, NOW)
        pay = m.alert_issue_payload(p["create"][0], cfg)
        self.assertEqual(pay["title"], "Disk D: is 93% full on A")
        self.assertIn("priority:P1", pay["labels"]); self.assertIn("client:acme", pay["labels"])
        self.assertEqual(pay["assignees"], ["CharlesPhillips3"])
        self.assertEqual(m.parse_meta(pay["body"])["alert_key"], "A:disk:D:")
        self.assertIn("@CharlesPhillips3", m.mention_text(p["create"][0], cfg))
        self.assertEqual(m.mention_text(dict(p["create"][0], severity="warning"), cfg), "")


class SLA(unittest.TestCase):
    def mk(self, pri, created_min_ago, status="new"):
        return {"created_at": iso(NOW_DT - timedelta(minutes=created_min_ago)), "state": "open",
                "labels": [{"name": f"priority:{pri}"}, {"name": f"status:{status}"}]}

    def test_no_response(self):
        self.assertIn("No response", m.sla_breach(self.mk("P1", 20), [], NOW))
        self.assertIsNone(m.sla_breach(self.mk("P1", 10), [], NOW))

    def test_bot_comment_does_not_count(self):
        bot = [{"created_at": iso(NOW_DT - timedelta(minutes=19)), "user": {"login": "github-actions[bot]", "type": "Bot"}}]
        self.assertIn("No response", m.sla_breach(self.mk("P1", 20), bot, NOW))

    def test_late_response_and_resolution(self):
        late = [{"created_at": iso(NOW_DT - timedelta(minutes=100)), "user": {"login": "tech", "type": "User"}}]
        self.assertIn("First response took", m.sla_breach(self.mk("P2", 200), late, NOW))
        quick = [{"created_at": iso(NOW_DT - timedelta(minutes=590)), "user": {"login": "tech", "type": "User"}}]
        self.assertIn("Open for", m.sla_breach(self.mk("P2", 600), quick, NOW))
        self.assertIsNone(m.sla_breach(self.mk("P2", 600, "resolved"), quick, NOW))

    def test_waiting_time_does_not_count(self):
        evs = [{"created_at": iso(NOW_DT - timedelta(minutes=595)), "user": {"login": "tech", "type": "User"},
                "body": '<!-- ob-event {"changes":{"status":"waiting"}} -->'}]
        self.assertIsNone(m.sla_breach(self.mk("P2", 600, "waiting"), evs, NOW))

    def test_stale_resolved(self):
        iss = dict(self.mk("P3", 10000, "resolved"), updated_at=iso(NOW_DT - timedelta(days=4)))
        self.assertTrue(m.resolved_stale(iss, NOW, 3))
        self.assertFalse(m.resolved_stale(iss, NOW, 0))
        self.assertFalse(m.resolved_stale(dict(iss, updated_at=iso(NOW_DT - timedelta(days=1))), NOW, 3))


if __name__ == "__main__":
    unittest.main()
