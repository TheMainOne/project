import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { inAutomationHours } from "../src/automation-hours.js";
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

test("EC2 starts the workspace on boot and limits only automatic work", () => {
  const agent = unit("jarvis-ecn.service");
  const node = "/home/ec2-user/.nvm/versions/node/v24.24.0/bin/node --use-system-ca ";
  assert.ok(agent.includes("ExecStartPre=" + node + "scripts/check-ec2.js"));
  assert.ok(agent.includes("ExecStart=" + node + "src/server.js"));
  assert.match(agent, /^User=ec2-user$/m);
  assert.match(agent, /^WorkingDirectory=\/home\/ec2-user\/project\/agents\/ecn-agent$/m);
  assert.match(agent, /^Environment=JARVIS_WORK_HOURS_ONLY=true$/m);
  assert.match(agent, /^WantedBy=multi-user.target$/m);
  assert.doesNotMatch(agent, /EnvironmentFile=|Restart=always/);
  assert.equal(existsSync(new URL("../deploy/systemd/jarvis-hours.timer", import.meta.url)),false);
});

test("automation follows New York weekdays across spring and fall DST changes", () => {
  for (const [at, expected] of [
    ["2026-03-06T12:59Z", false], ["2026-03-06T13:00Z", true],
    ["2026-03-06T22:59Z", true], ["2026-03-06T23:00Z", false],
    ["2026-03-07T15:00Z", false], ["2026-03-08T15:00Z", false],
    ["2026-03-09T11:59Z", false], ["2026-03-09T12:00Z", true],
    ["2026-03-09T21:59Z", true], ["2026-03-09T22:00Z", false],
    ["2026-10-30T12:00Z", true], ["2026-11-02T12:00Z", false],
    ["2026-11-02T13:00Z", true], ["2026-12-29T17:30Z", true],
    ["2026-12-30T00:45Z", false],
  ]) assert.equal(inAutomationHours(Date.parse(at)),expected,at);
});
