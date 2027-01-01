module.exports = {
  apps: [{
    name: "deploy-hook",
    cwd: "/home/ec2-user/deploy-webhook",
    script: "ec2/run.sh",
    args: ["serve"],
    interpreter: "/usr/bin/bash",
    exec_mode: "fork",
    watch: false,
    instances: 1,
    autorestart: true,
    min_uptime: 60000,
    max_restarts: 3,
    restart_delay: 10000,
    kill_timeout: 2400000,
  }],
};
