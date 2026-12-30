import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { checkSettings, checkMongo } from "../scripts/check-ec2.js";

const unit = name => readFileSync(new URL("../deploy/systemd/" + name, import.meta.url), "utf8")
  .replace(/\\\r?\n\s*/g, " ");
const settings = { database: "jarvis_ecn", uri: "mongodb://PRIVATE" };
const ready = { jarvisEnabled: true, token: "PRIVATE", openaiKey: "PRIVATE", followupEmail: "PRIVATE",
  knowledgeMongo: settings, operationsMongo: settings, sheetId: "123" };

test("EC2 rejects local fallback and an idle monitor without printing credentials", () => {
  assert.deepEqual(checkSettings(ready), { errors: [], warnings: [] });
  for (const field of ["token", "knowledgeMongo", "operationsMongo", "jarvisEnabled"]) {
    const result = checkSettings({ ...ready, [field]: null });
    assert.ok(result.errors.length, field);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
  const optional = checkSettings({ ...ready, openaiKey: "", followupEmail: "" });
  assert.deepEqual(optional.errors, []);
  assert.deepEqual(optional.warnings, ["OPENAI_API_KEY", "ECN_FOLLOWUP_EMAIL"]);
});

test("optional EC2 probe reads only existing metadata for this ECF and closes both clients", async () => {
  const calls = [];
  let published = true, dataset = "current";
  const knowledge = async () => ({
    store: { requiredHead: async () => ({ official: published }) },
    close: async () => calls.push("close-kb")
  });
  const operations = async (config, sheet) => {
    assert.equal(config, settings);
    assert.equal(sheet, ready.sheetId);
    return {
      head: async () => ({ format: 1, dataset }),
      close: async () => calls.push("close-ops")
    };
  };
  assert.equal(await checkMongo(ready, knowledge, operations), undefined);
  dataset = null;
  assert.ok(await checkMongo(ready, knowledge, operations));
  published = false;
  assert.ok(await checkMongo(ready, knowledge, operations));
  assert.deepEqual(calls, ["close-kb", "close-ops", "close-kb", "close-ops", "close-kb"]);
});

test("only the schedule is enabled at boot, with the pinned EC2 runtime and New York boundaries", () => {
  const agent = unit("jarvis-ecn.service");
  const timer = unit("jarvis-hours.timer");
  const node = "/home/ec2-user/.nvm/versions/node/v24.24.0/bin/node --use-system-ca ";
  assert.ok(agent.includes("ExecStartPre=" + node + "scripts/check-ec2.js"));
  assert.ok(agent.includes("ExecStart=" + node + "src/server.js"));
  assert.match(agent, /^User=ec2-user$/m);
  assert.match(agent, /^WorkingDirectory=\/home\/ec2-user\/project\/agents\/ecn-agent$/m);
  assert.doesNotMatch(agent, /WantedBy=|EnvironmentFile=|Restart=always/);
  assert.match(timer, /^OnBootSec=30s$/m);
  assert.match(timer, /^Persistent=true$/m);
  assert.match(timer, /^Unit=jarvis-hours.service$/m);
  assert.deepEqual(timer.match(/^OnCalendar=.*$/gm), [
    "OnCalendar=Mon..Fri *-*-* 08:00:00 America/New_York",
    "OnCalendar=Mon..Fri *-*-* 18:00:00 America/New_York"
  ]);
});

const bash = process.platform === "win32"
  ? join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe")
  : "/usr/bin/bash";

test("the systemd controller uses the current New York time on boot and on both sides of DST",
  { skip: !existsSync(bash) && "Bash is needed to exercise the systemd command" }, () => {
    const controller = unit("jarvis-hours.service");
    const zone = controller.match(/^Environment=TZ=(.*)$/m)[1];
    assert.equal(zone, "America/New_York");
    // Evaluate the actual case statement, substituting a fixed clock. Do not invoke systemctl.
    const selector = controller.match(/^ExecStart=:\/usr\/bin\/bash -ec '(.*); exec \/usr\/bin\/systemctl --no-block "\$action" jarvis-ecn.service'$/m)[1];
    assert.ok(selector.includes("/usr/bin/date +%%u%%H"));
    const body = selector.replace("/usr/bin/date +%%u%%H", 'printf %s "$clock"');
    assert.doesNotMatch(body, /systemctl/);
    const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "2-digit", hourCycle: "h23" });
    const cases = [
      ["2026-03-06T12:59Z", "stop"], ["2026-03-06T13:00Z", "start"],
      ["2026-03-06T22:59Z", "start"], ["2026-03-06T23:00Z", "stop"],
      ["2026-03-07T15:00Z", "stop"], ["2026-03-08T15:00Z", "stop"],
      ["2026-03-09T11:59Z", "stop"], ["2026-03-09T12:00Z", "start"],
      ["2026-03-09T21:59Z", "start"], ["2026-03-09T22:00Z", "stop"],
      ["2026-10-30T12:00Z", "start"], ["2026-11-02T12:00Z", "stop"],
      ["2026-11-02T13:00Z", "start"], ["2026-12-29T17:30Z", "start"],
      ["2026-12-30T00:45Z", "stop"]
    ];
    const clocks = cases.map(([at]) => {
      const parts = Object.fromEntries(format.formatToParts(new Date(at)).map(p => [p.type, p.value]));
      return String(1 + ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].indexOf(parts.weekday)) + parts.hour;
    });
    const output = execFileSync(bash, ["-ec", 'for clock in "$@"; do ' + body + '; echo "$action"; done', "test", ...clocks],
      { encoding: "utf8", windowsHide: true });
    assert.deepEqual(output.trim().split(/\s+/), cases.map(([, expected]) => expected));
  });
