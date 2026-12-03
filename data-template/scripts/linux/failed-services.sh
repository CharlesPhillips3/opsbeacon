#!/bin/sh
# Lists failed systemd units and recent errors.
systemctl --failed --no-pager
echo; journalctl -p err -n 30 --no-pager 2>/dev/null
