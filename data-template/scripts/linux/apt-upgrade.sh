#!/bin/sh
# Installs all pending apt updates non-interactively.
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get -y -q -o Dpkg::Options::=--force-confold upgrade
[ -f /var/run/reboot-required ] && echo "Reboot required." || echo "No reboot needed."
