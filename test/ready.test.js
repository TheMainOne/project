import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { createReadinessHandler } from "../api/ready.js";
import { ECF_SHEET_ID } from "../agents/ecn-agent/src/sheet-ids.js";

async function fixture(t) {
  const calls = [];
  const head = { dataset: "private", format: 1, revisions: { main: 0 } };
  const control = { async findOne(query, options) {
    calls.push({ query, options });
    return head;
  } };
  const client = { db(database) {
    calls.push(database);
    return { collection(name) { calls.push(name); return control; } };
  } };
  const connection = {
    readyState: 1,
    db: { async command(command, options) { calls.push({ command, options }); return { ok: 1 }; } },
    getClient: () => client,
  };
  const app = express();
  app.set("trust proxy", true);
  app.get("/api/ready", createReadinessHandler(connection));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const get = headers => fetch("http://127.0.0.1:" + server.address().port + "/api/ready", { headers });
  return { get, connection, head, control, calls };
}

test("readiness pings Mongo and reads only JARVIS metadata, with no worker or heartbeat", async t => {
  const { get, calls } = await fixture(t);
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(calls, [
    { command: { ping: 1 }, options: { timeoutMS: 1500 } },
    "jarvis_ecn", "ecn_control",
    { query: { _id: ECF_SHEET_ID },
      options: { timeoutMS: 1500, projection: { dataset: 1, format: 1, "revisions.main": 1 } } },
  ]);
});

test("disconnection, failed ping, invalid dataset and denied reads return only a boolean", async t => {
  const { get, connection, head, control, calls } = await fixture(t);
  async function unavailable() {
    const response = await get();
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false });
  }
  connection.readyState = 0;
  await unavailable();
  assert.deepEqual(calls, []);
  connection.readyState = 1;
  const ping = connection.db.command;
  connection.db.command = async () => ({ ok: 0 });
  await unavailable();
  assert.deepEqual(calls, []);
  connection.db.command = ping;
  head.format = 2;
  await unavailable();
  head.format = 1;
  assert.equal((await get()).status, 200);
  control.findOne = async () => { throw new Error("private database details"); };
  await unavailable();
});

test("proxied requests cannot trigger a readiness check even with a loopback forwarded IP", async t => {
  const { get, calls } = await fixture(t);
  for (const name of ["Forwarded", "X-Forwarded-For", "X-Real-IP", "X-Forwarded-Proto"]) {
    const response = await get({ [name]: "127.0.0.1" });
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
  }
  assert.deepEqual(calls, []);
});
