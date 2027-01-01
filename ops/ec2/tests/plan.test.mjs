import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planChanges } from "../plan.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const ecn = "agents/ecn-agent/";
const idle = { install: false, restart: false };
const restart = { install: false, restart: true };
const install = { install: true, restart: true };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "ec2-plan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function write(file, value) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  }
  for (const prefix of ["", ecn]) {
    write(prefix + "package.json", {});
    write(prefix + "package-lock.json", { lockfileVersion: 3, packages: {} });
  }
  return { dir, write };
}

test("actual Cloud Compliance and JARVIS sources, including indirect imports and assets", () => {
  for (const [file, main, agent] of [
    ["services/jarvisWorkspace.js", restart, idle],
    [ecn + "src/server.js", idle, restart],
    [ecn + "dashboard/index.html", restart, idle],
    [ecn + "public/work-icons.js", restart, restart],
    [ecn + "public/work.html", idle, restart],
    [ecn + "src/automation-hours.js", restart, restart],
    [ecn + "src/smartsheet.js", restart, restart],
    ["package-lock.json", install, idle],
    [ecn + "package.json", idle, install],
  ]) {
    assert.deepEqual(planChanges([file], repo), { main, agent }, file);
  }
});

test("tests, docs, operations and deployment templates alone do not trigger npm or restarts", () => {
  const files = ["README.md", "docs/howto.html", "test/web.test.js", "src/demo.spec.ts", "ops/ec2/plan.mjs",
    ecn + "tests/fixture.json", ecn + "e2e/web.mjs", ecn + "deploy/systemd/install.sh", ecn + "UPDATE_RU.md"];
  assert.deepEqual(planChanges(files, repo), { main: idle, agent: idle });
});

test("npm inputs in the two projects are independent, including deleted files", t => {
  const { dir } = fixture(t);
  for (const file of ["package.json", "package-lock.json", "npm-shrinkwrap.json", ".npmrc", "binding.gyp", "patches/a.patch"]) {
    assert.deepEqual(planChanges([file], dir), { main: install, agent: idle }, file);
    assert.deepEqual(planChanges([ecn + file], dir), { main: idle, agent: install }, ecn + file);
  }
  assert.deepEqual(planChanges(["package.json", ecn + ".npmrc"], dir), { main: install, agent: install });
});

test("file dependencies, links in lockfile and build hooks influence the consuming project", t => {
  const { dir, write } = fixture(t);
  write("package.json", { dependencies: { regular: "~1.2.3", local: "file:packages/some%20lib" } });
  write(ecn + "package-lock.json", { packages: {
    "node_modules/local": { link: true, resolved: "../../packages/some lib" },
    "node_modules/other": { resolved: "file:vendor/other.tgz" },
  } });
  assert.deepEqual(planChanges(["packages/some lib/index.js"], dir), { main: install, agent: install });
  assert.deepEqual(planChanges(["packages/some library/x.js"], dir), { main: restart, agent: idle });
  assert.deepEqual(planChanges([ecn + "vendor/other.tgz"], dir), { main: idle, agent: install });
  write("package.json", { scripts: { postinstall: "node script/build.js" } });
  assert.deepEqual(planChanges(["script/build.js"], dir), { main: install, agent: idle });
  assert.deepEqual(planChanges(["README.md"], dir), { main: idle, agent: idle });
});

test("bare tarballs are install inputs while Git, registry and other remote URLs are not local paths", t => {
  const { dir, write } = fixture(t);
  write("package.json", { dependencies: {
    a: "bundle.tgz", b: "vendor/archive.tar.gz", c: "git+ssh://git@example.com/repo.git",
    d: "owner/repo#feature/x", e: "ipfs://example/pkg.tgz", f: "https://example.org/pkg.tgz",
    g: "git@github.com:owner/repo.git", h: "npm:@scope/name@^1.0.0",
  } });
  for (const file of ["bundle.tgz", "vendor/archive.tar.gz"]) {
    assert.deepEqual(planChanges([file], dir), { main: install, agent: idle });
  }
  assert.deepEqual(planChanges(["owner/repo", "app.js"], dir), { main: restart, agent: idle });
});

test("unsupported dependency layouts fail before npm runs, without exposing malformed manifest content", t => {
  const { dir, write } = fixture(t);
  write("package.json", { workspaces: ["agents/*"] });
  assert.throws(() => planChanges(["app.js"], dir), /workspaces/);
  for (const spec of ["file:../escape", "file:/absolute", "file:%2e%2e/out", "file:~/outside", "file:C:/outside", "git+file:///outside"]) {
    write("package.json", { dependencies: { lib: spec } });
    assert.throws(() => planChanges(["app.js"], dir), /за пределами/);
  }
  for (const spec of ["file:node_modules/lib", "./uploads/package.tgz", "file:lib/../.npmrc", "file:agents/ecn-agent/data"]) {
    write("package.json", { dependencies: { lib: spec } });
    assert.throws(() => planChanges(["app.js"], dir), /защищённый путь/);
  }
  write("package.json", {});
  write(ecn + "package-lock.json", { packages: { "node_modules/bad": { link: true, resolved: "../../../out" } } });
  assert.throws(() => planChanges(["app.js"], dir), /за пределами/);
  write(ecn + "package-lock.json", "PRIVATE");
  assert.throws(() => planChanges(["app.js"], dir), { message: "отсутствует или повреждён npm manifest или lockfile" });
});

test("both old and new transitive dependencies count, handling cycles without importing app code", t => {
  const old = fixture(t), next = fixture(t);
  old.write("app.js", 'import "./agents/ecn-agent/src/removed.js";');
  next.write("app.js", 'throw Error("must never run"); import("./agents/ecn-agent/src/new.js");');
  next.write(ecn + "src/new.js", 'export { value } from "./indirect.js";');
  next.write(ecn + "src/indirect.js", 'import "./new.js";');
  next.write(ecn + "src/server.js", 'import "../../../lib/common.js";');
  for (const file of [ecn + "src/removed.js", ecn + "src/indirect.js", "lib/common.js"]) {
    assert.deepEqual(planChanges([file], next.dir, old.dir), { main: restart, agent: restart }, file);
  }
});
