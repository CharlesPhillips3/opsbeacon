#!/bin/sh
# Shows software RAID (mdadm) status and details for every array.
cat /proc/mdstat 2>/dev/null || { echo "No software RAID on this device."; exit 0; }
for md in $(awk '/^md/ {print $1}' /proc/mdstat); do
  echo; mdadm --detail "/dev/$md" 2>/dev/null || echo "mdadm not installed — showing /proc/mdstat only."
done
