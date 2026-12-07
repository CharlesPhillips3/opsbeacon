# Network checks (routers, cameras, printers, NAS)

Any device running the agent can watch other equipment on its network:

1. Open the device that sits on that network (a Raspberry Pi works great as a site probe).
2. **Settings → Network checks → Add**: give it a name and a host/IP. Add a port to check a
   service (e.g. 443 for a web UI, 445 for file sharing); leave it blank to ping.
3. On the next check-in the results appear on the device's *Overview*.

If a target fails **2 checks in a row** (changeable), the device raises a critical alert and the
monitor opens a ticket. It closes itself when the target comes back.
