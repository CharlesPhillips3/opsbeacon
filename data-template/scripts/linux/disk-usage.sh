#!/bin/sh
# Filesystem usage and the biggest directories under /var.
df -h -x tmpfs -x devtmpfs -x squashfs
echo; echo "Largest under /var:"; du -xh /var 2>/dev/null | sort -rh | head -n 10
