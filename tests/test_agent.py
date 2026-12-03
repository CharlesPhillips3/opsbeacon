import importlib.util, pathlib, unittest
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

    def test_script_name_guard(self):
        for bad in ["../x.sh", "a b.sh", "x.ps1", "x.sh;rm", ""]:
            self.assertIsNone(a.SCRIPT_NAME_RE.match(bad), bad)
        self.assertTrue(a.SCRIPT_NAME_RE.match("pi-health.sh"))


if __name__ == "__main__":
    unittest.main()
