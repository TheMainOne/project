// Only for the newly installed, identified listener. No deployment event.
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { home } from "./host.mjs";

const body = "{}";
const secret = readFileSync(home + "/.config/cloud-deploy/secret", "utf8").trim();
const signature = createHmac("sha256", secret).update(body).digest("hex");
for (const origin of ["http://127.0.0.1:4000", "https://cloudcompliance.duckdns.org"]) {
  for (const [key, status] of [["0".repeat(64), 401], [signature, 200]]) {
    const result = await fetch(origin + "/deploy", {
      method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json", "X-GitHub-Event": "ping", "X-Hub-Signature-256": "sha256=" + key },
    });
    if (result.status !== status) throw new Error(origin + " ping HTTP " + result.status);
    console.log(origin, status);
  }
}
