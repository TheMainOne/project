import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { run, ensure, Resources } from "./process.mjs";
import { stableHealth } from "./health.mjs";
import { checkResources } from "./resources.mjs";
import { components } from "./repository.mjs";

export const home = "/home/ec2-user";
export const root = join(home, "project");
export const state = join(home, ".local/state/cloud-deploy");
const node = { main: home + "/.nvm/versions/node/v22.20.0/bin/node", agent: home + "/.nvm/versions/node/v24.24.0/bin/node" };
const agentUnit = "jarvis-ecn.service";
const timer = "jarvis-hours.timer";
const ny = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "short", hour: "2-digit", hourCycle: "h23",
});

// This copy lives outside the checkout so that an incoming commit cannot alter the gate.
export function workingHours(time = Date.now()) {
  const { weekday, hour } = Object.fromEntries(ny.formatToParts(time).map(part => [part.type, part.value]));
  return !["Sat", "Sun"].includes(weekday) && +hour >= 8 && +hour < 18;
}

// Allow the timer to finish its morning startup and leave room for the service's
// five-minute shutdown, health checks and recovery before 18:00.
export function agentWindow(time = Date.now()) {
  return workingHours(time - 2 * 60000) && workingHours(time) && workingHours(time + 10 * 60000);
}

export function pm2Status(list) {
  const apps = list.filter(item => item.name === "myapp");
  ensure(apps.length === 1, "ожидается один myapp");
  const { pid, pm2_env: pm } = apps[0];
  ensure(pid > 0 && pm.status === "online" && Number.isInteger(pm.restart_time), "myapp не online");
  ensure(pm.exec_interpreter === node.main && pm.pm_exec_path === root + "/app.js" && pm.pm_cwd === root
    && pm.node_args?.includes("--max-old-space-size=512") && pm.autorestart === true
    && pm.min_uptime === 60000 && pm.max_restarts === 4 && pm.restart_delay === 5000,
    "проверьте параметры PM2 myapp");
  return { pid, restarts: pm.restart_time };
}

const ctl = async (...args) => (await run("/usr/bin/systemctl", args,
  { capture: true, reason: "systemctl " + args[0] })).trim();

async function agentPid() {
  const fields = await ctl("show", "-p", "MainPID", "-p", "ActiveState", agentUnit);
  const pid = Number(fields.match(/^MainPID=(\d+)$/m)?.[1]);
  if (workingHours()) {
    ensure(/^ActiveState=active$/m.test(fields) && pid > 0, "агент не active в рабочие часы");
    return pid;
  }
  ensure(/^ActiveState=(inactive|deactivating)$/m.test(fields), "агент не остановлен вне рабочих часов");
  return 0;
}

async function status() {
  const main = pm2Status(JSON.parse(await run("pm2", ["jlist"], { capture: true, reason: "pm2 jlist" })));
  const agent = await agentPid();
  for (const [key, pid] of [["main", main.pid], ["agent", agent]]) {
    if (pid) ensure(realpathSync("/proc/" + pid + "/exe") === realpathSync(node[key]), "неверный Node " + key);
  }
  return { ...main, agent };
}

async function checkSchedule() {
  ensure(await ctl("is-enabled", timer) === "enabled" && await ctl("is-active", timer) === "active",
    "таймер JARVIS не включён");
  ensure(["disabled", "static"].includes(await ctl("show", "--value", "-p", "UnitFileState", agentUnit))
    && await ctl("show", "--value", "-p", "LoadState", "jarvis-hours.service") === "loaded",
    "проверьте автозагрузку и обработчик таймера JARVIS");
  const guard = await ctl("show", "--value", "-p", "ExecCondition", agentUnit);
  ensure(guard.includes("TZ=America/New_York") && guard.includes("[1-5]0[89]|[1-5]1[0-7]"),
    "нужен ExecCondition для защиты расписания");
  const start = await ctl("show", "--value", "-p", "ExecStart", agentUnit);
  ensure(start.includes(node.agent) && start.includes("src/server.js"), "проверьте Node 24 в systemd");
}

export async function restartAgent({ restoring, wasActive, hours = workingHours, getPid = agentPid, execute = run }) {
  if (!hours()) return;
  // On rollback a formerly active service may already have crashed.
  const revive = restoring && wasActive;
  if (!revive && !await getPid()) return;
  if (!hours()) return;
  await execute("/usr/bin/sudo", ["-n", "/usr/bin/systemctl", revive ? "restart" : "try-restart", agentUnit],
    { timeout: 390000, reason: "перезапуск ECN Agent" });
}

export const host = {
  root, home, state, agentWindow,
  resources: dirs => checkResources(root, dirs),
  async idle() {
    for (const key of Object.keys(components)) {
      const active = await ctl("show", "--value", "-p", "ActiveState", "cloud-deps@" + key + ".service");
      ensure(["inactive", "failed"].includes(active), "предыдущий npm ci ещё работает");
    }
  },
  async install(key) {
    try {
      await run("/usr/bin/sudo", ["-n", "/usr/bin/systemctl", "start", "cloud-deps@" + key + ".service"],
        { timeout: 960000, reason: "npm ci " + key + " не завершён" });
    } catch (error) {
      if (existsSync(join(state, "build/low-disk"))) throw new Resources("мало места при npm ci");
      if (await ctl("show", "--value", "-p", "Result", "cloud-deps@" + key + ".service") === "oom-kill")
        throw new Resources("npm ci превысил лимит памяти");
      throw error;
    }
  },
  async validate(key, dir) {
    const cwd = join(dir, components[key]);
    await run(node[key], ["--check", key === "main" ? "app.js" : "src/server.js"],
      { cwd, reason: "синтаксис или версия Node " + key });
    await run(node[key], ["--input-type=module", "-e",
      key === "main" ? "await import('mongoose')" : "await import('mongodb')"],
      { cwd, reason: "не удалось загрузить зависимости " + key });
  },
  async agentCheck() {
    const output = await run(node.agent, ["--use-system-ca", "scripts/check-ec2.js", "--mongo"], {
      cwd: join(root, components.agent), timeout: 60000, capture: true,
      env: { HOME: home, PATH: "/usr/bin:/bin", NODE_ENV: "production", JARVIS_WORK_HOURS_ONLY: "true" },
      reason: "ECN или метаданные MongoDB",
    });
    ensure(output.includes("Node 24.24.0 · 127.0.0.1:4310 · MongoDB jarvis_ecn\n"), "проверьте Node, порт и БД агента");
  },
  async restart(plan, restoring, before) {
    if (plan.main.restart) await run("pm2", ["restart", "myapp"], { reason: "pm2 restart myapp" });
    if (plan.agent.restart) await restartAgent({ restoring, wasActive: Boolean(before.agent) });
  },
  async health(options = {}) {
    await checkSchedule();
    return stableHealth({ status, ...options });
  },
};
