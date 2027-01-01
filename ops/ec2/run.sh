#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $(id -un) == ec2-user ]]
export HOME=/home/ec2-user
export PATH=/usr/bin:/usr/local/bin:/bin
unset NODE_OPTIONS NODE_PATH GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE
cd "$HOME/deploy-webhook"
state="$HOME/.local/state/cloud-deploy"
mkdir -p "$state"
node="$HOME/.nvm/versions/node/v22.20.0/bin/node"
# --no-fork keeps the same PID for PM2 and releases the lock on process exit.
cli=("$node" --max-old-space-size=96 ec2/deploy.mjs)
if [[ ${1:-} == verify ]]; then exec "${cli[@]}" verify; fi
exec /usr/bin/flock --nonblock --conflict-exit-code 75 --no-fork \
  "$state/deploy.lock" "${cli[@]}" "$@"
