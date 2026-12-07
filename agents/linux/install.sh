#!/bin/sh
# OpsBeacon agent installer for Raspberry Pi OS / Debian / Ubuntu / Fedora.
#
# Easiest: use Devices → Add device in the console; it builds this command for you:
#   curl -fsSL https://raw.githubusercontent.com/CharlesPhillips3/opsbeacon/main/agents/linux/install.sh | sudo sh -s -- --repo OWNER/opsbeacon-data --token github_pat_xxx --client my-client
#
# Options:
#   --repo OWNER/NAME     private data repo the agent reports to (required)
#   --token TOKEN         fine-grained token: Contents read/write on that repo only (required)
#   --client SLUG         client short name from Settings (e.g. great-lakes-freight)
#   --device-id ID        defaults to the hostname in upper case
#   --services a,b,c      extra systemd services to watch (more can be added centrally in the console)
#   --allow-jobs          let this device run scripts from scripts/linux/ in the repo
#   --interval MIN        check-in interval in minutes (default 5)
#   --base URL            where to download the agent from (default: the CharlesPhillips3/opsbeacon repo)
set -eu

BASE="${OPSBEACON_BASE:-https://raw.githubusercontent.com/CharlesPhillips3/opsbeacon/main}"
REPO="" TOKEN="" CLIENT="" DEVICE_ID="" SERVICES="" ALLOW_JOBS=false INTERVAL=5

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --client) CLIENT="$2"; shift 2 ;;
    --device-id) DEVICE_ID="$2"; shift 2 ;;
    --services) SERVICES="$2"; shift 2 ;;
    --allow-jobs) ALLOW_JOBS=true; shift ;;
    --interval) INTERVAL="$2"; shift 2 ;;
    --base) BASE="${2%/}"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0" 2>/dev/null || echo "See https://github.com/CharlesPhillips3/opsbeacon"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
[ -n "$REPO" ] && [ -n "$TOKEN" ] || { echo "--repo and --token are required (see --help)." >&2; exit 2; }
case "$TOKEN" in PASTE_AGENT_TOKEN*) echo "Paste your real agent token into the command first (Devices → Add device)." >&2; exit 2 ;; esac
command -v python3 >/dev/null || { echo "python3 is required (sudo apt install python3)." >&2; exit 1; }
command -v curl >/dev/null || { echo "curl is required (sudo apt install curl)." >&2; exit 1; }
[ -n "$DEVICE_ID" ] || DEVICE_ID="$(hostname | tr '[:lower:]' '[:upper:]')"
case "$DEVICE_ID" in *[!A-Za-z0-9._-]*) echo "Device id may only contain letters, digits, . _ -" >&2; exit 2 ;; esac

echo "==> Installing OpsBeacon agent as $DEVICE_ID -> $REPO"
install -d -m 755 /opt/opsbeacon
install -d -m 700 /etc/opsbeacon /var/lib/opsbeacon

HERE="$(cd "$(dirname "$0")" 2>/dev/null && pwd || echo /nonexistent)"
if [ -f "$HERE/opsbeacon_agent.py" ]; then
  install -m 755 "$HERE/opsbeacon_agent.py" /opt/opsbeacon/opsbeacon_agent.py
else
  curl -fsSL "$BASE/agents/linux/opsbeacon_agent.py" -o /opt/opsbeacon/opsbeacon_agent.py.new
  python3 -m py_compile /opt/opsbeacon/opsbeacon_agent.py.new
  mv /opt/opsbeacon/opsbeacon_agent.py.new /opt/opsbeacon/opsbeacon_agent.py
  chmod 755 /opt/opsbeacon/opsbeacon_agent.py
fi
for f in uninstall.sh; do curl -fsSL "$BASE/agents/linux/$f" -o "/opt/opsbeacon/$f" 2>/dev/null && chmod 755 "/opt/opsbeacon/$f" || true; done

# Write config with python so values are JSON-escaped safely.
umask 077
REPO="$REPO" TOKEN="$TOKEN" CLIENT="$CLIENT" DEVICE_ID="$DEVICE_ID" SERVICES="$SERVICES" ALLOW_JOBS="$ALLOW_JOBS" BASE="$BASE" python3 - <<'PY'
import json, os
cfg = {
    "repo": os.environ["REPO"],
    "token": os.environ["TOKEN"],
    "client": os.environ["CLIENT"] or None,
    "device_id": os.environ["DEVICE_ID"],
    "watch_services": [s.strip() for s in os.environ["SERVICES"].split(",") if s.strip()],
    "allow_jobs": os.environ["ALLOW_JOBS"] == "true",
    "source": os.environ["BASE"],
    "thresholds": {},
}
with open("/etc/opsbeacon/config.json", "w") as f:
    json.dump(cfg, f, indent=2)
PY
chmod 600 /etc/opsbeacon/config.json

cat > /etc/systemd/system/opsbeacon-agent.service <<EOF
[Unit]
Description=OpsBeacon agent check-in
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/opsbeacon/opsbeacon_agent.py
TimeoutStartSec=900
EOF

cat > /etc/systemd/system/opsbeacon-agent.timer <<EOF
[Unit]
Description=Run OpsBeacon agent every ${INTERVAL} minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=${INTERVAL}min
RandomizedDelaySec=30
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now opsbeacon-agent.timer
echo "==> First check-in (takes ~10 seconds)…"
if systemctl start opsbeacon-agent.service; then
  echo "==> Done. $DEVICE_ID should appear under Devices in the console within a minute."
else
  echo "!! First check-in failed. See: journalctl -u opsbeacon-agent -n 30" >&2
  exit 1
fi
echo "   Logs:      journalctl -u opsbeacon-agent -f"
echo "   Uninstall: sudo sh /opt/opsbeacon/uninstall.sh"
