#!/bin/sh
# Shows disk usage per filesystem and the biggest folders under /var.
df -h -x tmpfs -x devtmpfs -x squashfs
echo; echo "Largest under /var:"; du -xh /var 2>/dev/null | sort -rh | head -n 10
