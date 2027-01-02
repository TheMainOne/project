import express from "express";
import { request } from "node:http";
import { readFile } from "node:fs/promises";

const root = "/api/jarvis/";
const mount = root + "app";
const page = /^\/(?:approvals|sheet|followups|jarvis(?:\/[a-z0-9-]+)?)?$/;
const report = /^\/jarvis\/(?:guidance|action-matrix|backtest)$/;
const asset = /^\/[a-z0-9-]+\.(?:js|css|svg)$/;
const api = /^\/api\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$/;
const comment = /^\/api\/rows\/\d+\/comments$/;
const attachment = /^\/api\/rows\/\d+\/attachments\/\d+\/open$/;
const raw = limit => express.raw({ type: () => true, inflate: false, limit });
const readJsonBytes = raw(65536);
const readUpload = raw(30_000_000 + 65536);
const savedPages = new Map([["/", "work.html"], ["/approvals", "work.html"],
  ["/jarvis/followup-agent", "followup-agent.html"], ["/jarvis/approval-monitor", "approval-monitor.html"]]);
const savedAssets = new Set([
  "sheet-icon.svg", "approval-routing.css", "work-icons.js", "work-layout.js", "work-feed.js", "work-card.js",
  "work-review.js", "approval-form.js", "approval-routing.js", "approval-memory.js", "learning-links.js", "jarvis.css",
  ...["work", "i18n", "guidance", "work-discussion", "work-approvals", "work-chat", "work-notifications",
    "followup-agent", "approval-monitor"].flatMap(name => [name + ".js", name + ".css"]),
]);

// Keep the worker's own validation, including multipart boundaries, operation IDs
// and confirmation tokens. No middleware on the main site parses these bodies.
function readBody(req, res, next) {
  if (req.method !== "POST") return next();
  if (req.get("X-ECN-UI") !== "1") return res.status(403).json({ error: "forbidden" });
  if (!req.get("Transfer-Encoding") && !Number(req.get("Content-Length"))) return next();
  if (req.is("application/json")) return readJsonBytes(req, res, next);
  if (comment.test(req.path) && req.is("multipart/form-data")) return readUpload(req, res, next);
  return res.status(415).json({ error: "unsupported_type" });
}

function localHtml(html, isReport) {
  const scoped = html.replace(/(\s(?:href|src|action)=["'])\/(?!\/)/gi, "$1" + mount + "/");
  // Static reports deliberately allow no scripts.
  if (isReport) return scoped;
  return scoped.replace(/<head>/i, '<head><link rel="stylesheet" href="' + root +
    'workspace.css"><script src="' + root + 'workspace.js"></script>');
}

async function serveSavedPage(req, res) {
  const file = savedPages.get(req.path);
  const assetName = req.path.slice(1);
  if (!file && !savedAssets.has(assetName)) return false;
  const source = new URL("../agents/ecn-agent/public/" + (file || assetName), import.meta.url);
  const content = await readFile(source);
  if (res.destroyed || res.writableEnded) return true;
  res.set("X-Jarvis-State", "saved");
  if (file) {
    const { localizePage } = await import("../agents/ecn-agent/src/locales/presentation.js");
    const html = localizePage(content.toString("utf8"), req.query.savedLang === "en" ? "en" : "ru");
    res.type("html").send(localHtml(html.replace("<html ", "<html data-ecn-saved "), false));
  } else res.type(assetName).send(content);
  return true;
}

function redirectTarget(path, location) {
  if (!location) return null;
  if (page.test(location.split(/[?#]/)[0])) return mount + location;
  if (attachment.test(path) && /^https:\/\//i.test(location)) {
    try {
      const url = new URL(location);
      if (!url.username && !url.password) return url.href;
    } catch { /* Never follow malformed destinations. */ }
  }
  return null;
}

// Preserve the selected ECN when its live page goes away at the end of a shift.
// Do not carry unrelated parameters (including action tokens) into the reader.
function savedWorkspace(url) {
  const target = root + "?monitor=1&offline=1";
  const query = new URLSearchParams(url.slice(url.indexOf("?") + 1));
  const row = query.get("row");
  if (!/^\d{1,20}$/.test(row)) return target;
  return target + "&row=" + row + (query.get("tab") === "comments" ? "&tab=comments" : "");
}

export function createJarvisWorkspace({ access, agentPort, saved = false }) {
  const router = express.Router();
  const host = "127.0.0.1:" + agentPort;
  router.use((req, res, next) => {
    const site = req.get("Sec-Fetch-Site");
    if (site && site !== "same-origin" && !(site === "none" && req.method === "GET"))
      return res.status(403).json({ error: "forbidden" });
    const path = req.path;
    const document = page.test(path) && req.method === "GET";
    if (!req.url.startsWith("/") || !(document || (req.method === "GET" && asset.test(path)) ||
        (["GET", "POST"].includes(req.method) && api.test(path))))
      return res.status(404).json({ error: "not_found" });
    if (document) res.locals.jarvisLogin = root + "?next=" + encodeURIComponent(mount + req.url);
    next();
  });
  router.use(access.required, readBody, (req, res) => {
    const path = req.path;
    const document = page.test(path);
    const headers = { host };
    if (req.method === "POST") {
      headers.origin = "http://" + host;
      headers["x-ecn-ui"] = "1";
      headers["content-length"] = req.body?.length ?? 0;
      if (req.get("Content-Type")) headers["content-type"] = req.get("Content-Type");
    }
    let failed = false;
    const offline = async () => {
      if (failed || res.destroyed || res.writableEnded) return;
      failed = true;
      if (res.headersSent) return res.destroy();
      if (saved && req.method === "GET" && (document || asset.test(path))) {
        try {
          if (await serveSavedPage(req, res)) return;
        } catch { /* The simpler monitoring page remains independently available. */ }
      }
      res.set("X-Jarvis-State", "offline");
      if (document) return res.redirect(302, savedWorkspace(req.url));
      res.status(503).json({ error: "agent_unavailable" });
    };

    // Fixed loopback target. Never forward cookies, proxy headers or credentials,
    // follow redirects, or retry a mutation whose result is unknown.
    const upstream = request({
      hostname: "127.0.0.1", port: agentPort, method: req.method, path: req.url, headers,
    }, response => {
      response.on("error", offline);
      const status = response.statusCode;
      if (status >= 300 && status < 400) {
        response.resume();
        const target = [302, 303].includes(status) && redirectTarget(path, response.headers.location);
        if (!target) return res.status(502).json({ error: "invalid_redirect" });
        return res.status(status).set("Location", target).end();
      }
      res.status(status);
      const type = response.headers["content-type"] || "application/octet-stream";
      res.set("Content-Type", type);
      if (response.headers["content-language"]) res.set("Content-Language", response.headers["content-language"]);
      if (!(document || attachment.test(path)) || !type.startsWith("text/html")) return response.pipe(res);

      if (response.headers["content-security-policy"])
        res.set("Content-Security-Policy", response.headers["content-security-policy"]);
      let html = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { html += chunk; });
      response.on("end", () => {
        if (!failed && !res.writableEnded && !res.destroyed) res.end(localHtml(html, report.test(path)));
      });
    });
    upstream.setTimeout(300000, () => upstream.destroy());
    upstream.on("error", offline);
    res.on("close", () => { if (!res.writableEnded) upstream.destroy(); });
    upstream.end(req.body);
  });
  return router;
}
