#!/usr/bin/env bash
# Compatibility entry point for the previous installer. Read-only preflight.
set -euo pipefail
cd -- "$(dirname -- "$0")/../.."
units="$PWD/deploy/systemd"
node_bin=/home/ec2-user/.nvm/versions/node/v24.24.0/bin/node
[[ $(id -un) == ec2-user ]] || { echo "Run as ec2-user." >&2; exit 1; }
echo "Checks only. No units will be changed or started. See deploy/EC2_RU.md."
JARVIS_WORK_HOURS_ONLY=true "$node_bin" --use-system-ca scripts/check-ec2.js
systemd-analyze verify "$units/jarvis-ecn.service" "$units/jarvis-hours.service" "$units/jarvis-hours.timer"
systemctl is-active jarvis-hours.timer
[[ $(systemctl is-enabled jarvis-hours.timer) == enabled ]]
[[ $(systemctl show -p LoadState --value jarvis-hours.service) == loaded ]]
case "$(systemctl show -p UnitFileState --value jarvis-ecn.service)" in
  static|disabled) echo "Timer active. Verify actual unit contents and overrides per EC2_RU.md." ;;
  *) echo "Unexpected agent unit state. Check boot configuration." >&2; exit 1 ;;
esac
