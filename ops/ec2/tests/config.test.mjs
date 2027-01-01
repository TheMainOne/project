import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import hook from "../hook.config.cjs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");

function config(apps) {
  const module = {};
  runInNewContext(read("myapp.config.cjs"), {
    module,
    require(path) {
      assert.equal(path, "/home/ec2-user/myapp-recovery.config.cjs");
      return { apps };
    },
  });
  return module.exports.apps[0];
}

test("PM2 migration keeps private environment and custom arguments, pins runtime and crash policy", () => {
  const old = {
    name: "myapp", env: { LOGIN: "private", PORT: 5555 }, args: ["--extra"], kill_timeout: 1234,
    watch: true, exec_interpreter: "/usr/bin/node", autorestart: false,
  };
  for (const settings of [
    { interpreter_args: "--trace-warnings --max-old-space-size 1030" },
    { node_args: ["--max_old_space_size=1024", "--trace-warnings"] },
  ]) {
    const app = config([{ ...old, ...settings }]);
    assert.equal(app.interpreter, "/home/ec2-user/.nvm/versions/node/v22.20.0/bin/node");
    assert.equal(app.exec_interpreter, undefined);
    assert.equal(app.cwd, "/home/ec2-user/project");
    assert.equal(app.script, "app.js");
    assert.deepEqual({ ...app.env }, { LOGIN: "private", PORT: "3000" });
    assert.deepEqual([...app.node_args], ["--trace-warnings", "--max-old-space-size=512"]);
    assert.deepEqual(app.args, old.args);
    assert.equal(app.kill_timeout, 1234);
    assert.equal(app.autorestart, true);
    assert.equal(app.watch, false);
    assert.equal(app.max_restarts, 4);
    assert.equal(app.min_uptime, 60000);
    assert.equal(app.restart_delay, 5000);
  }
  assert.throws(() => config([]));
  assert.throws(() => config([old, old]));
});

test("direct Node recovery launches migrate without duplicating the entry point or heap flag", () => {
  const node = "/home/ec2-user/.nvm/versions/node/v22.20.0/bin/node";
  const heap = "--max-old-space-size=512";
  const recovery = {
    name: "myapp", script: node, interpreter: "none", autorestart: false,
    env: { TOKEN: "private" }, cwd: "/home/ec2-user/project",
  };
  for (const args of [
    Object.freeze([heap, "app.js"]), heap + " ./app.js", [heap, recovery.cwd + "/app.js"],
  ]) {
    const app = config([{ ...recovery, args }]);
    assert.equal(app.script, "app.js");
    assert.equal(app.interpreter, node);
    assert.deepEqual([...app.args], []);
    assert.deepEqual([...app.node_args], [heap]);
    assert.deepEqual({ ...app.env }, { TOKEN: "private", PORT: "3000" });
    assert.equal(app.autorestart, true);
  }
  const extra = config([{ ...recovery, args: [heap, "app.js", "--extra", "two words"] }]);
  assert.deepEqual([...extra.args], ["--extra", "two words"]);
  for (const args of [undefined, [heap, "other.js"], ["--require", "init.js", "app.js"], 'app.js "two words"']) {
    assert.throws(() => config([{ ...recovery, args }]), /Review recovery/);
  }
});

test("hook and CLI share flock and Node 22, with no automatic pm2 save", () => {
  const [app] = hook.apps;
  assert.equal(app.name, "deploy-hook");
  assert.equal(app.instances, 1);
  assert.equal(app.interpreter, "/usr/bin/bash");
  assert.equal(app.script, "ec2/run.sh");
  assert.deepEqual(app.args, ["serve"]);
  assert.match(read("run.sh"), /exec \/usr\/bin\/flock --nonblock .*--no-fork/);
  assert.match(read("run.sh"), /v22\.20\.0\/bin\/node/);
  assert.doesNotMatch(read("host.mjs"), /["']save["']/);
});

test("only the isolated build is writable for systemd npm, with effective RAM and swap gates", () => {
  const unit = read("cloud-deps@.service");
  const script = read("install-deps.sh");
  assert.match(unit, /^User=ec2-user$/m);
  assert.match(unit, /^ProtectSystem=strict$/m);
  assert.match(unit, /^ReadWritePaths=\/home\/ec2-user\/\.local\/state\/cloud-deploy\/build$/m);
  for (const key of ["MemoryMax", "MemorySwapMax"]) {
    const mib = Number(unit.match(new RegExp("^" + key + "=(\\d+)M$", "m"))[1]);
    assert.ok(mib > 0 && script.includes(String(mib * 1048576)));
  }
  assert.match(script, /main\) version=22\.20\.0/);
  assert.match(script, /agent\) version=24\.24\.0/);
  assert.match(script, /NODE_OPTIONS=--max-old-space-size=384/);
  assert.match(script, /npm-cli\.js" ci/);
  assert.match(script, /--no-audit --no-fund --maxsockets=2/);
  assert.doesNotMatch(script, /\/home\/ec2-user\/project/);
});
