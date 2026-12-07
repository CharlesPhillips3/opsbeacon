#!/bin/sh
# Shows addresses, routes, gateway reachability, DNS and internet connectivity.
ip -br addr
echo; ip route
GW=$(ip route | awk '/default/ {print $3; exit}')
[ -n "$GW" ] && { echo; ping -c 2 -W 2 "$GW" >/dev/null && echo "Gateway $GW: reachable" || echo "Gateway $GW: NOT reachable"; }
echo; getent hosts github.com >/dev/null && echo "DNS: working" || echo "DNS: FAILED"
curl -sS -o /dev/null -m 8 https://github.com && echo "Internet: working" || echo "Internet: FAILED"
