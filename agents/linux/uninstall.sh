#!/bin/sh
# Removes the OpsBeacon agent from this machine. Device history stays in the data repo.
set -eu
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
systemctl disable --now opsbeacon-agent.timer 2>/dev/null || true
rm -f /etc/systemd/system/opsbeacon-agent.timer /etc/systemd/system/opsbeacon-agent.service
systemctl daemon-reload
rm -rf /opt/opsbeacon /etc/opsbeacon /var/lib/opsbeacon
echo "OpsBeacon agent removed. Delete devices/<id>.json from the data repo to drop it from the console."
