"""Consistency checks that are easy to forget when editing by hand."""
import json, pathlib, re, subprocess, shutil, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"


class Static(unittest.TestCase):
    def test_service_worker_caches_every_module(self):
        sw = (DOCS / "sw.js").read_text()
        listed = set(json.loads(re.search(r"const PRECACHE = (\[.*?\]);", sw, re.S).group(1)))
        js = {str(p.relative_to(DOCS)).replace("\\", "/") for p in DOCS.glob("js/**/*.js")}
        self.assertEqual(js - listed, set(), "add these files to PRECACHE in docs/sw.js")
        for f in listed - {"./"}:
            self.assertTrue((DOCS / f).exists(), f"sw.js lists a missing file: {f}")

    def test_versions_agree(self):
        app = re.search(r"APP_VERSION = '([\d.]+)'", (DOCS / "js/version.js").read_text()).group(1)
        agent = re.search(r"AGENT_VERSION = '([\d.]+)'", (DOCS / "js/version.js").read_text()).group(1)
        self.assertIn(f"const VERSION = '{app}'", (DOCS / "sw.js").read_text())
        self.assertEqual(json.loads((ROOT / "package.json").read_text())["version"], app)
        self.assertIn(f'VERSION = "{agent}"', (ROOT / "agents/linux/opsbeacon_agent.py").read_text())
        self.assertIn(f"$Version = '{agent}'", (ROOT / "agents/windows/opsbeacon-agent.ps1").read_text())
        self.assertIn(f'VERSION = "{agent}"', (ROOT / "data-template/.github/opsbeacon/monitor.py").read_text())

    def test_labels_match_setup_script(self):
        js = (DOCS / "js/model.js").read_text()
        names = re.findall(r"\['([a-z]+:[A-Za-z0-9-]+)', '[0-9a-f]{6}'", js)
        sh = (ROOT / "tools/setup-data-repo.sh").read_text()
        for n in names:
            self.assertIn(n.split(":")[0] + ":", sh)
        self.assertEqual(len(names), 16)

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_template_bundle_is_current(self):
        r = subprocess.run(["node", str(ROOT / "tools/build-template.mjs"), "--check"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)


if __name__ == "__main__":
    unittest.main()
