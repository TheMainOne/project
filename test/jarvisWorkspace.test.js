import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { createJarvisRouter } from "../api/jarvis.js";
import { createJarvisAccess } from "../services/jarvisAccess.js";
import { generateJarvisPassword } from "../script/jarvisPassword.js";

async function listen(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => stop(server));
  return server;
}

async function stop(server) {
  if (!server.listening) return;
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}

test("JARVIS workspace gateway with a private loopback agent", async t => {
  const root = await mkdtemp(join(tmpdir(), "jarvis-workspace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "dashboard.json");
  const password = await generateJarvisPassword({ file });
  const origin = "https://panel.example";
  const requests = [];
  const attachment = "https://files.example/test.pdf?sig=abc%2F123";
  const agent = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    res.setHeader("Set-Cookie", "worker=private");
    res.setHeader("Access-Control-Allow-Origin", "*");
    switch (req.url.split("?")[0]) {
      case "/":
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end(`<!doctype html><html><head>
          <link rel="stylesheet" href="/work.css"><script type="module" src="/work.js"></script>
          </head><body><a href="/approvals?row=42">Согласование</a>
          <a href="https://example.org/help">Help</a></body></html>`);
      case "/work.css":
        res.setHeader("Content-Type", "text/css");
        return res.end("body { color: navy }");
      case "/work.js":
        res.setHeader("Content-Type", "text/javascript");
        return res.end("export const version = 7;");
      case "/jarvis/guidance":
        return res.writeHead(303, { Location: "/jarvis/implementation" }).end();
      case "/jarvis/action-matrix":
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8", "Content-Language": "ru",
          "Content-Security-Policy": "default-src 'none'; style-src 'self'; frame-ancestors 'none'; form-action 'self'",
        });
        return res.end('<html><head><link rel="stylesheet" href="/action-matrix.css"></head>' +
          '<body><form action="/jarvis/action-matrix"></form></body></html>');
      case "/api/rows/42/attachments/7/open":
        return res.writeHead(302, { Location: attachment }).end();
      case "/api/rows/42/attachments/8/open":
        return res.writeHead(302, { Location: "http://files.example/unsafe.pdf" }).end();
      case "/api/pause":
        // Simulate a write that reached the agent but lost its response.
        return req.socket.destroy();
      case "/api/sync":
        res.statusCode = 202;
        break;
      case "/api/language":
        res.statusCode = 409;
        break;
      case "/api/rows/42/comments":
        res.statusCode = 201;
        break;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: res.statusCode < 400 }));
  });
  const agentPort = agent.address().port;
  const app = express();
  app.use("/api/jarvis", createJarvisRouter({ origin, access: createJarvisAccess({ file }), agentPort }));
  const gateway = await listen(t, app);
  const base = "http://127.0.0.1:" + gateway.address().port + "/api/jarvis/";
  const send = (path, options) => fetch(base + path, { redirect: "manual", ...options });
  const json = { Origin: origin, "Content-Type": "application/json" };
  const ui = { Origin: origin, "X-ECN-UI": "1" };
  assert.equal((await send("session")).status, 401);
  assert.equal((await send("app/api/state")).status, 401);
  assert.equal((await send("app/api/sync", { method: "POST", headers: ui })).status, 401);
  const deepLink = await send("app/approvals?row=42&tab=plan");
  assert.equal(deepLink.status, 302);
  const loginUrl = new URL(deepLink.headers.get("location"), base);
  assert.equal(loginUrl.pathname, "/api/jarvis/");
  assert.equal(loginUrl.searchParams.get("next"), "/api/jarvis/app/approvals?row=42&tab=plan");
  assert.equal(requests.length, 0);
  const login = await send("login", { method: "POST", headers: json, body: JSON.stringify({ password }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await send("session", { headers: { cookie } })).status, 200);
  const get = path => send("app/" + path, { headers: { cookie } });
  const post = (path, headers, body) => send("app/" + path, { method: "POST", headers: { cookie, ...headers }, body });

  await t.test("rejects cross-origin writes and missing UI headers before contacting the agent", async () => {
    for (const headers of [
      { "X-ECN-UI": "1" }, { Origin: origin }, { ...ui, "X-ECN-UI": "0" },
      { ...ui, Origin: "https://other.example" }, { ...ui, "Sec-Fetch-Site": "cross-site" },
    ]) assert.equal((await post("api/sync", headers)).status, 403);
    assert.equal(requests.length, 0);
  });

  await t.test("rejects unrelated files, unsupported requests and oversized JSON locally", async () => {
    assert.equal((await get(".env")).status, 404);
    assert.equal((await post("work.js", ui)).status, 404);
    assert.equal((await post("api/language", ui, "text")).status, 415);
    assert.equal((await post("api/jarvis/chat", { ...json, ...ui }, JSON.stringify("x".repeat(65535)))).status, 413);
    assert.equal(requests.length, 0);
  });

  await t.test("passes queries unchanged and confines response headers to the private dashboard", async () => {
    const response = await get("api/state?view=all&q=one%20two%2Fthree&kind=A&kind=B");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(requests.at(-1).url, "/api/state?view=all&q=one%20two%2Fthree&kind=A&kind=B");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal((await get("api/jarvis/tasks")).status, 200);
    assert.equal(requests.at(-1).url, "/api/jarvis/tasks");
  });

  await t.test("preserves JSON bytes and status, replacing browser authority with loopback", async () => {
    const body = '{ "language": "ru" }';
    const response = await post("api/language", {
      ...json, ...ui, Authorization: "Bearer example", "X-Forwarded-Host": "panel.example",
      "X-HTTP-Method-Override": "DELETE", "Sec-Fetch-Site": "same-origin",
    }, body);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false });
    const request = requests.at(-1);
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/api/language");
    assert.equal(request.body.toString(), body);
    assert.equal(request.headers.host, "127.0.0.1:" + agentPort);
    assert.equal(request.headers.origin, "http://127.0.0.1:" + agentPort);
    assert.equal(request.headers["x-ecn-ui"], "1");
    assert.equal(request.headers["content-type"], "application/json");
    for (const name of ["cookie", "authorization", "x-forwarded-host", "x-http-method-override"])
      assert.equal(request.headers[name], undefined);
  });

  await t.test("forwards a binary comment attachment and a bodyless sync", async () => {
    const type = "multipart/form-data; boundary=ecntest";
    const body = Buffer.concat([
      Buffer.from('--ecntest\r\nContent-Disposition: form-data; name="text"\r\n\r\nОтчёт\r\n' +
        '--ecntest\r\nContent-Disposition: form-data; name="file"; filename="test.bin"\r\n' +
        'Content-Type: application/octet-stream\r\n\r\n'),
      Buffer.from([0x00, 0x80, 0xff]), Buffer.from("\r\n--ecntest--\r\n"),
    ]);
    const upload = await post("api/rows/42/comments", { ...ui, "Content-Type": type }, body);
    assert.equal(upload.status, 201);
    assert.equal(requests.at(-1).headers["content-type"], type);
    assert.deepEqual(requests.at(-1).body, body);
    assert.equal((await post("api/sync", ui)).status, 202);
    assert.equal(requests.at(-1).url, "/api/sync");
    assert.equal(requests.at(-1).body.length, 0);
  });

  await t.test("scopes local HTML assets and links, leaving external links intact", async () => {
    const response = await get("?view=workspace&row=42");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    const html = await response.text();
    assert.ok(html.includes('src="/api/jarvis/workspace.js"'));
    for (const link of ["work.css", "work.js", "approvals?row=42"])
      assert.ok(html.includes('"/api/jarvis/app/' + link + '"'), link);
    assert.ok(html.includes('href="https://example.org/help"'));
    const style = await get("work.css");
    assert.match(style.headers.get("content-type"), /^text\/css/);
    assert.match(await style.text(), /color: navy/);
    const script = await get("work.js");
    assert.match(script.headers.get("content-type"), /javascript/);
    assert.match(await script.text(), /export const version = 7/);
  });

  await t.test("keeps reports script-free and scopes their filter forms", async () => {
    const report = await get("jarvis/action-matrix?lang=ru");
    assert.equal(report.status, 200);
    assert.equal(report.headers.get("content-language"), "ru");
    assert.match(report.headers.get("content-security-policy"), /form-action 'self'/);
    const html = await report.text();
    assert.doesNotMatch(html, /<script/i);
    assert.ok(html.includes('action="/api/jarvis/app/jarvis/action-matrix"'));
    assert.ok(html.includes('href="/api/jarvis/app/action-matrix.css"'));
  });

  await t.test("scopes internal redirects and allows only HTTPS attachment destinations", async () => {
    const internal = await get("jarvis/guidance");
    assert.equal(internal.status, 303);
    assert.equal(internal.headers.get("location"), "/api/jarvis/app/jarvis/implementation");
    const safe = await get("api/rows/42/attachments/7/open");
    assert.equal(safe.status, 302);
    assert.equal(safe.headers.get("location"), attachment);
    const unsafe = await get("api/rows/42/attachments/8/open");
    assert.ok(unsafe.status >= 400);
    assert.equal(unsafe.headers.get("location"), null);
  });

  await t.test("a lost POST response never causes a duplicate write", async () => {
    const response = await post("api/pause", ui);
    assert.ok(response.status >= 500);
    assert.equal(requests.filter(request => request.url === "/api/pause").length, 1);
  });

  await t.test("offline mode redirects the document only, leaving APIs unavailable", async () => {
    await stop(agent);
    const page = await get("");
    assert.equal(page.status, 302);
    assert.equal(page.headers.get("location"), "/api/jarvis/?monitor=1&offline=1");
    const fallback = page.headers.get("location");
    assert.equal((await get("?view=workspace&row=9007199254740993&tab=comments&token=private"))
      .headers.get("location"), fallback + "&row=9007199254740993&tab=comments");
    assert.equal((await get("approvals?row=42&tab=plan")).headers.get("location"), fallback + "&row=42");
    assert.equal((await get("?row=42%26next%3Devil&tab=comments")).headers.get("location"), fallback);
    assert.equal((await get("api/state")).status, 503);
    assert.equal((await post("api/sync", ui)).status, 503);
    assert.equal((await send("logout", { method: "POST", headers: { ...json, cookie }, body: "{}" })).status, 200);
    assert.equal((await send("session", { headers: { cookie } })).status, 401);
    assert.equal((await get("api/state")).status, 401);
  });
});
