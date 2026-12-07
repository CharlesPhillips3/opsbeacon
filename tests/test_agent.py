import importlib.util, pathlib, socket, tempfile, threading, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("agent", ROOT / "agents/linux/opsbeacon_agent.py")
a = importlib.util.module_from_spec(spec); spec.loader.exec_module(a)


def dev(**kw):
    d = {"memory": {"percent": 40}, "disks": [], "temperature_c": 50, "services": [], "reboot_required": False, "uptime_sec": 100}
    d.update(kw); return d


class Checks(unittest.TestCase):
    th = a.DEFAULT_THRESHOLDS

    def test_healthy(self):
        self.assertEqual(a.evaluate(dev(), [{"cpu": 10}] * 3, self.th), [])

    def test_sustained_cpu_only(self):
        self.assertEqual(a.evaluate(dev(), [{"cpu": 99}, {"cpu": 50}, {"cpu": 99}], self.th), [])
        self.assertEqual([x["check"] for x in a.evaluate(dev(), [{"cpu": 95}] * 3, self.th)], ["cpu"])

    def test_disk_temp_service_reboot(self):
        d = dev(disks=[{"mount": "/", "percent": 93, "free_gb": 4}, {"mount": "/data", "percent": 86, "free_gb": 50}],
                temperature_c=84, services=[{"name": "smbd", "status": "failed"}], reboot_required=True, uptime_sec=8 * 86400)
        got = {x["check"]: x["severity"] for x in a.evaluate(d, [], self.th)}
        self.assertEqual(got, {"disk:/": "critical", "disk:/data": "warning", "temperature": "critical",
                               "service:smbd": "critical", "reboot": "warning"})

    def test_raid_power_probe_alerts(self):
        d = dev(raid=[{"name": "md0", "degraded": True, "rebuilding": False, "status": "[U_]", "state": "active"},
                      {"name": "md1", "degraded": True, "rebuilding": True, "status": "[U_]", "state": "recovery 5.0%"}],
                power={"under_voltage": True, "throttled_now": True},
                probes=[{"name": "Router", "target": "10.0.0.1", "ok": False, "fails": 2}, {"name": "NAS", "target": "10.0.0.2:445", "ok": False, "fails": 1}])
        got = {x["check"]: x for x in a.evaluate(d, [], self.th)}
        self.assertEqual(got["raid:md0"]["severity"], "critical")
        self.assertEqual(got["raid:md1"]["severity"], "warning")
        self.assertIn("Under-voltage", got["power"]["message"])
        self.assertIn("probe:Router", got)
        self.assertNotIn("probe:NAS", got)  # only 1 failure so far

    def test_script_name_guard(self):
        for bad in ["../x.sh", "a b.sh", "x.ps1", "x.sh;rm", ""]:
            self.assertIsNone(a.SCRIPT_NAME_RE.match(bad), bad)
        self.assertTrue(a.SCRIPT_NAME_RE.match("pi-health.sh"))


class Parsers(unittest.TestCase):
    def test_mdstat_healthy_degraded_rebuilding(self):
        text = """Personalities : [raid1]
md0 : active raid1 sdb1[1] sda1[0]
      1953382464 blocks super 1.2 [2/2] [UU]
      bitmap: 0/15 pages [0KB], 65536KB chunk

md1 : active raid1 sdc1[0] sdd1[1](F)
      976630464 blocks super 1.2 [2/1] [U_]

md2 : active raid1 sde1[2] sdf1[0]
      488253440 blocks super 1.2 [2/1] [U_]
      [==>..................]  recovery = 12.6% (61589504/488253440) finish=40.1min speed=177203K/sec

unused devices: <none>"""
        r = {x["name"]: x for x in a.parse_mdstat(text)}
        self.assertFalse(r["md0"]["degraded"]); self.assertEqual(r["md0"]["status"], "[UU]"); self.assertEqual(r["md0"]["members"], ["sdb1", "sda1"])
        self.assertTrue(r["md1"]["degraded"]); self.assertFalse(r["md1"]["rebuilding"])
        self.assertTrue(r["md2"]["rebuilding"]); self.assertEqual(r["md2"]["state"], "recovery 12.6%")
        self.assertEqual(a.parse_mdstat("Personalities :\nunused devices: <none>"), [])

    def test_throttled(self):
        self.assertEqual(a.parse_throttled("throttled=0x0"), {"throttled": "0x0", "under_voltage": False, "freq_capped": False, "throttled_now": False, "under_voltage_since_boot": False})
        p = a.parse_throttled("throttled=0x50005")
        self.assertTrue(p["under_voltage"] and p["throttled_now"] and p["under_voltage_since_boot"])
        self.assertIsNone(a.parse_throttled(""))


class Policy(unittest.TestCase):
    def test_precedence_and_probe_validation(self):
        local = {"thresholds": {"cpu_percent": 99, "memory_percent": 80}, "watch_services": ["cron"]}
        repo = {"policy": {"thresholds": {"cpu_percent": 85}, "watch_services": {"linux": ["ssh"]},
                           "clients": {"acme": {"thresholds": {"cpu_percent": 70}, "watch_services": {"linux": ["smbd"]}}},
                           "devices": {"PI": {"thresholds": {"disk_warn_percent": 60}, "watch_services": ["docker", "ssh"],
                                              "probes": [{"name": "gw", "host": "10.0.0.1"}, {"name": "bad", "host": "x; rm -rf /"}]}}}}
        p = a.merge_policy(local, repo, "PI", "acme")
        self.assertEqual(p["thresholds"]["cpu_percent"], 70)
        self.assertEqual(p["thresholds"]["memory_percent"], 80)      # local still applies when nothing overrides it
        self.assertEqual(p["thresholds"]["disk_warn_percent"], 60)
        self.assertEqual(p["services"], ["cron", "ssh", "smbd", "docker"])
        self.assertEqual([x["name"] for x in p["probes"]], ["gw"])   # unsafe host dropped
        self.assertEqual(a.merge_policy(local, None, "PI", None)["thresholds"]["cpu_percent"], 99)


class Probes(unittest.TestCase):
    def test_tcp_up_and_down_with_failure_counting(self):
        srv = socket.socket(); srv.bind(("127.0.0.1", 0)); srv.listen(5)
        port = srv.getsockname()[1]
        threading.Thread(target=lambda: [srv.accept() for _ in range(3)], daemon=True).start()
        closed = socket.socket(); closed.bind(("127.0.0.1", 0)); dead = closed.getsockname()[1]; closed.close()
        state = {}
        probes = [{"name": "web", "host": "127.0.0.1", "port": port}, {"name": "dead", "host": "127.0.0.1", "port": dead}]
        r1 = {x["name"]: x for x in a.run_probes(probes, state)}
        r2 = {x["name"]: x for x in a.run_probes(probes, state)}
        self.assertTrue(r1["web"]["ok"]); self.assertIsNotNone(r1["web"]["latency_ms"])
        self.assertFalse(r2["dead"]["ok"]); self.assertEqual(r2["dead"]["fails"], 2); self.assertEqual(r2["web"]["fails"], 0)
        a.run_probes(probes[:1], state)
        self.assertNotIn("dead", state["probe_fails"])  # removed checks are forgotten
        srv.close()


class Inventory(unittest.TestCase):
    def test_inventory_and_trend(self):
        d = {"id": "PI", "model": "Raspberry Pi 5", "os": "Debian", "kernel": "6.1", "cpu": {"model": "A76", "cores": 4}, "memory": {"total_mb": 8192},
             "disks": [{"mount": "/", "percent": 40.0}]}
        inv = a.collect_inventory(d)
        self.assertEqual(inv["id"], "PI"); self.assertIn("software", inv); self.assertEqual(inv["hardware"]["memory_gb"], 8.0)
        state = {}
        t1 = a.update_trend(state, d)
        t2 = a.update_trend(state, {**d, "disks": [{"mount": "/", "percent": 41.0}]})
        self.assertEqual(len(t2), 1); self.assertEqual(t2[0]["v"]["/"], 41.0)  # same day -> replaced, not appended


if __name__ == "__main__":
    unittest.main()
