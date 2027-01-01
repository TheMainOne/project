// Load the operator's private recovery config only on the EC2 host.
const home = "/home/ec2-user";
const saved = require(home + "/myapp-recovery.config.cjs").apps.filter(app => app.name === "myapp");
if (saved.length !== 1) throw new Error("Expected one myapp in the recovery config");
const { exec_interpreter, interpreter_args, interpreterArgs, ...old } = saved[0];
const args = old.node_args ?? interpreter_args ?? interpreterArgs ?? [];
if (!Array.isArray(args) && typeof args !== "string") throw new Error("Review node_args");
if (typeof args === "string" && /['"\\]/.test(args)) throw new Error("Use an array for quoted node_args");
const nodeArgs = Array.isArray(args) ? args : args.trim().split(/\s+/).filter(Boolean);
const keep = nodeArgs.filter((arg, i) => !/^--max[-_]old[-_]space[-_]size(?:=|$)/.test(arg)
  && !/^--max[-_]old[-_]space[-_]size$/.test(nodeArgs[i - 1]));
module.exports = {
  apps: [{
    ...old,
    name: "myapp",
    script: "app.js",
    cwd: home + "/project",
    exec_mode: "fork",
    instances: 1,
    watch: false,
    interpreter: home + "/.nvm/versions/node/v22.20.0/bin/node",
    node_args: [...keep, "--max-old-space-size=512"],
    env: { ...old.env, PORT: "3000" },
    autorestart: true,
    min_uptime: 60000,
    max_restarts: 4,
    restart_delay: 5000,
  }],
};
