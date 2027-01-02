import express from "express";
import { fileURLToPath } from "node:url";
import { createJarvisAccess } from "../services/jarvisAccess.js";
import { createJarvisWorkspace } from "../services/jarvisWorkspace.js";

const pathFor = name => fileURLToPath(new URL("../agents/ecn-agent/" + name, import.meta.url));

export function createJarvisRouter({
  getClient, access = createJarvisAccess(), origin = "https://cloudcompliance.duckdns.org", reader, savedReader, agentPort = 4310,
}) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set({
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY", "Cross-Origin-Resource-Policy": "same-origin",
    });
    // The main API permits cross-origin clients. This private browser UI never does.
    if (req.method === "OPTIONS" || (req.get("Origin") && req.get("Origin") !== origin) ||
        (req.method === "POST" && req.get("Origin") !== origin)) {
      return res.status(403).json({ error: "forbidden" });
    }
    next();
  });
  const saved = Boolean(getClient || savedReader);
  router.use("/app", createJarvisWorkspace({ access, agentPort, saved }));
  // A tab opened overnight stays read-only even if the worker comes back.
  // No requests under this prefix are ever proxied to a running service.
  if (saved) router.use("/saved", access.required, async (req, res) => {
    if (req.method !== "GET" || (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin"))
      return res.status(403).json({ error: "forbidden" });
    if (!/^\/api\/(?:state|notifications|followup-agent|guidance-queue|jarvis\/(?:approval-monitor|proactive)|approvals|(?:rows|approvals|guidance)\/[1-9]\d{0,19})$/.test(req.path))
      return res.status(404).json({ error: "not_found" });
    try {
      if (!savedReader) {
        const { createSavedReader } = await import("../services/jarvisSavedReader.js");
        savedReader ??= createSavedReader({ getClient });
      }
      const language = req.get("Accept-Language") === "en" ? "en" : "ru";
      const result = await savedReader(req.path, req.query, language);
      if (!result) return res.status(404).json({ error: "missing" });
      res.set({ "Content-Language": language, "X-Jarvis-State": "saved" });
      if (Number.isFinite(Date.parse(result.lastSyncAt)))
        res.set("X-Jarvis-Last-Sync", new Date(result.lastSyncAt).toISOString());
      return res.json(result);
    } catch {
      return res.status(503).json({ error: "snapshot_unavailable" });
    }
  });
  router.use((req, res, next) => {
    if (req.method === "POST" && !req.is("application/json")) return res.status(403).json({ error: "forbidden" });
    next();
  });
  router.get("/", (req, res) => {
    if (req.originalUrl.split("?")[0] === "/api/jarvis") return res.redirect(302, "/api/jarvis/");
    res.sendFile(pathFor("dashboard/index.html"));
  });
  for (const file of ["dashboard.css", "dashboard.js", "workspace.css", "workspace.js"]) {
    router.get("/" + file, (req, res) => res.sendFile(pathFor("dashboard/" + file)));
  }
  router.get("/icons.js", (req, res) => res.sendFile(pathFor("public/work-icons.js")));
  router.post("/login", express.json({ limit: "1kb" }), access.login);
  router.post("/logout", access.logout);
  router.get("/session", access.required, (req, res) => res.json({ ok: true }));

  async function getSnapshot(req, res) {
    try {
      if (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin")
        return res.status(403).json({ error: "forbidden" });
      if (!reader) {
        const { createDashboardReader } = await import("../services/jarvisSnapshot.js");
        reader ??= createDashboardReader({ getClient });
      }
      const data = await reader();
      if (!req.params.id) return res.json(saved ? { ...data.snapshot, savedWorkspace: true } : data.snapshot);
      const detail = data.details.get(req.params.id);
      return detail ? res.json(detail) : res.status(404).json({ error: "missing" });
    } catch {
      return res.status(503).json({ error: "snapshot_unavailable" });
    }
  }
  router.get("/snapshot", access.required, getSnapshot);
  router.get("/rows/:id(\\d+)", access.required, getSnapshot);
  router.use((req, res) => res.status(404).json({ error: "not_found" }));
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if ([400, 413, 415].includes(error.status)) return res.status(error.status).json({ error: "invalid_request" });
    res.status(500).json({ error: "unavailable" });
  });
  return router;
}
