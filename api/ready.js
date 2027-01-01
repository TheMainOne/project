const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const proxyHeaders = ["forwarded", "x-forwarded-for", "x-real-ip", "x-forwarded-proto"];
const timeoutMS = 1500;

async function check(connection) {
  if (connection.readyState !== 1) return false;
  const result = await connection.db.command({ ping: 1 }, { timeoutMS });
  if (result.ok !== 1) return false;
  const { checkDashboardReady } = await import("../services/jarvisSnapshot.js");
  await checkDashboardReady(connection.getClient(), timeoutMS);
  return true;
}

export function createReadinessHandler(connection) {
  let pending;
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    // The app trusts forwarded IPs. Only the direct peer identifies a local probe.
    if (!loopback.has(req.socket.remoteAddress) || proxyHeaders.some(name => req.get(name) !== undefined)) {
      return res.status(404).end();
    }
    pending ??= check(connection).catch(() => false).finally(() => { pending = null; });
    const ok = await pending;
    return res.status(ok ? 200 : 503).json({ ok });
  };
}
