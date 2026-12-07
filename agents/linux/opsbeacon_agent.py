#!/usr/bin/env python3
"""OpsBeacon agent for Linux / Raspberry Pi.

One run = one check-in. A systemd timer runs it every 5 minutes.
Standard library only (no pip installs needed on a fresh Pi).

Each run:
  1. Reads its monitoring settings (thresholds, watched services, network
     checks) from config.json in the data repo — managed from the console.
  2. Collects health: CPU, memory, disks, temperature, Pi power/throttling,
     software RAID, uptime, IPs, pending updates (+ names), reboot-required,
     watched services, network checks (ping / TCP).
  3. Evaluates checks against thresholds -> alerts.
  4. Writes devices/<id>.json (4 h of metrics + 30-day disk trend).
  5. Once a day writes inventory/<id>.json (hardware + installed packages).
  6. If allow_jobs is on, runs queued jobs from jobs/<id>/ using scripts
     from scripts/linux/ in the same repo, and writes the results back.

Config: /etc/opsbeacon/config.json (mode 600). See install.sh.
"""
import base64
import hashlib
import json
import os
import platform
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

VERSION = "2.0.0"
CONFIG_PATH = os.environ.get("OPSBEACON_CONFIG", "/etc/opsbeacon/config.json")
STATE_DIR = os.environ.get("OPSBEACON_STATE", "/var/lib/opsbeacon")
HISTORY_POINTS = 48  # 4 hours at 5-minute check-ins
TREND_DAYS = 30
API = os.environ.get("OPSBEACON_API_URL", "https://api.github.com")
SCRIPT_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+\.sh$")
HOST_RE = re.compile(r"^[A-Za-z0-9.:_-]{1,253}$")

DEFAULT_THRESHOLDS = {
    "cpu_percent": 90,      # sustained over cpu_samples check-ins
    "cpu_samples": 3,
    "memory_percent": 95,
    "disk_warn_percent": 85,
    "disk_crit_percent": 92,
    "temp_warn_c": 75,
    "temp_crit_c": 82,
    "reboot_days": 7,
    "av_signature_days": 3,
    "probe_failures": 2,    # network check must fail this many times in a row
}


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def log(msg):
    print(f"[opsbeacon] {msg}", flush=True)


# ---------------------------------------------------------------- GitHub API

class GitHub:
    def __init__(self, repo, token):
        self.repo = repo
        self.token = token

    def request(self, method, path, body=None, allow404=False):
        url = path if path.startswith("http") else f"{API}{path}"
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers={
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": f"opsbeacon-agent/{VERSION}",
            **({"Content-Type": "application/json"} if data else {}),
        })
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                raw = r.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            if allow404 and e.code == 404:
                return None
            detail = e.read().decode(errors="replace")[:300]
            hint = " (the agent token was rejected — it may have expired or been deleted)" if e.code == 401 else ""
            raise RuntimeError(f"GitHub {e.code} on {method} {path}{hint}: {detail}") from None

    def contents(self, path):
        return self.request("GET", f"/repos/{self.repo}/contents/{path}", allow404=True)

    def read_text(self, path):
        f = self.contents(path)
        if not f or isinstance(f, list):
            return None, None
        return base64.b64decode(f["content"]).decode("utf-8", errors="replace"), f["sha"]

    def write_text(self, path, text, message, sha=None):
        body = {"message": message, "content": base64.b64encode(text.encode()).decode()}
        if sha:
            body["sha"] = sha
        try:
            return self.request("PUT", f"/repos/{self.repo}/contents/{path}", body)
        except RuntimeError as e:
            # sha went stale (someone else wrote the file) -> refetch once and retry
            if " 409 " in str(e) or " 422 " in str(e):
                _, fresh = self.read_text(path)
                if fresh:
                    body["sha"] = fresh
                elif "sha" in body:
                    del body["sha"]
                return self.request("PUT", f"/repos/{self.repo}/contents/{path}", body)
            raise


# ---------------------------------------------------------------- policy (central settings)

def merge_policy(local_cfg, repo_cfg, device_id, client):
    """Effective thresholds/services/probes: defaults < local < repo global < client < device."""
    pol = (repo_cfg or {}).get("policy") or {}
    cl = (pol.get("clients") or {}).get(client) or {}
    own = (pol.get("devices") or {}).get(device_id) or {}
    th = {**DEFAULT_THRESHOLDS, **(local_cfg.get("thresholds") or {}), **(pol.get("thresholds") or {}),
          **(cl.get("thresholds") or {}), **(own.get("thresholds") or {})}
    services = []
    for s in (local_cfg.get("watch_services") or []) + ((pol.get("watch_services") or {}).get("linux") or []) \
            + ((cl.get("watch_services") or {}).get("linux") or []) + (own.get("watch_services") or []):
        if s and s not in services:
            services.append(s)
    probes = [p for p in (own.get("probes") or []) if isinstance(p, dict) and HOST_RE.match(str(p.get("host", "")))]
    return {"thresholds": th, "services": services, "probes": probes}


# ---------------------------------------------------------------- collectors

def run(cmd, timeout=20):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return -1, ""


def read(path, default=""):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return default


def cpu_percent(interval=1.0):
    def snap():
        parts = read("/proc/stat").splitlines()[0].split()[1:]
        vals = [int(x) for x in parts]
        idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
        return idle, sum(vals)
    i1, t1 = snap()
    time.sleep(interval)
    i2, t2 = snap()
    dt = t2 - t1
    return round(100.0 * (1 - (i2 - i1) / dt), 1) if dt > 0 else 0.0


def cpu_model():
    info = read("/proc/cpuinfo")
    for key in ("model name", "Model", "Hardware"):
        m = re.search(rf"^{key}\s*:\s*(.+)$", info, re.M)
        if m:
            return m.group(1).strip()
    return platform.processor() or platform.machine()


def memory():
    info = {}
    for line in read("/proc/meminfo").splitlines():
        k, _, v = line.partition(":")
        info[k] = int(v.split()[0]) if v.split() else 0
    total = info.get("MemTotal", 0)
    avail = info.get("MemAvailable", info.get("MemFree", 0))
    used = total - avail
    return {"total_mb": total // 1024, "used_mb": used // 1024,
            "percent": round(100.0 * used / total, 1) if total else 0}


REAL_FS = {"ext2", "ext3", "ext4", "xfs", "btrfs", "vfat", "exfat", "ntfs", "ntfs3", "f2fs", "zfs", "fuseblk"}


def disks():
    out, seen = [], set()
    for line in read("/proc/mounts").splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        dev, mount, fs = parts[0], parts[1].replace("\\040", " "), parts[2]
        if fs not in REAL_FS or dev in seen or mount.startswith(("/snap", "/boot/efi")):
            continue
        seen.add(dev)
        try:
            st = os.statvfs(mount)
        except OSError:
            continue
        total = st.f_blocks * st.f_frsize
        if total < 512 * 1024 * 1024:  # skip tiny partitions (e.g. /boot/firmware)
            continue
        free = st.f_bavail * st.f_frsize
        used = total - st.f_bfree * st.f_frsize
        out.append({"mount": mount, "fs": fs, "device": dev,
                    "total_gb": round(total / 1e9, 1), "used_gb": round(used / 1e9, 1),
                    "free_gb": round(free / 1e9, 1),
                    "percent": round(100.0 * used / (used + free), 1) if used + free else 0})
    return out


def temperature():
    best = None
    for i in range(10):
        raw = read(f"/sys/class/thermal/thermal_zone{i}/temp").strip()
        if raw.lstrip("-").isdigit():
            c = int(raw) / 1000.0
            best = c if best is None else max(best, c)
    return round(best, 1) if best is not None else None


def parse_throttled(text):
    """'throttled=0x50005' -> power dict (Raspberry Pi vcgencmd)."""
    m = re.search(r"0x([0-9a-fA-F]+)", text or "")
    if not m:
        return None
    v = int(m.group(1), 16)
    return {"throttled": f"0x{v:x}", "under_voltage": bool(v & 0x1), "freq_capped": bool(v & 0x2),
            "throttled_now": bool(v & 0x4), "under_voltage_since_boot": bool(v & 0x10000)}


def pi_power():
    if not os.path.exists("/usr/bin/vcgencmd"):
        return None
    code, out = run(["vcgencmd", "get_throttled"], timeout=5)
    return parse_throttled(out) if code == 0 else None


def parse_mdstat(text):
    """Software RAID arrays from /proc/mdstat."""
    arrays = []
    lines = (text or "").splitlines()
    for i, line in enumerate(lines):
        m = re.match(r"^(md\S*)\s*:\s*(\S+)\s+(?:\((?:auto-)?read-only\)\s+)?(raid\d+|linear|raid10)?\s*(.*)$", line)
        if not m:
            continue
        name, state, level, rest = m.group(1), m.group(2), m.group(3) or "", m.group(4)
        members_raw = rest.split()
        failed = any("(F)" in x for x in members_raw)
        members = [re.sub(r"\[\d+\]|\(\w\)", "", x) for x in members_raw if not x.startswith("(")]
        detail = " ".join(lines[i + 1:i + 3])
        counts = re.search(r"\[(\d+)/(\d+)\]", detail)
        status = re.search(r"\[([U_]+)\]", detail)
        progress = re.search(r"(recovery|resync|reshape|check)\s*=\s*([\d.]+)%", detail)
        degraded = failed or bool(status and "_" in status.group(1)) or bool(counts and counts.group(1) != counts.group(2))
        arrays.append({
            "name": name, "level": level, "state": f"{progress.group(1)} {progress.group(2)}%" if progress else state,
            "devices": f"{counts.group(2)}/{counts.group(1)}" if counts else "", "status": f"[{status.group(1)}]" if status else "",
            "degraded": degraded, "members": members, "rebuilding": bool(progress and progress.group(1) in ("recovery", "resync", "reshape")),
        })
    return arrays


def ip_addresses():
    code, out = run(["ip", "-j", "-4", "addr"])
    ips = []
    if code == 0 and out:
        try:
            for iface in json.loads(out):
                for a in iface.get("addr_info", []):
                    if not a.get("local", "").startswith("127."):
                        ips.append(a["local"])
        except ValueError:
            pass
    if not ips:
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("10.255.255.255", 1))
            ips.append(s.getsockname()[0])
            s.close()
        except OSError:
            pass
    return ips


def os_name():
    rel = read("/etc/os-release")
    m = re.search(r'^PRETTY_NAME="?([^"\n]+)"?', rel, re.M)
    return m.group(1) if m else f"{platform.system()} {platform.release()}"


def model_name():
    m = read("/proc/device-tree/model").strip("\x00\n ")
    if m:
        return m
    vendor = read("/sys/class/dmi/id/sys_vendor").strip()
    product = read("/sys/class/dmi/id/product_name").strip()
    return f"{vendor} {product}".strip() or platform.machine()


def serial_number():
    m = re.search(r"^Serial\s*:\s*(\S+)", read("/proc/cpuinfo"), re.M)
    if m:
        return m.group(1).lstrip("0") or m.group(1)
    return read("/sys/class/dmi/id/product_serial").strip() or None


def pending_updates(state):
    """apt is slow, so only re-check every 6 hours."""
    cached = state.get("updates")
    if cached and time.time() - cached.get("_ts", 0) < 6 * 3600:
        return {k: v for k, v in cached.items() if not k.startswith("_")}
    result = {"pending": None, "titles": [], "checked_at": now_iso()}
    if os.path.exists("/usr/bin/apt"):
        code, out = run(["apt", "list", "--upgradable"], timeout=120)
        if code == 0:
            names = [l.split("/")[0] for l in out.splitlines() if "/" in l and "upgradable" in l]
            result["pending"], result["titles"] = len(names), names[:50]
    elif os.path.exists("/usr/bin/dnf"):
        code, out = run(["dnf", "-q", "check-update"], timeout=180)
        if code in (0, 100):
            names = [l.split()[0] for l in out.splitlines() if l.strip() and not l.startswith(" ")]
            result["pending"], result["titles"] = len(names), names[:50]
    state["updates"] = {**result, "_ts": time.time()}
    return result


def services(names):
    out = []
    for n in names:
        code, status = run(["systemctl", "is-active", n])
        out.append({"name": n, "status": status or "unknown"})
    return out


def logged_in_user():
    code, out = run(["who"])
    if code == 0 and out:
        return out.splitlines()[0].split()[0]
    return None


def boot_time():
    for line in read("/proc/stat").splitlines():
        if line.startswith("btime"):
            ts = int(line.split()[1])
            return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), int(time.time() - ts)
    up = float(read("/proc/uptime", "0").split()[0] or 0)
    return None, int(up)


# ---------------------------------------------------------------- network checks

def probe_once(p):
    """Ping (no port) or TCP connect (port). Returns (ok, latency_ms, error)."""
    host = str(p["host"])
    port = p.get("port")
    if port:
        start = time.time()
        try:
            with socket.create_connection((host, int(port)), timeout=3):
                return True, round((time.time() - start) * 1000, 1), None
        except OSError as e:
            return False, None, (e.strerror or str(e))[:80]
    code, out = run(["ping", "-c", "1", "-W", "2", host], timeout=6)
    if code == 0:
        m = re.search(r"time[=<]([\d.]+)", out)
        return True, float(m.group(1)) if m else None, None
    return False, None, "no reply" if code == 1 else "ping failed"


def run_probes(probes, state):
    fails = state.setdefault("probe_fails", {})
    results = []
    for p in probes[:25]:
        name = str(p.get("name") or p["host"])[:60]
        ok, ms, err = probe_once(p)
        fails[name] = 0 if ok else fails.get(name, 0) + 1
        results.append({"name": name, "target": f"{p['host']}:{p['port']}" if p.get("port") else p["host"],
                        "ok": ok, "latency_ms": ms, "fails": fails[name], **({"error": err} if err else {})})
    for stale in [k for k in fails if k not in {r["name"] for r in results}]:
        del fails[stale]
    return results


# ---------------------------------------------------------------- checks

def evaluate(dev, history, th):
    alerts = []
    recent = [h["cpu"] for h in history[-int(th["cpu_samples"]):]]
    if len(recent) >= th["cpu_samples"] and min(recent) >= th["cpu_percent"]:
        alerts.append({"check": "cpu", "severity": "warning",
                       "message": f"CPU above {th['cpu_percent']}% for {th['cpu_samples']} check-ins in a row"})
    if dev["memory"]["percent"] >= th["memory_percent"]:
        alerts.append({"check": "memory", "severity": "warning", "message": f"Memory at {dev['memory']['percent']}%"})
    for d in dev["disks"]:
        if d["percent"] >= th["disk_crit_percent"]:
            sev = "critical"
        elif d["percent"] >= th["disk_warn_percent"]:
            sev = "warning"
        else:
            continue
        alerts.append({"check": f"disk:{d['mount']}", "severity": sev,
                       "message": f"Disk {d['mount']} is {d['percent']:.0f}% full ({d['free_gb']} GB free)"})
    t = dev.get("temperature_c")
    if t is not None and t >= th["temp_warn_c"]:
        alerts.append({"check": "temperature", "severity": "critical" if t >= th["temp_crit_c"] else "warning",
                       "message": f"CPU temperature {t}°C"})
    pw = dev.get("power")
    if pw and pw.get("under_voltage"):
        alerts.append({"check": "power", "severity": "warning", "message": "Under-voltage detected — check the power supply / cable"})
    elif pw and pw.get("throttled_now"):
        alerts.append({"check": "power", "severity": "warning", "message": "CPU is being throttled (heat or power)"})
    for r in dev.get("raid") or []:
        if r["degraded"] and not r.get("rebuilding"):
            alerts.append({"check": f"raid:{r['name']}", "severity": "critical",
                           "message": f"RAID {r['name']} is degraded {r.get('status', '')} — a disk has failed or been removed".replace("  ", " ")})
        elif r.get("rebuilding"):
            alerts.append({"check": f"raid:{r['name']}", "severity": "warning", "message": f"RAID {r['name']} is rebuilding ({r['state']})"})
    for s in dev["services"]:
        if s["status"] != "active":
            alerts.append({"check": f"service:{s['name']}", "severity": "critical",
                           "message": f"Service {s['name']} is {s['status']}"})
    for p in dev.get("probes") or []:
        if not p["ok"] and p["fails"] >= th["probe_failures"]:
            alerts.append({"check": f"probe:{p['name']}", "severity": "critical",
                           "message": f"{p['name']} ({p['target']}) is not responding — {p['fails']} checks in a row"})
    if dev["reboot_required"] and dev["uptime_sec"] > th["reboot_days"] * 86400:
        alerts.append({"check": "reboot", "severity": "warning", "message": "Reboot required (pending updates)"})
    return alerts


# ---------------------------------------------------------------- inventory + trend

def collect_inventory(dev):
    disks_hw = []
    code, out = run(["lsblk", "-J", "-b", "-d", "-o", "NAME,SIZE,MODEL,TYPE,ROTA"])
    if code == 0 and out:
        try:
            for b in json.loads(out).get("blockdevices", []):
                if b.get("type") == "disk" and not str(b.get("name", "")).startswith(("loop", "zram", "ram")):
                    disks_hw.append({"name": b["name"], "model": (b.get("model") or "").strip(), "size_gb": round(int(b.get("size") or 0) / 1e9, 1),
                                     "type": "HDD" if str(b.get("rota")) in ("1", "True", "true") else "SSD"})
        except ValueError:
            pass
    nics = []
    for name in sorted(os.listdir("/sys/class/net")) if os.path.isdir("/sys/class/net") else []:
        if name == "lo":
            continue
        nics.append({"name": name, "mac": read(f"/sys/class/net/{name}/address").strip(), "state": read(f"/sys/class/net/{name}/operstate").strip()})
    software = []
    if os.path.exists("/usr/bin/apt-mark"):
        code, out = run(["apt-mark", "showmanual"], timeout=60)
        names = out.split() if code == 0 else []
        if names:
            code, out = run(["dpkg-query", "-W", "-f=${Package}\t${Version}\n", *names[:400]], timeout=60)
            for line in out.splitlines():
                if "\t" in line:
                    n, v = line.split("\t", 1)
                    software.append({"name": n, "version": v})
    elif os.path.exists("/usr/bin/rpm"):
        code, out = run(["rpm", "-qa", "--qf", "%{NAME}\t%{VERSION}-%{RELEASE}\n"], timeout=60)
        software = [dict(zip(("name", "version"), l.split("\t", 1))) for l in out.splitlines()[:400] if "\t" in l]
    rel = read("/etc/os-release")
    vid = re.search(r'^VERSION_ID="?([^"\n]+)"?', rel, re.M)
    install = None
    try:
        install = datetime.fromtimestamp(os.stat("/etc/machine-id").st_mtime, timezone.utc).strftime("%Y-%m-%d")
    except OSError:
        pass
    return {
        "id": dev["id"],
        "hardware": {"manufacturer": read("/sys/class/dmi/id/sys_vendor").strip() or ("Raspberry Pi Ltd" if "Raspberry" in dev["model"] else ""),
                     "model": dev["model"], "serial": serial_number(), "bios": read("/sys/class/dmi/id/bios_version").strip() or None,
                     "cpu": dev["cpu"]["model"], "cores": dev["cpu"]["cores"], "memory_gb": round(dev["memory"]["total_mb"] / 1024, 1),
                     "disks": disks_hw, "nics": nics},
        "os": {"name": dev["os"], "version": vid.group(1) if vid else None, "kernel": dev.get("kernel"), "install_date": install},
        "software": sorted(software, key=lambda s: s["name"]),
        "software_count": len(software),
    }


def update_trend(state, dev):
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    trend = state.get("disk_trend", [])
    point = {"d": day, "v": {d["mount"]: d["percent"] for d in dev["disks"]}}
    if trend and trend[-1]["d"] == day:
        trend[-1] = point
    else:
        trend.append(point)
    state["disk_trend"] = trend[-TREND_DAYS:]
    return state["disk_trend"]


def maybe_write_inventory(gh, dev, state):
    """Collect at most every 24 h; write only if it changed or a week has passed."""
    if time.time() - state.get("inventory_try", 0) < 24 * 3600:
        return state.get("inventory_at")
    state["inventory_try"] = time.time()
    inv = collect_inventory(dev)
    digest = hashlib.sha256(json.dumps(inv, sort_keys=True).encode()).hexdigest()
    if digest == state.get("inventory_hash") and time.time() - state.get("inventory_written", 0) < 7 * 86400:
        return state.get("inventory_at")
    inv["collected_at"] = now_iso()
    path = f"inventory/{dev['id']}.json"
    _, sha = gh.read_text(path)
    gh.write_text(path, json.dumps(inv, indent=2), f"Inventory {dev['id']}", sha)
    state.update(inventory_hash=digest, inventory_written=time.time(), inventory_at=inv["collected_at"])
    log(f"inventory written ({inv['software_count']} packages)")
    return inv["collected_at"]


# ---------------------------------------------------------------- jobs

def run_jobs(gh, cfg, device_id):
    listing = gh.contents(f"jobs/{device_id}")
    if not isinstance(listing, list):
        return 0
    ran = 0
    for f in sorted(listing, key=lambda x: x["name"]):
        if not f["name"].endswith(".json"):
            continue
        text, sha = gh.read_text(f["path"])
        try:
            job = json.loads(text or "{}")
        except ValueError:
            continue
        if job.get("status") != "queued":
            continue
        script = job.get("script", "")
        job["started_at"] = now_iso()
        if not SCRIPT_NAME_RE.match(script):
            job.update(status="failed", exit_code=-1, output=f"Rejected script name: {script!r}")
        else:
            body, _ = gh.read_text(f"scripts/linux/{script}")
            if body is None:
                job.update(status="failed", exit_code=-1, output=f"scripts/linux/{script} not found in repo")
            else:
                log(f"running job {job.get('id')} ({script})")
                path = os.path.join(STATE_DIR, "job.sh")
                with open(path, "w") as fh:
                    fh.write(body)
                os.chmod(path, 0o700)
                timeout = int(cfg.get("job_timeout_sec", 600))
                try:
                    p = subprocess.run(["/bin/sh", path], capture_output=True, text=True, timeout=timeout)
                    output, code = (p.stdout + ("\n" + p.stderr if p.stderr else "")), p.returncode
                except subprocess.TimeoutExpired:
                    output, code = f"Timed out after {timeout}s", -1
                finally:
                    os.remove(path)
                job.update(status="done" if code == 0 else "failed", exit_code=code, output=output[-20000:])
        job["finished_at"] = now_iso()
        job["agent_version"] = VERSION
        gh.write_text(f["path"], json.dumps(job, indent=2), f"Job {job.get('id')} {job['status']} on {device_id}", sha)
        ran += 1
    return ran


# ---------------------------------------------------------------- main

def load_state():
    try:
        with open(os.path.join(STATE_DIR, "state.json")) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(state):
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = os.path.join(STATE_DIR, "state.json.tmp")
    with open(tmp, "w") as f:
        json.dump(state, f)
    os.replace(tmp, os.path.join(STATE_DIR, "state.json"))


def collect(cfg, state, policy):
    boot, uptime = boot_time()
    mem = memory()
    th = policy["thresholds"]
    dev = {
        "id": cfg["device_id"],
        "hostname": socket.gethostname(),
        "client": cfg.get("client"),
        "platform": "linux",
        "os": os_name(),
        "kernel": platform.release(),
        "model": model_name(),
        "serial": serial_number(),
        "agent_version": VERSION,
        "last_seen": now_iso(),
        "boot_time": boot,
        "uptime_sec": uptime,
        "logged_in_user": logged_in_user(),
        "cpu": {"model": cpu_model(), "cores": os.cpu_count(), "percent": cpu_percent(),
                "load": [round(x, 2) for x in os.getloadavg()]},
        "memory": mem,
        "disks": disks(),
        "network": {"ips": ip_addresses()},
        "temperature_c": temperature(),
        "power": pi_power(),
        "raid": parse_mdstat(read("/proc/mdstat")) or None,
        "updates": pending_updates(state),
        "reboot_required": os.path.exists("/var/run/reboot-required"),
        "services": services(policy["services"]),
        "probes": run_probes(policy["probes"], state),
        "security": None,
        "allow_jobs": bool(cfg.get("allow_jobs")),
        "source": cfg.get("source"),
        "policy": {"thresholds": th, "services": policy["services"], "probes": [p.get("name") or p["host"] for p in policy["probes"]]},
    }
    history = state.get("history", [])
    history.append({"t": dev["last_seen"], "cpu": dev["cpu"]["percent"], "mem": mem["percent"],
                    "disk": max([d["percent"] for d in dev["disks"]] or [0])})
    history = history[-HISTORY_POINTS:]
    state["history"] = history
    dev["history"] = history
    dev["disk_trend"] = update_trend(state, dev)
    dev["alerts"] = evaluate(dev, history, th)
    return dev


def main():
    dry = "--dry-run" in sys.argv
    with open(CONFIG_PATH) as f:
        cfg = json.load(f)
    if not cfg.get("device_id"):
        cfg["device_id"] = socket.gethostname().upper()
    state = load_state()
    gh = None if dry else GitHub(cfg["repo"], cfg["token"])
    repo_cfg = None
    if gh:
        try:
            text, _ = gh.read_text("config.json")
            repo_cfg = json.loads(text) if text else {}
            state["repo_cfg"] = repo_cfg
        except (RuntimeError, ValueError, OSError) as e:
            log(f"using cached settings ({e})")
            repo_cfg = state.get("repo_cfg")
    policy = merge_policy(cfg, repo_cfg, cfg["device_id"], cfg.get("client"))
    dev = collect(cfg, state, policy)
    if dry:
        print(json.dumps(dev, indent=2))
        save_state(state)
        return 0
    try:
        dev["inventory_at"] = maybe_write_inventory(gh, dev, state)
    except (RuntimeError, OSError) as e:
        log(f"inventory skipped: {e}")
        dev["inventory_at"] = state.get("inventory_at")
    path = f"devices/{cfg['device_id']}.json"
    _, sha = gh.read_text(path)
    gh.write_text(path, json.dumps(dev, indent=2), f"Check-in {cfg['device_id']}", sha)
    log(f"checked in: cpu {dev['cpu']['percent']}% mem {dev['memory']['percent']}% alerts {len(dev['alerts'])}")
    if cfg.get("allow_jobs"):
        n = run_jobs(gh, cfg, cfg["device_id"])
        if n:
            log(f"ran {n} job(s)")
    save_state(state)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # keep the timer quiet but visible in journalctl
        log(f"error: {e}")
        sys.exit(1)
