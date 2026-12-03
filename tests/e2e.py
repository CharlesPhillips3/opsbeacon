"""End-to-end: agent -> fake GitHub -> monitor -> console (live mode) -> job -> agent -> auto-resolve."""
import asyncio, json, os, pathlib, subprocess, sys, tempfile, time, urllib.request
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
API = "http://127.0.0.1:8790"; REPO = "hardwaremack-prog/opsbeacon-data"
env = {**os.environ, "OPSBEACON_API_URL": API}
tmp = pathlib.Path(tempfile.mkdtemp())

def get(path): return json.loads(urllib.request.urlopen(f"{API}{path}").read())

def agent(disk_warn):
    cfg = {"repo": REPO, "token": "t", "client": "internal", "device_id": "E2E-PI", "watch_services": [], "allow_jobs": True,
           "thresholds": {"disk_warn_percent": disk_warn, "disk_crit_percent": 99.9}}
    (tmp / "cfg.json").write_text(json.dumps(cfg))
    r = subprocess.run([sys.executable, ROOT / "agents/linux/opsbeacon_agent.py"], env={**env, "OPSBEACON_CONFIG": str(tmp / "cfg.json"), "OPSBEACON_STATE": str(tmp / "state")}, capture_output=True, text=True)
    print("agent:", r.stdout.strip(), r.stderr.strip()); assert r.returncode == 0

def monitor():
    ws = tmp / "ws"; (ws / "devices").mkdir(parents=True, exist_ok=True)
    for f in get(f"/repos/{REPO}/contents/devices"):
        import base64; (ws / "devices" / f["name"]).write_bytes(base64.b64decode(get(f"/repos/{REPO}/contents/{f['path']}")["content"]))
    (ws / "config.json").write_text((ROOT / "data-template/config.json").read_text())
    r = subprocess.run([sys.executable, ROOT / "data-template/.github/opsbeacon/monitor.py"], env={**env, "GITHUB_WORKSPACE": str(ws), "GITHUB_REPOSITORY": REPO, "GITHUB_TOKEN": "t", "GITHUB_RUN_NUMBER": "1"}, capture_output=True, text=True)
    print("monitor:", r.stdout.strip().replace("\n", " | "), r.stderr.strip()); assert r.returncode == 0

async def console():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        pg = await b.new_page(viewport={"width": 1440, "height": 900})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        async def proxy(route):
            resp = await route.fetch(url=route.request.url.replace("https://api.github.com", API))
            await route.fulfill(response=resp)
        await pg.route("https://api.github.com/**", proxy)
        await pg.add_init_script(f"localStorage.setItem('ob.repo','{REPO}');localStorage.setItem('ob.token','t')")
        await pg.goto("http://localhost:8765/#/dashboard"); await pg.wait_for_timeout(1500)
        print("mode:", await pg.inner_text("#mode"))
        dash = await pg.inner_text("#view"); assert "E2E-PI" in dash and "Disk /" in dash, dash[:500]
        await pg.screenshot(path="/tmp/shots/live_dashboard.png", full_page=True)
        await pg.goto("http://localhost:8765/#/tickets"); await pg.wait_for_timeout(1000)
        t = await pg.inner_text(".tbl tbody"); print("tickets:", t.replace("\n", " ")[:200])
        await pg.click(".tbl tbody tr"); await pg.wait_for_timeout(1000)
        await pg.fill("#reply textarea", "Checking the Pi now"); await pg.fill("#reply [name=minutes]", "10")
        await pg.click("#reply button[type=submit]"); await pg.wait_for_timeout(1500)
        print("ticket after reply:", (await pg.inner_text(".page-head .sub")).strip())
        await pg.goto("http://localhost:8765/#/devices/E2E-PI"); await pg.wait_for_timeout(1500)
        await pg.select_option("#runjob [name=script]", "disk-usage.sh"); await pg.click("#runjob button"); await pg.wait_for_timeout(1500)
        print("job queued:", (await pg.inner_text(".job summary")).strip())
        await pg.goto("http://localhost:8765/#/time?period=all"); await pg.wait_for_timeout(1200)
        print("time kpi:", (await pg.inner_text(".kpis")).replace("\n", " "))
        print("console errors:", errs); assert not errs
        await b.close()

srv = subprocess.Popen([sys.executable, ROOT / "tests/fake_github.py", ROOT / "data-template", "8790"]); time.sleep(0.8)
try:
    agent(disk_warn=1)          # force a disk alert
    monitor()
    iss = get(f"/repos/{REPO}/issues?state=open&labels=type:alert"); assert len(iss) == 1, iss; print("alert ticket:", iss[0]["title"])
    monitor(); assert len(get(f"/repos/{REPO}/issues?state=open&labels=type:alert")) == 1  # no duplicate
    asyncio.run(console())
    agent(disk_warn=85)         # runs the queued job, alert clears
    jobs = get(f"/repos/{REPO}/contents/jobs/E2E-PI"); import base64
    job = json.loads(base64.b64decode(get(f"/repos/{REPO}/contents/{jobs[0]['path']}")["content"]))
    print("job result:", job["status"], job["exit_code"], job["output"].splitlines()[0]); assert job["status"] == "done"
    monitor()
    a = get(f"/repos/{REPO}/issues?state=all&labels=type:alert")[0]
    print("alert after clear:", a["state"], [l["name"] for l in a["labels"]])
    # The tech replied, so it's in-progress: it should get a 'cleared' note, not be closed.
    assert a["state"] == "open" and "alert:cleared" in [l["name"] for l in a["labels"]]
    print("E2E PASS")
finally:
    srv.terminate()
