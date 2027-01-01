#!/usr/bin/env bash
# Read-only observations. No PM2/Docker clients, raw commands, environment or log lines.
set -uo pipefail
export LC_ALL=C SYSTEMD_PAGER=cat
shopt -s nullglob

cron_summary() {
  awk '
    /^[[:space:]]*(#|$|[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=)/ { next }
    {
      kind=""
      if (/\/usr\/bin\/node([[:space:]]|$)/) kind="system-node"
      else if (/\/v22\.20\.0\/bin\/node/) kind="nvm-22"
      else if (/\/v24\.24\.0\/bin\/node/) kind="nvm-24"
      else if (/(^|[^[:alnum:]_])(node|nvm|npm|npx|pm2)([^[:alnum:]_]|$)/) kind="check-PATH"
      if (/docker|containerd/) kind=kind ? kind "+container" : "container"
      if (kind) printf "line=%d runtime=%s\n", NR, kind
      count++
    }
    END { printf "candidate lines=%d\n", count }
  '
}

nginx_summary() {
  # Count only known patterns. Different directives may belong to different vhosts.
  awk '
    { sub(/#.*/, ""); line=tolower($0) }
    line ~ /server_name[[:space:]].*cloudcompliance\.duckdns\.org/ { domains++ }
    line ~ /location[[:space:]]+=[[:space:]]+\/deploy[[:space:]]*\{/ { exact++ }
    line ~ /proxy_pass[[:space:]]+http:\/\/127\.0\.0\.1:4000[;\/]/ { proxy++ }
    line ~ /proxy_(pass_request_(body|headers)[[:space:]]+off|set_(body|header[[:space:]]+x-(hub-|github-)))/ { review++ }
    line ~ /proxy_pass[[:space:]].*:4310[;\/]/ { agent++ }
    END { printf "lines=%d domain=%d exact-deploy=%d loopback-4000=%d body-or-header-overrides=%d direct-4310=%d\n", NR, domains, exact, proxy, review, agent }
  '
}

case "${1:-}" in
  --cron-stdin) cron_summary; exit $? ;;
  --nginx-stdin) nginx_summary; exit $? ;;
  '') ;;
  *) exit 64 ;;
esac
[[ $(id -un) == ec2-user ]] || { echo "Run as ec2-user without sudo." >&2; exit 1; }
project=/home/ec2-user/project
state=/home/ec2-user/.local/state/cloud-deploy
pm2_home=${PM2_HOME:-/home/ec2-user/.pm2}

echo '== Capacity =='
TZ=America/New_York date
awk '/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ {printf "%s %d MiB\n",$1,$2/1024}' /proc/meminfo
awk '/^oom_kill / {print "OOM kills since boot", $2}' /proc/vmstat
[[ ! -r /proc/pressure/memory ]] || cat /proc/pressure/memory
[[ ! -r /sys/fs/cgroup/cgroup.controllers ]] || cat /sys/fs/cgroup/cgroup.controllers
awk '$3=="swap"{n++} END{print "fstab swap entries",n+0}' /etc/fstab
df -Pm "$project" "$HOME" /tmp
df -Pi "$project"
for path in "$project"/{.git,node_modules,agents/ecn-agent/node_modules,uploads,logs} \
    "$HOME/.npm" "$state" "$pm2_home"/{logs,pm2.log} /var/log/nginx; do
  [[ -e "$path" ]] || continue
  du -sm -- "$path" 2>/dev/null || echo 'WARN incomplete disk usage'
done
journalctl --disk-usage 2>/dev/null || echo 'WARN no journal access'

echo '== Runtime =='
for node in /usr/bin/node /home/ec2-user/.nvm/versions/node/v{22.20.0,24.24.0}/bin/node; do
  printf '%s ' "$node"
  NODE_OPTIONS='' "$node" --version 2>/dev/null || echo 'unavailable'
done
for unit in pm2-ec2-user.service jarvis-{ecn.service,hours.service,hours.timer} \
    nginx.service docker.{socket,service} containerd.service crond.service logrotate.timer \
    cloud-deps@{main,agent}.service; do
  systemctl show "$unit" -p Id -p LoadState -p UnitFileState -p ActiveState -p SubState \
    -p MainPID -p MemoryCurrent -p MemoryPeak -p NRestarts | paste -sd' ' -
done
systemctl list-timers --all jarvis-hours.timer logrotate.timer --no-pager
systemctl show --value -p ExecStart pm2-ec2-user.service |
  awk '/resurrect/{n++} END{print "PM2 startup mentions resurrect",n+0}'
systemctl show --value -p ExecCondition jarvis-ecn.service |
  awk '/TZ=America\/New_York/{n++} END{print "agent time condition",n+0}'
for file in "$pm2_home"/pm2.pid "$pm2_home"/pids/*.pid; do
  [[ -f "$file" && -r "$file" ]] || continue
  pid=$(<"$file")
  [[ $pid =~ ^[0-9]+$ && -r /proc/$pid/status ]] || continue
  name=${file##*/}
  if [[ $name =~ ^(myapp|deploy-hook|pm2-listener|pm2-server-monit|pm2-logrotate)-[0-9]+\.pid$ ]]; then
    name=${BASH_REMATCH[1]}
  elif [[ $name != pm2.pid ]]; then
    name=other
  fi
  printf 'PM2 %s pid=%s ' "$name" "$pid"
  awk '/^VmRSS:/{printf "rss=%s KiB ",$2}' "/proc/$pid/status"
  exe=$(readlink "/proc/$pid/exe")
  case "$exe" in
    /usr/bin/node|/home/ec2-user/.nvm/versions/node/v22.20.0/bin/node|/home/ec2-user/.nvm/versions/node/v24.24.0/bin/node) echo "$exe" ;;
    *) echo 'other/unknown' ;;
  esac
done
[[ ! -f "$pm2_home/dump.pm2" ]] || stat -c 'PM2 dump mode=%a time=%y' "$pm2_home/dump.pm2"
for service in docker containerd; do
  systemctl list-dependencies --reverse "$service.service" --plain --no-pager |
    awk -v svc="$service" 'NR>1 && /\.service$/ {n++} END{print svc,"reverse service dependencies",n+0}'
done

echo '== Log rotation =='
for target in pm2 nginx; do
  if grep -siq "$target" /etc/logrotate.conf /etc/logrotate.d/* 2>/dev/null; then
    echo "logrotate mentions $target"
  else
    echo "WARN no visible logrotate references for $target"
  fi
done
systemd-analyze cat-config systemd/journald.conf 2>/dev/null |
  awk '/^(SystemMaxUse|RuntimeMaxUse|SystemKeepFree|RuntimeKeepFree|MaxRetentionSec)=[0-9A-Za-z ]+$/'

echo '== Listeners and Nginx =='
ss -H -ltn | awk '$4 ~ /:(3000|4000|4310)$/ {print $4}'
cat /etc/nginx/nginx.conf /etc/nginx/{conf.d,default.d}/*.conf 2>/dev/null | nginx_summary ||
  echo 'WARN incomplete Nginx access'

echo '== User cron =='
crontab -l 2>/dev/null | cron_summary || echo 'WARN no readable user crontab'
for file in /etc/crontab /etc/cron.d/*; do
  [[ -f "$file" && -r "$file" ]] || continue
  echo "$file"
  cron_summary < "$file"
done
