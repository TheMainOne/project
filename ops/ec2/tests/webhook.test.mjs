import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHmac, randomBytes } from "node:crypto";
import { request } from "node:http";
import { createWebhook } from "../webhook.mjs";

const secret = randomBytes(32).toString("hex");
const push = {
  ref: "refs/heads/main", repository: { full_name: "TheMainOne/project" },
  after: "cafebabe".repeat(5), deleted: false, message: "Обновление",
};
const sign = bytes => "sha256=" + createHmac("sha256", secret).update(bytes).digest("hex");

async function fixture(t, enqueue) {
  const calls = [];
  const server = createWebhook({ secret, enqueue: enqueue ?? ((...args) => calls.push(args)) });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  async function send({ body = JSON.stringify(push), event = "push", signature = sign(body),
    method = "POST", type = "application/json; charset=utf-8", path = "/deploy" } = {}) {
    const headers = { "Content-Type": type, "X-GitHub-Event": event };
    if (signature) headers["X-Hub-Signature-256"] = signature;
    const response = await fetch(url + path, { body, method, headers });
    assert.equal(await response.text(), "");
    return response.status;
  }
  return { server, url, calls, send };
}

test("a webhook needs a secret and synchronous queue callback", () => {
  assert.throws(() => createWebhook({ secret: " ", enqueue() {} }), /configuration/);
  assert.throws(() => createWebhook({ secret }), /configuration/);
});

test("only an authenticated production push signals the queue, without forwarding any body fields", async t => {
  const { send, calls } = await fixture(t);
  assert.equal(await send({ event: "ping", body: "{}" }), 200);
  assert.equal(await send({ event: "pull_request" }), 204);
  for (const fields of [
    { ref: "refs/heads/dev" }, { ref: "refs/tags/main" }, { deleted: true },
    { repository: { full_name: "elsewhere/project" } }, { repository: null },
    { after: "0".repeat(40) }, { after: "abc" }, { after: "a".repeat(40) + " && echo" },
  ]) {
    assert.equal(await send({ body: JSON.stringify({ ...push, ...fields }) }), 204);
  }
  assert.deepEqual(calls, []);
  assert.equal(await send({ body: JSON.stringify(push, null, 2) + "\n" }), 202);
  assert.deepEqual(calls, [[]]);
});

test("authenticate exact raw bytes before decoding or parsing the body, including ping", async t => {
  const { send, calls } = await fixture(t);
  const body = JSON.stringify(push);
  for (const signature of ["", "sha1=bad", "sha256=00", "sha256=" + "g".repeat(64), sign(body + "\n")]) {
    assert.equal(await send({ signature }), 401);
  }
  assert.equal(await send({ event: "ping", signature: "" }), 401);
  assert.equal(await send({ body: "{", signature: sign(body) }), 401);
  assert.equal(await send({ body: "{" }), 400);
  assert.equal(await send({ body: Buffer.from([34, 255, 34]) }), 400);
  assert.deepEqual(calls, []);
});

test("bound request duration and reject wrong routes, methods, content types and oversized bodies", async t => {
  const { send, calls, server, url } = await fixture(t);
  assert.ok(server.requestTimeout > 0 && server.requestTimeout <= 10000);
  assert.ok(server.headersTimeout > 0 && server.headersTimeout <= 5000);
  assert.equal(await send({ path: "/deploy?branch=main" }), 404);
  assert.equal(await send({ method: "PUT" }), 405);
  assert.equal(await send({ type: "text/plain" }), 415);
  const body = Buffer.alloc(1024 * 1024 + 1, 32);
  assert.equal(await send({ body }), 413);
  const req = request(url + "/deploy", {
    method: "POST", headers: {
      "Content-Type": "application/json", "X-GitHub-Event": "push",
      "X-Hub-Signature-256": sign(body), "Transfer-Encoding": "chunked",
    },
  });
  const response = once(req, "response");
  req.write(body.subarray(0, 65536));
  req.end(body.subarray(65536));
  const [res] = await response;
  res.resume();
  assert.equal(res.statusCode, 413);
  assert.deepEqual(calls, []);
});

test("queue failure returns a single retryable response with no diagnostics", async t => {
  let attempts = 0;
  const { send } = await fixture(t, () => {
    if (++attempts === 1) throw new Error("private queue details");
  });
  assert.equal(await send(), 503);
  assert.equal(await send(), 202);
  assert.equal(attempts, 2);
});
