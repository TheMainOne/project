import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pipeline } from "../pipeline.mjs";
import { Deferred, Resources } from "../process.mjs";
import { components } from "../repository.mjs";

const keys = Object.keys(components);
const read = path => readFileSync(path, "utf8");
const lock = version => JSON.stringify({ lockfileVersion: 3, version, packages: {} });
const both = { "package-lock.json": lock(2), "agents/ecn-agent/package-lock.json": lock(2) };
const marker = (dir, key) => join(dir, components[key], "node_modules/version");
const version = (dir, key) => String(JSON.parse(read(join(dir, components[key], "package-lock.json"))).version);

function write(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

// Real Git fetch, staging, checkout and filesystem renames. npm, production services,
// notifications and HTTP are all replaced. Only file:// or local Git paths may be used.
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "ec2 deploy "));
  const source = join(home, "origin"), root = join(home, "live"), state = join(home, "state");
  const tree = join(state, "build/tree");
  t.after(() => rmSync(home, { force: true, recursive: true, maxRetries: 3 }));
  mkdirSync(source);
  mkdirSync(state);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: join(home, "empty.gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file",
  });
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "core.hooksPath=/dev/null", ...args], { cwd, env, encoding: "utf8", windowsHide: true }).trim();
  function push(files) {
    for (const [file, value] of Object.entries(files)) write(join(source, file), value);
    git(source, "add", "-f", "--", ...Object.keys(files));
    git(source, "commit", "-qm", "fixture");
    return git(source, "rev-parse", "HEAD");
  }
  git(source, "init", "-q", "-b", "main");
  const initial = push({
    ".gitignore": "node_modules/\n.env\n.npmrc\nuploads/\nignored.conf\n",
    "app.js": "export default 1;", "agents/ecn-agent/src/server.js": "export default 1;",
    "package.json": "{}", "package-lock.json": lock(1),
    "agents/ecn-agent/package.json": "{}", "agents/ecn-agent/package-lock.json": lock(1),
  });
  git(home, "clone", "-q", "--no-hardlinks", source, root);
  for (const key of keys) write(marker(root, key), "1");
  const personal = [".env", "agents/ecn-agent/.env", "uploads/example", "ignored.conf", "untracked.conf"];
  for (const file of personal) write(join(root, file), "PRIVATE");

  const installs = [], restarts = [], reports = [];
  const host = {
    home, root, state,
    agentWindow: () => true,
    async idle() {},
    async agentCheck() {},
    async resources(dirs) {
      if (dirs.length && this.lowMemory) throw new Resources("low memory");
    },
    async install(key) {
      installs.push(key);
      for (const file of personal) assert.equal(existsSync(join(tree, file)), false);
      write(marker(tree, key), "partial");
      if (this.brokenInstall === key) throw new Error("npm interrupted");
      write(marker(tree, key), version(tree, key));
    },
    async validate(key, dir) {
      assert.equal(read(marker(dir, key)), version(dir, key));
    },
    async restart(plan, restoring) {
      for (const key of keys) {
        if (plan[key].restart) restarts.push((restoring ? "restore " : "start ") + key);
      }
    },
    async health(options) {
      for (const key of keys) await this.validate(key, root);
      if (options.before && this.unhealthy) throw new Error("health failed PRIVATE");
      return { pid: 10, restarts: 0, agent: 20 };
    },
  };
  function createPipeline() {
    // repository() captures the environment synchronously when the pipeline is created.
    const previous = process.env;
    try {
      process.env = env;
      return pipeline(host, message => reports.push(message));
    } finally {
      process.env = previous;
    }
  }
  const api = createPipeline();
  function assertLive(sha, main = "1", agent = "1") {
    assert.equal(git(root, "rev-parse", "HEAD"), sha);
    assert.deepEqual(keys.map(key => read(marker(root, key))), [main, agent]);
    for (const file of personal) assert.equal(read(join(root, file)), "PRIVATE", file);
    assert.equal(api.interrupted(), false);
    assert.equal(existsSync(join(state, "build")), false);
    assert.doesNotMatch(reports.join("\n"), /PRIVATE/);
  }
  return { api, createPipeline, host, assertLive, initial, push, installs, restarts, root, state };
}

test("one fetch deploys the cumulative diff to the latest main and later docs do not restart anything", async t => {
  const f = fixture(t);
  f.push({ "app.js": "export default 2;" });
  const latest = f.push({ "README.md": "notes" });
  const dry = await f.api.deploy({ dry: true });
  assert.equal(dry.main.restart, true);
  f.assertLive(f.initial);
  await f.api.deploy();
  f.assertLive(latest);
  assert.equal(read(join(f.root, "app.js")), "export default 2;");
  const docs = f.push({ "test/example.test.js": "// test", "README.md": "more notes" });
  await f.api.deploy();
  f.assertLive(docs);
  assert.deepEqual(f.installs, []);
  assert.deepEqual(f.restarts, ["start main"]);
});

test("each lockfile replaces only its own dependency tree", async t => {
  const f = fixture(t);
  const agent = f.push({ "agents/ecn-agent/package-lock.json": lock(2) });
  await f.api.deploy();
  f.assertLive(agent, "1", "2");
  const main = f.push({ "package-lock.json": lock(3) });
  await f.api.deploy();
  f.assertLive(main, "3", "2");
  assert.deepEqual(f.installs, ["agent", "main"]);
  assert.deepEqual(f.restarts, ["start agent", "start main"]);
});

test("overnight web releases proceed, but a mixed change waits until it can be fully verified", async t => {
  const f = fixture(t);
  f.host.agentWindow = () => false;
  const first = f.push({ "app.js": "export default 2;" });
  await f.api.deploy();
  f.assertLive(first);
  f.push(both);
  await assert.rejects(f.api.deploy(), Deferred);
  f.assertLive(first);
  assert.deepEqual(f.installs, []);
  f.host.agentWindow = () => true;
  const latest = f.push({ "README.md": "latest" });
  await f.api.deploy();
  f.assertLive(latest, "2", "2");
});

test("insufficient resources and a partial second npm install leave live code and both trees intact", async t => {
  const f = fixture(t);
  f.push(both);
  f.host.lowMemory = true;
  await assert.rejects(f.api.deploy(), Resources);
  f.assertLive(f.initial);
  assert.deepEqual(f.installs, []);
  f.host.lowMemory = false;
  f.host.brokenInstall = "agent";
  await assert.rejects(f.api.deploy(), /npm interrupted/);
  f.assertLive(f.initial);
  assert.deepEqual(f.installs, ["main", "agent"]);
  assert.deepEqual(f.restarts, []);
});

test("manual rollback restores both components and does not reuse an expired backup", async t => {
  const f = fixture(t);
  const target = f.push(both);
  await f.api.deploy();
  f.assertLive(target, "2", "2");
  await f.createPipeline().rollback();
  f.assertLive(f.initial);
  assert.deepEqual(f.restarts, ["start main", "start agent", "restore main", "restore agent"]);
  await assert.rejects(f.api.rollback());
});

test("failed post-restart health rolls Git and both dependency trees back automatically", async t => {
  const f = fixture(t);
  f.push(both);
  f.host.unhealthy = true;
  await assert.rejects(f.api.deploy(), /health failed/);
  f.assertLive(f.initial);
  assert.deepEqual(f.restarts, ["start main", "start agent", "restore main", "restore agent"]);
});

test("failed rollback health blocks automatic retries until an operator recovers", async t => {
  const f = fixture(t);
  f.push(both);
  const check = f.host.health;
  f.host.health = async function (options) {
    if (!options.deadline) throw new Error("offline");
    return check.call(this, options);
  };
  await assert.rejects(f.api.deploy(), /offline/);
  assert.equal(f.api.interrupted(), true);
  await assert.rejects(f.createPipeline().recover({ automatic: true }), /recover/);
  assert.deepEqual(f.restarts, ["start main", "start agent", "restore main", "restore agent"]);
  f.host.health = check;
  await f.api.recover();
  f.assertLive(f.initial);
});

test("bootstrap rejects a different SHA and only accepts legacy health for the existing commit", async t => {
  const f = fixture(t);
  const target = f.push({ "app.js": "export default 3;" });
  await assert.rejects(f.api.deploy({ expected: f.initial, legacy: true }), /origin/);
  f.assertLive(f.initial);
  const checks = [];
  const check = f.host.health;
  f.host.health = async function (options) {
    checks.push(Boolean(options.legacy));
    return check.call(this, options);
  };
  await f.api.deploy({ expected: target, legacy: true });
  f.assertLive(target);
  assert.deepEqual(checks, [true, false]);
});

test("a fresh process recovers an interrupted rollback between dependency renames", async t => {
  const f = fixture(t);
  f.push(both);
  await f.api.deploy();
  const previous = join(f.state, "previous.json");
  const tx = JSON.parse(read(previous));
  const backup = join(f.state, "backup-" + tx.id);
  renameSync(previous, join(f.state, "transaction.json"));
  renameSync(dirname(marker(f.root, "main")), join(backup, "main.rejected"));
  const fresh = f.createPipeline();
  assert.equal(fresh.interrupted(), true);
  await assert.rejects(fresh.deploy());
  await fresh.recover();
  await fresh.recover();
  f.assertLive(f.initial);
  assert.deepEqual(f.restarts, ["start main", "start agent", "restore main", "restore agent"]);
});

test("dirty tracked files block deployment before staging", async t => {
  const f = fixture(t);
  f.push(both);
  write(join(f.root, "app.js"), "local edit");
  await assert.rejects(f.api.deploy(), /tracked/);
  f.assertLive(f.initial);
  assert.equal(read(join(f.root, "app.js")), "local edit");
  assert.deepEqual(f.installs, []);
});

for (const file of ["ignored.conf", "untracked.conf"]) {
  test("checkout refuses to overwrite local " + file, async t => {
    const f = fixture(t);
    f.push({ [file]: "upstream" });
    await assert.rejects(f.api.deploy(), /checkout/);
    f.assertLive(f.initial);
    assert.deepEqual(f.restarts, []);
  });
}

test("a changed local npmrc triggers one install and no plaintext configuration is persisted", async t => {
  const f = fixture(t);
  write(join(f.root, ".npmrc"), "example=PRIVATE\n");
  await f.api.deploy();
  await f.api.deploy();
  f.assertLive(f.initial);
  assert.deepEqual(f.installs, ["main"]);
  assert.equal(read(join(f.root, ".npmrc")), "example=PRIVATE\n");
  assert.doesNotMatch(read(join(f.state, "previous.json")), /PRIVATE/);
});
