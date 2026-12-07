"""UI check: every console page (demo data) at desktop and phone sizes.

Fails if a page throws, fails to load, or is wider than the screen (sideways scrolling on a phone),
and checks that dialogs close when you navigate away. Usage: python3 tests/layout.py  (needs playwright)
"""
import asyncio, os, pathlib, socket, sys, threading
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
CHROME = os.environ.get("CHROME") or ("/usr/bin/google-chrome" if os.path.exists("/usr/bin/google-chrome") else None)
ROUTES = [
    "home", "tickets", "tickets?view=mine", "tickets?view=risk", "tickets?view=waiting", "tickets/112", "tickets/117", "tickets/118",
    "new", "new?device=MRD-SRV-01", "devices", "devices?status=alerting", "devices/MRD-SRV-01", "devices/MRD-SRV-01?tab=inventory",
    "devices/GLF-YARD-PI-01?tab=settings", "devices/SUMMIT-NAS-PI", "devices/RBCU-TELLER-02?tab=jobs", "devices/GLF-DISPATCH-02?tab=tickets",
    "devices?add=1", "clients", "clients/maple-ridge-dental", "clients/riverbend-cu", "time", "time?period=lastmonth", "reports",
    "reports?client=riverbend-cu", "kb", "kb/sla-policy.md", "kb/sla-policy.md?edit=1", "scripts", "scripts?os=linux&name=raid-status.sh",
    "settings", "settings?section=team", "settings?section=sla", "settings?section=alerts", "settings?section=monitoring",
    "settings?section=replies", "settings?section=repo", "settings?section=appearance", "setup", "help",
]
SIZES = [("desktop", 1440, 900), ("phone-390", 390, 844), ("phone-360", 360, 780), ("phone-320", 320, 640)]

# Elements wider than the screen, ignoring content inside deliberate sideways scrollers (tabs, tables, code).
OVERFLOW_JS = r"""() => {
  const vw = document.documentElement.clientWidth, bad = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el instanceof SVGElement && el.tagName.toLowerCase() !== 'svg') continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    let limit = vw, skip = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll') { skip = true; break; }
      if (ox === 'hidden' || ox === 'clip') { limit = Math.min(vw, p.getBoundingClientRect().right); break; }
    }
    if (!skip && r.right > limit + 1) bad.push(el);
  }
  const top = bad.filter((el) => !bad.some((o) => o !== el && o.contains(el)));
  const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].join('.') : '');
  return { page: document.documentElement.scrollWidth - vw, items: top.slice(0, 4).map((el) => name(el) + ' "' + (el.textContent || '').trim().slice(0, 40) + '"') };
}"""


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close(); return port


async def main():
    port = free_port()
    web = ThreadingHTTPServer(("127.0.0.1", port), partial(Quiet, directory=str(ROOT / "docs")))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}/?nosw#/"
    failures = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        for tag, w, h in SIZES:
            phone = tag.startswith("phone")
            pg = await browser.new_page(viewport={"width": w, "height": h}, is_mobile=phone, has_touch=phone)
            errs = []
            pg.on("pageerror", lambda e: errs.append(f"page error: {e}"))
            pg.on("console", lambda m: errs.append(f"console: {m.text}") if m.type == "error" else None)
            await pg.goto(base + "home"); await pg.wait_for_timeout(1000)
            for r in ROUTES:
                n = len(errs)
                await pg.goto(base + r); await pg.wait_for_timeout(500)
                problems = list(errs[n:])
                if "That didn't load" in await pg.inner_text("#view"):
                    problems.append("page shows 'That didn't load'")
                ov = await pg.evaluate(OVERFLOW_JS)
                if ov["page"] > 0 or ov["items"]:
                    problems.append(f"wider than the screen by {ov['page']}px: " + "; ".join(ov["items"]))
                for prob in problems:
                    failures.append(f"[{tag}] #{r}: {prob}")
            # Dialogs close when you navigate away (e.g. the phone's back gesture).
            await pg.goto(base + "devices?add=1"); await pg.wait_for_timeout(500)
            opened = await pg.locator(".modal-wrap").count()
            await pg.goto(base + "tickets"); await pg.wait_for_timeout(500)
            if not opened or await pg.locator(".modal-wrap").count():
                failures.append(f"[{tag}] add-device dialog {'did not open' if not opened else 'stayed open after navigating away'}")
            print(f"{tag:10} {w}x{h}: {len(ROUTES)} pages checked", flush=True)
            await pg.close()
        await browser.close()
    web.shutdown()
    for f in failures:
        print("FAIL", f)
    print("LAYOUT FAIL" if failures else "LAYOUT PASS")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
