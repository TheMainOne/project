import { randomBytes } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";

export const jarvisAccessFile = path.join(homedir(), ".config", "jarvis", "dashboard.json");
export const JARVIS_MIN_PASSWORD_LENGTH = 8;
const COOKIE = "__Secure-jarvis-session";
const COOKIE_OPTIONS = { path: "/api/jarvis/", secure: true, httpOnly: true, sameSite: "strict" };
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 32;
const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 8;

// The CLI and the login endpoint must agree on the entire password, including UTF-8.
export function jarvisPasswordProblem(password) {
  if (typeof password !== "string" || !password.trim() || [...password].length < JARVIS_MIN_PASSWORD_LENGTH)
    return `Use a password of at least ${JARVIS_MIN_PASSWORD_LENGTH} characters.`;
  if (/[\p{Cc}\p{Cs}]/u.test(password)) return "Use printable characters only.";
  if (bcrypt.truncates(password)) return "Password exceeds 72 UTF-8 bytes. Choose a shorter passphrase.";
  return null;
}

async function readHash(file) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 1024) return null;
    if (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077))) return null;
    const { passwordHash } = JSON.parse(await readFile(file, "utf8"));
    return typeof passwordHash === "string" && /^\$2b\$12\$[./A-Za-z0-9]{53}$/.test(passwordHash)
      ? passwordHash : null;
  } catch {
    return null;
  }
}

function sessionId(req) {
  const prefix = COOKIE + "=";
  for (const part of (req.headers.cookie || "").split(";")) {
    const pair = part.trim();
    if (pair.startsWith(prefix)) return pair.slice(prefix.length);
  }
}

export function createJarvisAccess({ file = jarvisAccessFile, now = Date.now } = {}) {
  const sessions = new Map();
  let currentHash;
  let attempts = [];

  async function configuredHash() {
    const hash = await readHash(file);
    if (hash !== currentHash) {
      sessions.clear();
      currentHash = hash;
    }
    return hash;
  }

  async function login(req, res, next) {
    try {
      const hash = await configuredHash();
      if (!hash) return res.status(503).json({ error: "not_configured" });

      // One owner, one shared limit. Count in-flight checks before starting bcrypt.
      const time = now();
      attempts = attempts.filter(at => at + WINDOW_MS > time);
      if (attempts.length >= MAX_ATTEMPTS) {
        res.setHeader("Retry-After", Math.ceil((attempts[0] + WINDOW_MS - time) / 1000));
        return res.status(429).json({ error: "too_many_attempts" });
      }
      attempts.push(time);
      const password = req.body?.password;
      if (jarvisPasswordProblem(password) ||
          !(await bcrypt.compare(password, hash)) || hash !== await configuredHash()) {
        return res.status(401).json({ error: "unauthorized" });
      }

      const issued = now();
      sessions.delete(sessionId(req));
      for (const [id, expiry] of sessions) if (expiry <= issued) sessions.delete(id);
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      const id = randomBytes(32).toString("base64url");
      sessions.set(id, issued + SESSION_MS);
      res.cookie(COOKIE, id, { ...COOKIE_OPTIONS, maxAge: SESSION_MS });
      return res.json({ ok: true });
    } catch (error) {
      return next(error);
    }
  }

  async function required(req, res, next) {
    const configured = await configuredHash();
    const id = sessionId(req);
    if (!configured || !(sessions.get(id) > now())) {
      sessions.delete(id);
      res.setHeader("X-Jarvis-State", "login");
      if (res.locals?.jarvisLogin) return res.redirect(302, res.locals.jarvisLogin);
      if (!configured) return res.status(503).json({ error: "not_configured" });
      return res.status(401).json({ error: "unauthorized" });
    }
    return next();
  }

  function logout(req, res) {
    sessions.delete(sessionId(req));
    res.clearCookie(COOKIE, COOKIE_OPTIONS);
    return res.json({ ok: true });
  }

  return { login, required, logout };
}
