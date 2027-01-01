import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const bodyLimit = 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function productionPush(body) {
  return body?.repository?.full_name === "TheMainOne/project"
    && body.ref === "refs/heads/main"
    && (body.deleted === false || body.deleted === undefined)
    && typeof body.after === "string"
    && /^[0-9a-f]{40}$/.test(body.after)
    && !/^0+$/.test(body.after);
}

export function createWebhook({ secret, enqueue }) {
  if (typeof secret !== "string" || !secret.trim() || typeof enqueue !== "function") {
    throw new Error("Webhook configuration incomplete");
  }
  return createServer({
    headersTimeout: 5000, requestTimeout: 10000, connectionsCheckingInterval: 1000,
  }, (req, res) => {
    function reply(status) {
      if (res.writableEnded || res.destroyed) return;
      if (!req.complete) req.resume();
      res.writeHead(status).end();
    }
    req.on("error", () => reply(400));
    if (req.url !== "/deploy") return reply(404);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return reply(405);
    }
    const type = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    if (type !== "application/json" || req.headers["content-encoding"]) return reply(415);
    const capacity = Number(req.headers["content-length"] ?? bodyLimit);
    if (capacity > bodyLimit) return reply(413);
    const signature = /^sha256=([0-9a-f]{64})$/.exec(req.headers["x-hub-signature-256"]);
    if (!signature) return reply(401);

    const hmac = createHmac("sha256", secret);
    // Bound memory even when the sender splits the body into many tiny chunks.
    const bytes = Buffer.alloc(capacity);
    let size = 0;
    req.on("data", chunk => {
      if (res.writableEnded || res.destroyed) return;
      if (size + chunk.length > capacity) return reply(413);
      hmac.update(chunk);
      size += chunk.copy(bytes, size);
    });
    req.on("end", () => {
      if (!req.complete || res.writableEnded || res.destroyed) return;
      if (!timingSafeEqual(hmac.digest(), Buffer.from(signature[1], "hex"))) return reply(401);
      let body;
      try {
        body = JSON.parse(utf8.decode(bytes.subarray(0, size)));
      } catch {
        return reply(400);
      }
      const event = req.headers["x-github-event"];
      if (event === "ping") return reply(200);
      if (event !== "push" || !productionPush(body)) return reply(204);
      // Persist a wake-up only. Deployment resolves origin/main independently.
      try {
        enqueue();
      } catch {
        return reply(503);
      }
      reply(202);
    });
  });
}
