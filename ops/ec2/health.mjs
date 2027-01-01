import { setTimeout as sleep } from "node:timers/promises";
import { DeployError, ensure } from "./process.mjs";

const local = "http://127.0.0.1:3000";
const site = "https://cloudcompliance.duckdns.org";
class Unstable extends DeployError {}

async function smallBody(response) {
  let size = 0;
  const data = [];
  for await (const part of response.body) {
    size += part.length;
    ensure(size <= 65536, "слишком большой ответ");
    data.push(part);
  }
  return Buffer.concat(data).toString("utf8");
}

export async function probeHttp({ agent, legacy = false }, request = fetch) {
  async function get(url, code, check) {
    let ok = false;
    try {
      const res = await request(url, {
        redirect: "manual", signal: AbortSignal.timeout(5000), headers: { "cache-control": "no-cache" },
      });
      ok = res.status === code && await check(res);
      if (!res.bodyUsed) await res.body?.cancel();
    } catch { /* never forward response bodies or transport errors */ }
    ensure(ok, "health " + url);
  }
  const auth = async res => (await smallBody(res)).trim() === "OK";
  if (legacy) await get(local + "/api/auth/health", 200, auth);
  else await get(local + "/api/ready", 200, async res => JSON.parse(await smallBody(res)).ok === true);
  await get(site + "/api/auth/health", 200, auth);
  await get(site + "/api/jarvis/", 200, async res => (await smallBody(res)).includes("dashboard.js"));
  await get(site + "/api/jarvis/app/", 302, res =>
    res.headers.get("location") === "/api/jarvis/?next=%2Fapi%2Fjarvis%2Fapp%2F");
  await get(site + "/api/jarvis/app/api/state", 401, res => res.headers.get("x-jarvis-state") === "login");
  // The agent's / and /api/state can trigger real work. Only request a static file.
  if (agent) await get("http://127.0.0.1:4310/jarvis.css", 200, res =>
    res.headers.get("content-type")?.startsWith("text/css"));
}

export async function stableHealth({
  status, probe = probeHttp, legacy = false, before, restarted = false, agentRestarted = false,
  wait = sleep, now = Date.now, window = 20000, deadline = 90000,
}) {
  const end = now() + deadline;
  let first = restarted ? undefined : before;
  let firstAgent = agentRestarted ? undefined : before?.agent;
  let healthySince, last;
  do {
    try {
      const current = await status();
      if (before && restarted) {
        ensure(current.pid !== before.pid, "не сменился PID myapp");
        if (current.restarts > before.restarts + 1) throw new Unstable("повторный рестарт myapp");
      }
      first ??= current;
      if (first.pid !== current.pid || first.restarts !== current.restarts)
        throw new Unstable("нестабильный процесс myapp");
      if (agentRestarted && !current.agent) throw new Unstable("не подтверждён запуск ECN Agent");
      if (agentRestarted && current.agent && before?.agent)
        ensure(before.agent !== current.agent, "не сменился PID агента");
      firstAgent ||= current.agent;
      if (current.agent && current.agent !== firstAgent) throw new Unstable("нестабильный ECN Agent");
      await probe({ agent: Boolean(current.agent), legacy });
      healthySince ??= now();
      if (now() - healthySince >= window) return current;
    } catch (error) {
      last = error;
      healthySince = undefined;
      if (error instanceof Unstable) throw error;
    }
    await wait(4000);
  } while (now() < end);
  throw last ?? new DeployError("истекло время проверки");
}
