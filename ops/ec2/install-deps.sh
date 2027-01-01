#!/usr/bin/env bash
# Invoked only by cloud-deps@.service, never with the live checkout as cwd.
set -euo pipefail
build=/home/ec2-user/.local/state/cloud-deploy/build
[[ $(pwd -P) == "$build" ]]
case "$1" in
  main) version=22.20.0; dir="$build/tree" ;;
  agent) version=24.24.0; dir="$build/tree/agents/ecn-agent" ;;
  *) exit 64 ;;
esac
cd -- "$dir"
[[ $(pwd -P) == "$dir" && ( -f package-lock.json || -f npm-shrinkwrap.json ) && ! -e node_modules ]]
# Refuse to run if cgroup v2 or either hard limit isn't actually applied.
group="/sys/fs/cgroup$(awk -F: '$1 == "0" {print $3}' /proc/self/cgroup)"
[[ $(<"$group/memory.max") == 301989888 && $(<"$group/memory.swap.max") == 536870912 ]]
bin="/home/ec2-user/.nvm/versions/node/v$version/bin"
export PATH="$bin:/usr/bin:/bin" HOME=/home/ec2-user
export NODE_OPTIONS=--max-old-space-size=384 npm_config_jobs=1
export TMPDIR="$build/tmp"
mkdir -p "$TMPDIR"
"$bin/node" "$bin/../lib/node_modules/npm/bin/npm-cli.js" ci \
  --no-audit --no-fund --maxsockets=2 --cache="$build/cache" &
pid=$!
while kill -0 "$pid" 2>/dev/null; do
  if (( $(df -Pm . | awk 'END {print $4}') < 256 )); then
    touch "$build/low-disk"
    exit 75 # systemd kills the entire control group
  fi
  sleep 1
done
wait "$pid"
