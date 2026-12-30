import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJarvisAccess } from "../services/jarvisAccess.js";
import { generateJarvisPassword, promptJarvisPassword, setJarvisPassword } from "../script/jarvisPassword.js";

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), "jarvis-access-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, file: path.join(root, "private", "dashboard.json") };
}

async function request(handler, { password, cookie, ip } = {}) {
  const res = {
    code: 200, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    cookie(name, value, options) { this.cookiePair = name + "=" + value; this.options = options; },
    clearCookie(name, options) { this.cleared = name; this.options = options; },
    json(data) { this.data = data; },
  };
  await handler({ body: { password }, headers: { cookie, "x-forwarded-for": ip } }, res, error => {
    if (error) throw error;
    res.passed = true;
  });
  return res;
}

test("dashboard CLI refuses redirected output and unexpected arguments before creating a file", async t => {
  const { root } = await workspace(t);
  const cli = fileURLToPath(new URL("../script/jarvisPassword.js", import.meta.url));
  for (const args of [[], ["--rotate"], ["--custom"], ["--custom", "--rotate"], ["unexpected"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      env: { ...process.env, USERPROFILE: root, HOME: root },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, args[0] === "unexpected" ? /Usage/ : /interactive terminal/);
  }
  assert.deepEqual(await readdir(root), []);
});

test("custom password prompt hides input and restores terminal on mismatch or cancellation", async () => {
  const password = "Тестовая фраза! #25";
  async function enter(keys) {
    const input = new PassThrough();
    input.isTTY = true;
    input.setRawMode = value => { input.isRaw = value; };
    let printed = "";
    const output = { isTTY: true, write: text => { printed += text; } };
    const result = promptJarvisPassword(input, output);
    assert.equal(input.isRaw, true);
    input.write(keys);
    try { return await result; }
    finally {
      assert.equal(input.isRaw, false);
      assert.ok(!printed.includes(password));
      input.destroy();
    }
  }
  assert.equal(await enter(password + "\r" + password + "\r"), password);
  await assert.rejects(enter(password + "\rwrong\r"), /do not match/);
  await assert.rejects(enter(password + "\r\x03"), /Cancelled/);
  await assert.rejects(enter("1234567\r"), /8 characters/);
});

test("dashboard accepts eight characters and rejects seven regardless of UTF-8 byte length", async t => {
  const { file } = await workspace(t);
  const access = createJarvisAccess({ file });
  const password = "Тест123!";
  await assert.rejects(setJarvisPassword(password.slice(0, 7), { file }), /8 characters/);
  await setJarvisPassword(password, { file });
  assert.ok((await request(access.login, { password })).cookiePair);
});

test("custom rotation supports Unicode and rejects bcrypt truncation without replacing the password", async t => {
  const { file } = await workspace(t);
  const access = createJarvisAccess({ file });
  const old = await generateJarvisPassword({ file });
  const cookie = (await request(access.login, { password: old })).cookiePair;
  const password = "Я".repeat(36); // 72 UTF-8 bytes
  await setJarvisPassword(password, { file, rotate: true });
  assert.equal((await request(access.required, { cookie })).code, 401);
  const original = await readFile(file, "utf8");
  assert.ok(!original.includes(password));
  await assert.rejects(setJarvisPassword(password + "x", { file, rotate: true }), /72 UTF-8 bytes/);
  assert.equal(await readFile(file, "utf8"), original);
  assert.equal((await request(access.login, { password: password + "x" })).code, 401);
  assert.ok((await request(access.login, { password })).cookiePair);
});

test("dashboard config is private, atomic, digest-only and rotation revokes old sessions", async t => {
  const { file } = await workspace(t);
  const access = createJarvisAccess({ file });
  for (const handler of [access.login, access.required]) {
    const denied = await request(handler);
    assert.equal(denied.code, 503);
    assert.deepEqual(denied.data, { error: "not_configured" });
  }
  const password = await generateJarvisPassword({ file });
  const content = await readFile(file, "utf8");
  assert.match(password, /^[\w-]{32}$/);
  assert.ok(!content.includes(password));
  assert.deepEqual(Object.keys(JSON.parse(content)), ["passwordHash"]);
  if (process.getuid) {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    await chmod(file, 0o644);
    assert.equal((await request(access.login, { password })).code, 503);
    await chmod(file, 0o600);
  }
  await assert.rejects(generateJarvisPassword({ file }), { code: "EEXIST" });
  assert.equal(await readFile(file, "utf8"), content);
  const cookie = (await request(access.login, { password })).cookiePair;
  assert.equal((await request(access.required, { cookie })).passed, true);
  const replacement = await generateJarvisPassword({ file, rotate: true });
  assert.deepEqual(await readdir(path.dirname(file)), ["dashboard.json"]);
  assert.equal((await request(access.required, { cookie })).code, 401);
  assert.equal((await request(access.login, { password })).code, 401);
  const renewed = await request(access.login, { password: replacement });
  assert.ok(renewed.cookiePair);
  await writeFile(file, "{");
  assert.equal((await request(access.required, { cookie: renewed.cookiePair })).code, 503);
  await writeFile(file, '{"passwordHash":"invalid"}');
  assert.equal((await request(access.login, { password: replacement })).code, 503);
});

test("dashboard cookie is secure, scoped, opaque, expires and is revoked by logout", async t => {
  const { file } = await workspace(t);
  let time = Date.now();
  const access = createJarvisAccess({ file, now: () => time });
  const password = await generateJarvisPassword({ file });
  assert.equal((await request(access.required)).code, 401);
  assert.equal((await request(access.login, { password: { password } })).code, 401);
  const login = await request(access.login, { password });
  assert.deepEqual(login.data, { ok: true });
  assert.match(login.cookiePair, /^__Secure-jarvis-session=[\w-]{43}$/);
  assert.deepEqual(login.options, {
    path: "/api/jarvis/", secure: true, httpOnly: true, sameSite: "strict", maxAge: 43_200_000,
  });
  const cookie = "other=one; " + login.cookiePair + "; more=two";
  assert.equal((await request(access.required, { cookie })).passed, true);
  assert.equal((await request(createJarvisAccess({ file }).required, { cookie })).code, 401);
  const logout = await request(access.logout, { cookie });
  assert.deepEqual(logout.data, { ok: true });
  assert.equal(logout.cleared, "__Secure-jarvis-session");
  assert.equal(logout.options.path, login.options.path);
  assert.equal((await request(access.required, { cookie })).code, 401);
  const second = await request(access.login, { password });
  assert.notEqual(second.cookiePair, login.cookiePair);
  time += 43_200_000;
  assert.equal((await request(access.required, { cookie: second.cookiePair })).code, 401);
});

test("dashboard throttles before password verification independently of forwarded IP", async t => {
  const { file } = await workspace(t);
  let time = Date.now();
  const access = createJarvisAccess({ file, now: () => time });
  const password = await generateJarvisPassword({ file });
  for (let i = 1; i <= 8; i++) {
    const denied = await request(access.login, { password: "wrong", ip: "192.0.2." + i });
    assert.equal(denied.code, 401);
    assert.equal(denied.cookiePair, undefined);
  }
  const blocked = await request(access.login, { password, ip: "192.0.2.9" });
  assert.equal(blocked.code, 429);
  assert.equal(blocked.headers["Retry-After"], 60);
  time += 60_000;
  assert.ok((await request(access.login, { password })).cookiePair);
});
