// Load the operator's private recovery config only on the EC2 host.
const home = "/home/ec2-user";
const saved = require(home + "/myapp-recovery.config.cjs").apps.filter(app => app.name === "myapp");
if (saved.length !== 1) throw new Error("Expected one myapp in the recovery config");
const { exec_interpreter, interpreter_args, interpreterArgs, ...old } = saved[0];
function tokens(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || /['"\\]/.test(value)) throw new Error("Review recovery arguments");
  return value.trim().split(/\s+/).filter(Boolean);
}
// When PM2 ran the Node binary directly, args included the runtime flag and entry point.
if (/(^|\/)node$/.test(old.script)) {
  const launch = tokens(old.args);
  const entry = /^--max[-_]old[-_]space[-_]size=\d+$/.test(launch[0]) ? 1 : 0;
  if (!["app.js", "./app.js", home + "/project/app.js"].includes(launch[entry]))
    throw new Error("Review recovery Node command");
  old.args = launch.slice(entry + 1);
}
const nodeArgs = tokens(old.node_args ?? interpreter_args ?? interpreterArgs ?? []);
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
