"""End-to-end: empty repo -> setup wizard -> settings -> agent -> monitor -> tickets -> jobs -> maintenance -> flapping.

Runs the real console (Playwright/Chromium), the real Linux agent and the real monitor
against tests/fake_github.py. Usage: python3 tests/e2e.py  (needs playwright + chromium)
"""
import asyncio, json, os, pathlib, socket, subprocess, sys, tempfile, threading, time
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
import fake_github as F  # noqa: E402
from playwright.async_api import async_playwright  # noqa: E402

API_PORT, WEB_PORT = 8790, 8791
API = f"http://127.0.0.1:{API_PORT}"
REPO = "CharlesPhillips3/opsbeacon-data"
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
tmp = pathlib.Path(tempfile.mkdtemp())
results = []


def check(name, cond):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name, flush=True)


def cfg():
    return json.loads(F.R.files["config.json"])


def agent():
    c = {"repo": REPO, "token": "t", "client": "acme-dental", "device_id": "E2E-PI", "watch_services": [], "allow_jobs": True, "source": "https://example.test"}
    (tmp / "agent.json").write_text(json.dumps(c))
    env = {**os.environ, "OPSBEACON_API_URL": API, "OPSBEACON_CONFIG": str(tmp / "agent.json"), "OPSBEACON_STATE": str(tmp / "state")}
    r = subprocess.run([sys.executable, ROOT / "agents/linux/opsbeacon_agent.py"], env=env, capture_output=True, text=True, timeout=120)
    print("   agent:", r.stdout.strip().replace("\n", " | "), r.stderr.strip()[-300:])
    assert r.returncode == 0, r.stderr
    return json.loads(F.R.files["devices/E2E-PI.json"])


def monitor():
    ws = tmp / "ws"
    if ws.exists():
        import shutil; shutil.rmtree(ws)
    for p, b in F.R.files.items():
        if p.startswith("devices/") or p == "config.json":
            (ws / p).parent.mkdir(parents=True, exist_ok=True); (ws / p).write_bytes(b)
    env = {**os.environ, "OPSBEACON_API_URL": API, "GITHUB_WORKSPACE": str(ws), "GITHUB_REPOSITORY": REPO, "GITHUB_TOKEN": "t", "GITHUB_RUN_NUMBER": "7"}
    r = subprocess.run([sys.executable, ROOT / "data-template/.github/opsbeacon/monitor.py"], env=env, capture_output=True, text=True, timeout=60)
    print("   monitor:", r.stdout.strip().replace("\n", " | "), r.stderr.strip()[-300:])
    assert r.returncode == 0, r.stderr


def alert_issues(state=None):
    return [i for i in F.R.issues if any(l["name"] == "type:alert" for l in i["labels"]) and (state is None or i["state"] == state)]


async def main():
    F.serve(API_PORT)  # empty repo
    web = ThreadingHTTPServer(("127.0.0.1", WEB_PORT), partial(SimpleHTTPRequestHandler, directory=str(ROOT / "docs")))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    listener = socket.socket(); listener.bind(("127.0.0.1", 0)); listener.listen(50)
    open_port = listener.getsockname()[1]
    threading.Thread(target=lambda: [listener.accept() for _ in range(100)], daemon=True).start()
    s2 = socket.socket(); s2.bind(("127.0.0.1", 0)); dead_port = s2.getsockname()[1]; s2.close()

    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        pg = await b.new_page(viewport={"width": 1366, "height": 900})
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)

        async def proxy(route):
            resp = await route.fetch(url=route.request.url.replace("https://api.github.com", API))
            await route.fulfill(response=resp)
        await pg.route("https://api.github.com/**", proxy)
        U = f"http://127.0.0.1:{WEB_PORT}/?nosw#/"

        async def go(r, wait=900):
            await pg.goto(U + r); await pg.wait_for_timeout(wait)

        async def toast():
            return " | ".join(await pg.locator("#toasts .toast").all_inner_texts())

        # 1. setup wizard on an empty repo
        await go("setup")
        await pg.fill("#conn [name=repo]", REPO); await pg.fill("#conn [name=token]", "github_pat_test")
        await pg.click("#conn button[type=submit]"); await pg.wait_for_timeout(1500)
        check("wizard connects (live mode)", "LIVE" in await pg.inner_text("#mode"))
        await pg.click("#do-setup"); await pg.wait_for_timeout(3000)
        files = F.R.files
        check("setup wrote template", all(k in files for k in ["config.json", ".github/workflows/monitor.yml", ".github/opsbeacon/monitor.py", "scripts/linux/disk-usage.sh", "kb/sla-policy.md"]))
        check("setup created labels", len(F.R.labels) == 16)
        check("setup made you a technician", cfg()["technicians"][0]["login"] == "CharlesPhillips3")
        check("wizard shows set up", "All set" in await pg.inner_text("#view"))

        # 2. add a client + settings
        await go("clients?add=1")
        await pg.fill(".modal [name=name]", "Acme Dental"); await pg.fill(".modal [name=rate]", "125"); await pg.fill(".modal [name=contact]", "Dana")
        await pg.click(".modal-foot .btn.primary"); await pg.wait_for_timeout(1200)
        check("client saved to config.json", any(c["slug"] == "acme-dental" and c["rate"] == 125 for c in cfg()["companies"]))
        await go("settings?section=alerts")
        await pg.select_option("#f-alerts [name=assign]", "CharlesPhillips3")
        await pg.check("#f-alerts [name=mention][value=CharlesPhillips3]")
        await pg.click("#f-alerts button[type=submit]"); await pg.wait_for_timeout(1200)
        check("alert settings saved", cfg()["alerts"]["assign_to"] == "CharlesPhillips3" and cfg()["alerts"]["mention"] == ["CharlesPhillips3"])
        await go("settings?section=monitoring")
        await pg.fill("#f-mon [name=th_disk_warn_percent]", "1")
        await pg.fill("#f-mon [name=svc_linux]", "cron-does-not-matter-here")
        await pg.fill("#f-mon [name=svc_linux]", "")  # this test box has no systemd services
        await pg.click("#f-mon button[type=submit]"); await pg.wait_for_timeout(1200)
        check("global threshold saved", cfg()["policy"]["thresholds"]["disk_warn_percent"] == 1)

        # 3. agent check-in uses central policy + writes inventory
        d = agent()
        check("agent applied central threshold", d["policy"]["thresholds"]["disk_warn_percent"] == 1)
        check("agent raised disk alert", any(a["check"].startswith("disk:") for a in d["alerts"]))
        check("inventory written", "inventory/E2E-PI.json" in F.R.files)

        # 4. network checks configured from the console
        await go("devices/E2E-PI?tab=settings", 1200)
        for name, port in [("Local web", open_port), ("Dead box", dead_port)]:
            await pg.click("#add-probe")
            await pg.fill(".probe:last-child [name=p_name]", name); await pg.fill(".probe:last-child [name=p_host]", "127.0.0.1"); await pg.fill(".probe:last-child [name=p_port]", str(port))
        await pg.click("#policy-form button[type=submit]"); await pg.wait_for_timeout(1200)
        check("probes saved", len(cfg()["policy"]["devices"]["E2E-PI"]["probes"]) == 2)
        agent(); d = agent()
        pr = {x["name"]: x for x in d["probes"]}
        check("probe up/down detected", pr["Local web"]["ok"] and not pr["Dead box"]["ok"] and pr["Dead box"]["fails"] == 2)
        check("probe alert after 2 failures", any(a["check"] == "probe:Dead box" for a in d["alerts"]))

        # 5. monitor -> alert tickets, assigned + mention
        monitor()
        al = alert_issues("open")
        check("monitor opened 2 alert tickets", len(al) == 2)
        check("alert tickets auto-assigned", all(i["assignees"] and i["assignees"][0]["login"] == "CharlesPhillips3" for i in al))
        check("critical alert mentions tech", any("@CharlesPhillips3" in c["body"] for c in F.R.comments))
        monitor()
        check("no duplicate tickets on rerun", len(alert_issues()) == 2)

        # 6. console: alerts view, reply + waiting -> paused, device page + inventory
        await go("tickets?view=alerts", 600)
        await pg.click("#refresh"); await pg.wait_for_timeout(1500)  # as a person would after new alerts arrive
        check("alerts view lists both", await pg.locator("#tk-list .li").count() == 2)
        disk_issue = next(i for i in al if "Disk" in i["title"])
        probe_issue = next(i for i in al if "Dead box" in i["title"])
        await go(f"tickets/{probe_issue['number']}", 1200)
        await pg.fill("#reply [name=body]", "Box is being replaced"); await pg.fill("#reply [name=minutes]", "15")
        await pg.select_option("#reply [name=then]", "waiting")
        await pg.click("#reply button[type=submit]"); await pg.wait_for_timeout(1800)
        check("ticket waiting + SLA paused", "Fix paused" in await pg.inner_text("#view"))
        await go("devices/E2E-PI?tab=inventory", 1500)
        check("inventory tab renders", "Hardware" in await pg.inner_text("#view") or "HARDWARE" in await pg.inner_text("#view"))

        # 7. run a script job from the console, agent executes it
        await go("devices/E2E-PI", 1200)
        await pg.click("#run"); await pg.wait_for_timeout(1200)
        await pg.select_option(".modal [name=script]", "disk-usage.sh")
        await pg.click(".modal-foot .btn.primary"); await pg.wait_for_timeout(1500)
        check("job queued in one commit", any(p.startswith("jobs/E2E-PI/") for p in F.R.files))
        agent()
        job = json.loads(next(v for k, v in F.R.files.items() if k.startswith("jobs/E2E-PI/")))
        check("agent ran the job", job["status"] == "done" and "Filesystem" in job["output"])
        await pg.click("#jobs-refresh"); await pg.wait_for_timeout(1500)
        check("job output in console", "Filesystem" in await pg.inner_text("#view"))

        # 8. maintenance mode: disk clears (auto-close), probe still down but suppressed
        await go("devices/E2E-PI?tab=settings", 1200)
        await pg.click("#maint"); await pg.wait_for_timeout(500)
        await pg.click(".modal-foot .btn.primary"); await pg.wait_for_timeout(1500)
        check("maintenance saved", "maintenance_until" in cfg()["devices"]["E2E-PI"])
        await go("settings?section=monitoring")
        await pg.fill("#f-mon [name=th_disk_warn_percent]", ""); await pg.click("#f-mon button[type=submit]"); await pg.wait_for_timeout(1200)
        agent(); monitor()
        disk_now = next(i for i in F.R.issues if i["number"] == disk_issue["number"])
        probe_now = next(i for i in F.R.issues if i["number"] == probe_issue["number"])
        check("cleared disk alert auto-closed", disk_now["state"] == "closed")
        check("suppressed probe ticket kept open", probe_now["state"] == "open")

        # 9. flapping: disk alert comes back -> same ticket reopened, not a new one
        await go("settings?section=monitoring")
        await pg.fill("#f-mon [name=th_disk_warn_percent]", "1"); await pg.click("#f-mon button[type=submit]"); await pg.wait_for_timeout(1200)
        await go("devices/E2E-PI?tab=settings", 1200)
        await pg.click("#maint-end"); await pg.wait_for_timeout(1500)
        agent(); monitor()
        disk_now = next(i for i in F.R.issues if i["number"] == disk_issue["number"])
        check("flapping alert reopened same ticket", disk_now["state"] == "open" and len(alert_issues()) == 2)

        # 10. Run monitor now + health check
        await go("settings?section=repo", 2500)
        await pg.click("#run-mon"); await pg.wait_for_timeout(1000)
        check("Run monitor now dispatched workflow", len(F.R.dispatches) == 1)
        await go("settings?section=repo", 2500)
        txt = await pg.inner_text("#view")
        check("health check: template up to date", "Up to date" in txt and "has everything" in txt)

        # 11. delete the device
        await go("devices/E2E-PI?tab=settings", 1200)
        await pg.click("#delete"); await pg.wait_for_timeout(400)
        await pg.click(".modal-foot .btn.danger"); await pg.wait_for_timeout(2000)
        check("device files removed", not any(p.startswith(("devices/E2E-PI", "inventory/E2E-PI", "jobs/E2E-PI")) for p in F.R.files))
        check("no console errors", not errs)
        if errs: print("   errors:", errs[:5])
        await b.close()

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    if failed:
        sys.exit(1)
    print("E2E PASS")


if __name__ == "__main__":
    asyncio.run(main())
