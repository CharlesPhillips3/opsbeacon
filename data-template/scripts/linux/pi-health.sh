#!/bin/sh
# Raspberry Pi temperature, throttling and power status.
command -v vcgencmd >/dev/null || { echo "vcgencmd not found (not a Pi?)"; exit 0; }
vcgencmd measure_temp
T=$(vcgencmd get_throttled | cut -d= -f2)
echo "throttled=$T"
[ "$T" = "0x0" ] && echo "No under-voltage or throttling." || echo "WARNING: under-voltage/throttling flags set ($T)."
uptime
