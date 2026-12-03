#!/bin/sh
# OpsBeacon agent installer for Raspberry Pi OS / Debian / Ubuntu / Fedora.
#
#   curl -fsSL https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main/agents/linux/install.sh -o install.sh
#   sudo sh install.sh --repo OWNER/opsbeacon-data --client my-client --token github_pat_xxx [--allow-jobs]
#
# Options:
#   --repo OWNER/NAME     private data repo the agent reports to (required)
#   --token TOKEN         fine-grained PAT: Contents read/write on that repo only (required)
#   --client SLUG         client slug from config.json (e.g. great-lakes-freight)
#   --device-id ID        defaults to the hostname in upper case
#   --services a,b,c      systemd services to watch (default: ssh)
#   --allow-jobs          let this device run scripts from scripts/linux/ in the repo
#   --interval MIN        check-in interval in minutes (default 5)
set -eu

BASE="${OPSBEACON_BASE:-https://raw.githubusercontent.com/hardwaremack-prog/opsbeacon/main}"
REPO="" TOKEN="" CLIENT="" DEVICE_ID="" SERVICES="ssh" ALLOW_JOBS=false INTERVAL=5

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --client) CLIENT="$2"; shift 2 ;;
    --device-id) DEVICE_ID="$2"; shift 2 ;;
    --services) SERVICES="$2"; shift 2 ;;
    --allow-jobs) ALLOW_JOBS=true; shift ;;
    --interval) INTERVAL="$2"; shift 2 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
[ -n "$REPO" ] && [ -n "$TOKEN" ] || { echo "--repo and --token are required (see --help)." >&2; exit 2; }
command -v python3 >/dev/null || { echo "python3 is required." >&2; exit 1; }
[ -n "$DEVICE_ID" ] || DEVICE_ID="$(hostname | tr '[:lower:]' '[:upper:]')"
case "$DEVICE_ID" in *[!A-Za-z0-9._-]*) echo "Device id may only contain letters, digits, . _ -" >&2; exit 2 ;; esac

echo "==> Installing OpsBeacon agent as $DEVICE_ID -> $REPO"
install -d -m 755 /opt/opsbeacon
install -d -m 700 /etc/opsbeacon /var/lib/opsbeacon

HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$HERE/opsbeacon_agent.py" ]; then
  install -m 755 "$HERE/opsbeacon_agent.py" /opt/opsbeacon/opsbeacon_agent.py
else
  curl -fsSL "$BASE/agents/linux/opsbeacon_agent.py" -o /opt/opsbeacon/opsbeacon_agent.py
  chmod 755 /opt/opsbeacon/opsbeacon_agent.py
fi

# Write config with python so values are JSON-escaped safely.
umask 077
REPO="$REPO" TOKEN="$TOKEN" CLIENT="$CLIENT" DEVICE_ID="$DEVICE_ID" SERVICES="$SERVICES" ALLOW_JOBS="$ALLOW_JOBS" python3 - <<'PY'
import json, os
cfg = {
    "repo": os.environ["REPO"],
    "token": os.environ["TOKEN"],
    "client": os.environ["CLIENT"] or None,
    "device_id": os.environ["DEVICE_ID"],
    "watch_services": [s.strip() for s in os.environ["SERVICES"].split(",") if s.strip()],
    "allow_jobs": os.environ["ALLOW_JOBS"] == "true",
    "thresholds": {},
}
with open("/etc/opsbeacon/config.json", "w") as f:
    json.dump(cfg, f, indent=2)
PY
chmod 600 /etc/opsbeacon/config.json

cat > /etc/systemd/system/opsbeacon-agent.service <<EOF
[Unit]
Description=OpsBeacon RMM agent check-in
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/opsbeacon/opsbeacon_agent.py
TimeoutStartSec=600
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
echo "==> First check-in…"
if systemctl start opsbeacon-agent.service; then
  echo "==> Done. $DEVICE_ID should appear under Devices in the console."
else
  echo "!! First check-in failed. See: journalctl -u opsbeacon-agent -n 30" >&2
  exit 1
fi
echo "   Logs:      journalctl -u opsbeacon-agent -f"
echo "   Uninstall: sudo sh uninstall.sh  (or: systemctl disable --now opsbeacon-agent.timer)"
