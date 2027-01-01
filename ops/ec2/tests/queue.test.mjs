import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { durableQueue } from "../queue.mjs";
import { createWebhook } from "../webhook.mjs";
import { reporter } from "../report.mjs";
import { Deferred, Resources, DeployError, run } from "../process.mjs";
import { requireCapacity } from "../resources.mjs";

function temp(t) {
  const state = mkdtempSync(join(tmpdir(), "cloud-hook-"));
  t.after(() => rmSync(state, { recursive: true }));
  return state;
}

test("parallel signed pushes coalesce, a push during failure causes a new fetch of latest main", async t => {
  const state = temp(t);
  const received = [];
  const errors = [];
  let current = 1, concurrent = 0, peak = 0;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const queue = durableQueue(state, async () => {
    peak = Math.max(peak, ++concurrent);
    try {
      received.push(current);
      if (received.length === 1) {
        started.resolve();
        await gate.promise;
        throw new Error("fake npm failure");
      }
    } finally { concurrent--; }
  }, error => errors.push(error));
  const secret = "test";
  const server = createWebhook({ secret, enqueue: queue.enqueue });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { gate.resolve(); server.close(); });
  async function push(number) {
    const body = JSON.stringify({
      repository: { full_name: "TheMainOne/project" }, ref: "refs/heads/main",
      after: number.toString(16).padStart(40, "0"),
    });
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/deploy", {
      method: "POST", body,
      headers: { "content-type": "application/json", "x-github-event": "push",
        "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(body).digest("hex") },
    });
    assert.equal(response.status, 202);
  }
  await push(1);
  await started.promise;
  current = 10;
  await Promise.all([3, 4, 5, 10, 8, 2].map(push));
  assert.deepEqual(received, [1]);
  assert.deepEqual(readdirSync(state).sort(), ["pending", "running"]);
  gate.resolve();
  await queue.resume();
  assert.equal(peak, 1);
  assert.deepEqual(received, [1, 10]);
  assert.equal(errors.length, 1);
  assert.deepEqual(readdirSync(state), []);
});

test("pending work survives listener restart, including interruption before fetch", async t => {
  const state = temp(t);
  writeFileSync(join(state, "running"), "true");
  let hits = 0;
  const perform = async () => { hits++; };
  const first = durableQueue(state, perform, assert.fail);
  await first.resume();
  first.enqueue();
  await first.stop();
  assert.equal(hits, 1);
  assert.throws(first.enqueue);
  await durableQueue(state, perform, assert.fail).resume();
  assert.equal(hits, 2);
});

test("deferred main is fetched again in the next agent window, even across a reboot", async t => {
  const state = temp(t);
  let open = false, attempts = 0;
  const perform = async () => {
    attempts++;
    if (!open) throw new Deferred("closed");
  };
  const first = durableQueue(state, perform, () => {});
  first.enqueue();
  await first.resume();
  await first.stop();
  assert.deepEqual(readdirSync(state), ["deferred"]);
  const next = durableQueue(state, perform, assert.fail);
  next.retryDeferred(() => open);
  await next.resume();
  assert.equal(attempts, 1);
  open = true;
  next.retryDeferred(() => open);
  await next.resume();
  assert.equal(attempts, 2);
  assert.deepEqual(readdirSync(state), []);
});

test("Telegram failure does not break the pipeline, expose raw errors or skip later messages", async () => {
  const sent = [], logs = [];
  const { report, failed, flushed } = reporter({
    telegram: true, log: (_, message) => logs.push(message),
    execute: async (_, args, options) => {
      sent.push(args[1]);
      assert.equal(options.timeout, 6000);
      if (sent.length === 1) throw new Error("SECRET");
    },
  });
  report("start");
  failed(new Error("SECRET"));
  failed(new Resources("мало памяти"));
  report("finish");
  await flushed();
  assert.equal(sent.at(-1), "finish");
  assert.equal(sent.length, 4);
  assert.match(sent[2], /отменён/);
  assert.doesNotMatch([...sent, ...logs].join(" "), /SECRET/);
});

test("subprocess capture is opt-in, bounded and excludes error details", async () => {
  assert.equal(await run(process.execPath, ["-e", "console.log('PRIVATE')"]), "");
  for (const args of [["-e", "console.error('PRIVATE'); process.exit(1)"], ["-e", "console.log('PRIVATE')"]]) {
    await assert.rejects(run(process.execPath, args, { capture: true, limit: 3 }),
      error => error instanceof DeployError && !error.message.includes("PRIVATE"));
  }
});

test("resource gates distinguish code from fresh installs and fail closed on unknown metrics", () => {
  const micro = { ram: 194, swap: 2000, disk: 1400 };
  requireCapacity(micro);
  assert.throws(() => requireCapacity(micro, [560]), Resources);
  for (const insufficient of [{ ram: NaN }, { ram: 100 }, { swap: 500 }, { disk: 350 }]) {
    assert.throws(() => requireCapacity({ ...micro, ...insufficient }), Resources);
  }
  requireCapacity({ ...micro, ram: 384 }, [560]);
  assert.throws(() => requireCapacity({ ...micro, ram: 384 }, [560, 64]), Resources);
  assert.throws(() => requireCapacity({ ...micro, ram: 384, swap: 900 }, [64]), Resources);
});
