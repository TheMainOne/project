import { existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { createWebhook } from "./webhook.mjs";
import { durableQueue } from "./queue.mjs";
import { pipeline } from "./pipeline.mjs";
import { host } from "./host.mjs";
import { DeployError, ensure } from "./process.mjs";
import { reporter } from "./report.mjs";

const mode = process.argv[2];
const { report, failed } = reporter({ telegram: !["plan", "verify"].includes(mode) });
const app = pipeline(host, report);

async function apply(legacy = false, expected) {
  report("Начало деплоя Cloud Compliance и JARVIS");
  await app.deploy({ legacy, expected });
}

async function serve() {
  const path = join(host.home, ".config/cloud-deploy/secret");
  const info = lstatSync(path);
  ensure(info.isFile() && info.uid === process.getuid() && !(info.mode & 0o077) && info.size <= 1024,
    "проверьте права на secret");
  const secret = readFileSync(path, "utf8").trim();
  ensure(secret.length >= 32, "проверьте длину secret");
  // Recover first. Never run a new transaction on top of a failed rollback.
  if (app.interrupted()) {
    await app.recover({ automatic: true });
    // A crashed, unverified commit must not be re-applied automatically.
    const running = join(host.state, "running");
    if (existsSync(running)) unlinkSync(running);
  }
  const queue = durableQueue(host.state, () => apply(), error => {
    failed(error);
    if (app.interrupted()) queue.stop(); // Leave any newer pending push on disk until recovery.
  });
  const server = createWebhook({ secret, enqueue: queue.enqueue });
  server.maxConnections = 8;
  server.listen(4000, "127.0.0.1");
  await once(server, "listening");
  console.log("Webhook 127.0.0.1:4000");
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.once(sig, () => { server.close(); queue.stop(); });
  }
  setInterval(() => {
    try { queue.retryDeferred(host.agentWindow); }
    catch (error) { failed(error); }
  }, 60000).unref();
  await queue.resume();
}

async function main() {
  ensure(process.version === "v22.20.0", "требуется Node.js 22.20.0");
  switch (mode) {
    case "serve": return serve();
    case "plan": return app.deploy({ dry: true });
    case "bootstrap":
      ensure(/^[0-9a-f]{40}$/.test(process.argv[3]), "bootstrap требует согласованный SHA");
      return apply(true, process.argv[3]);
    case "apply": return apply();
    case "rollback": return app.rollback();
    case "recover": return app.recover();
    case "verify":
      ensure(!app.interrupted(), "необходим recover");
      await host.agentCheck();
      await host.health();
      return report("PM2, MongoDB, HTTPS, JARVIS и расписание проверены");
    default: throw new DeployError("run.sh plan|bootstrap|apply|verify|recover|rollback|serve");
  }
}
main().catch(error => {
  failed(error);
  process.exitCode = 1;
});
