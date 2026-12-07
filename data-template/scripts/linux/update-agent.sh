#!/bin/sh
# Updates the OpsBeacon agent on this device to the latest version.
set -e
BASE=$(python3 -c 'import json;print(json.load(open("/etc/opsbeacon/config.json")).get("source") or "https://raw.githubusercontent.com/CharlesPhillips3/opsbeacon/main")')
OLD=$(sed -n 's/^VERSION = "\(.*\)"/\1/p' /opt/opsbeacon/opsbeacon_agent.py)
curl -fsSL "$BASE/agents/linux/opsbeacon_agent.py" -o /opt/opsbeacon/opsbeacon_agent.py.new
python3 -m py_compile /opt/opsbeacon/opsbeacon_agent.py.new
mv /opt/opsbeacon/opsbeacon_agent.py.new /opt/opsbeacon/opsbeacon_agent.py
chmod 755 /opt/opsbeacon/opsbeacon_agent.py
NEW=$(sed -n 's/^VERSION = "\(.*\)"/\1/p' /opt/opsbeacon/opsbeacon_agent.py)
echo "Agent updated: $OLD -> $NEW (takes effect on the next check-in)."
