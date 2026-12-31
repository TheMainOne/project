#!/usr/bin/env bash
# Run as ec2-user. Validate the replacement before retiring the old stop timer.
set -euo pipefail
cd -- "$(dirname -- "$0")/../.."
unit="$PWD/deploy/systemd/jarvis-ecn.service"
node_bin=$(awk -F '=' '/^ExecStartPre=/{split($2,a," "); print a[1]}' "$unit")
JARVIS_WORK_HOURS_ONLY=true "$node_bin" --use-system-ca scripts/check-ec2.js
sudo systemd-analyze verify "$unit"

if systemctl cat jarvis-hours.timer >/dev/null 2>&1; then
  sudo systemctl disable --now jarvis-hours.timer
fi
if systemctl cat jarvis-hours.service >/dev/null 2>&1; then
  sudo systemctl stop jarvis-hours.service
fi
sudo install -o root -g root -m 0644 "$unit" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable jarvis-ecn.service
sudo systemctl restart jarvis-ecn.service
systemctl is-active jarvis-ecn.service
