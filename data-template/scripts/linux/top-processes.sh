#!/bin/sh
# Top 15 processes by CPU.
ps aux --sort=-%cpu | head -n 16
