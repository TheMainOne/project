// Loaded only on the authenticated site, before the worker's ES modules.
// Keep URLs in API payloads unchanged: the worker and chat validate local routes.
(() => {
  const root = new URL(".", document.currentScript.src).pathname;
  const mount = root + "app";
  const monitor = root + "?monitor=1";
  const send = window.fetch.bind(window);
  // A workspace visit can request a fresh sheet outside work hours.
  // Status polling, the read-only dashboard and a server restart do not.
  if (document.documentElement.hasAttribute("data-ecn-manual")) {
    const refresh = () => {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", refresh);
      void send(mount + "/api/sync?onOpen=1", {method:"POST", headers:{"X-ECN-UI":"1"}})
        .catch(() => {}); // The UI still shows the last successful check.
    };
    if (document.hidden) document.addEventListener("visibilitychange", refresh);
    else refresh();
  }
  const t = (ru, en) => document.documentElement.lang === "en" ? en : ru;
  try { localStorage.setItem("jarvis-web-lang", t("ru", "en")); } catch { /* Storage disabled */ }
  const signouts = typeof BroadcastChannel === "function" ? new BroadcastChannel("jarvis-web-signout") : null;

  function leave() {
    try { sessionStorage.removeItem("ecn-comment-drafts"); } catch { /* Storage disabled */ }
    document.body.replaceChildren();
    location.replace(root);
  }
  signouts?.addEventListener("message", leave);

  function warning(state, uncertain = false) {
    let bar = document.getElementById("jarvis-connection");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "jarvis-connection";
      bar.setAttribute("role", "alert");
      document.body.prepend(bar);
    }
    const login = state === "login";
    const link = document.createElement("a");
    const query = new URLSearchParams(location.search);
    const row = query.get("row");
    const saved = monitor + "&offline=1" + (/^\d{1,20}$/.test(row)
      ? "&row=" + row + (query.get("tab") === "comments" ? "&tab=comments" : "") : "");
    link.href = login ? root + "?next=" + encodeURIComponent(location.pathname + location.search) : saved;
    link.textContent = login ? t("Войти снова", "Sign in again") : t("Открыть сохранённые ECN", "View saved ECNs");
    if (uncertain) bar.dataset.uncertain = "1";
    const message = login ? t("Сессия завершена.", "Session expired.") :
      t("Рабочий стол недоступен.", "Workspace unavailable.");
    const check = bar.dataset.uncertain
      ? t(" Проверь результат последнего действия перед повтором.", " Check the last action before trying again.") : "";
    bar.replaceChildren(message + check, link);
  }

  window.fetch = async (input, options) => {
    if (typeof input !== "string" || !input.startsWith("/api/") || input.startsWith(mount + "/"))
      return send(input, options);
    const response = await send(mount + input, options);
    const state = response.headers.get("X-Jarvis-State");
    if (state === "offline" || state === "login") {
      const uncertain = state === "offline" && options?.method === "POST";
      warning(state, uncertain);
      const error = state === "login" ? t("Войди в JARVIS снова.", "Please sign in again.") : uncertain
        ? t("Нет подтверждения от агента. Проверь результат перед повтором.", "No confirmation from the agent. Check the result before retrying.")
        : t("Нет связи с агентом.", "Agent unavailable.");
      return Response.json({ error }, { status: response.status });
    } else if (response.status === 413 && input.endsWith("/comments")) {
      // Nginx can reject the upload before the worker sees it. Both composers
      // expect a JSON error and otherwise treat this as an uncertain delivery.
      const error = t("Сервер отклонил вложение из-за размера. Проверь лимит загрузки на сервере (HTTP 413).",
        "The server rejected the file size. Check the upload limit on the server (HTTP 413).");
      return Response.json({ error }, { status: 413 });
    } else if (input === "/api/state" && response.ok) {
      document.getElementById("jarvis-connection")?.remove();
    }
    return response;
  };

  // The sheet, notifications and chat create links after each refresh. Scope the
  // actual anchors so copy link, middle-click and open in new tab all work.
  function scope(link) {
    if (!link.hasAttribute("href") || link.origin !== location.origin || link.getAttribute("href").startsWith("#")) return;
    if (/^\/(?:sheet|approvals|followups|jarvis(?:\/[a-z0-9-]+)?|api\/rows\/\d+\/attachments\/\d+\/open)?$/.test(link.pathname))
      link.href = mount + link.pathname + link.search + link.hash;
  }
  function scan(element) {
    if (element.nodeType !== 1) return;
    if (element.matches("a[href]")) scope(element);
    element.querySelectorAll("a[href]").forEach(scope);
  }
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") scope(record.target);
      else record.addedNodes.forEach(scan);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributeFilter: ["href"] });

  window.addEventListener("pageshow", async event => {
    if (!event.persisted) return;
    try {
      const response = await send(root + "session", { cache: "no-store" });
      if (!response.ok) leave();
    } catch { warning("offline"); }
  });

  document.addEventListener("DOMContentLoaded", () => {
    const label = t("Мониторинг", "Monitoring");
    const exit = t("Выйти", "Sign out");
    const tools = document.createElement("div");
    tools.id = "jarvis-account";
    tools.innerHTML = `<a href="${monitor}" title="${label}" aria-label="${label}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="3.5" width="19" height="14" rx="2"/><path d="M6 11h3l2-4 3 7 2-3h2m-6 7v3m-4 0h8"/></svg>
      <span>${label}</span></a>
      <button type="button" title="${exit}" aria-label="${exit}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5"/></svg></button>`;
    const top = document.querySelector("#top .rightside");
    if (top) top.append(tools);
    else document.getElementById("language-switch")?.after(tools);
    const logout = tools.querySelector("button");
    logout.onclick = async () => {
      logout.disabled = true;
      try {
        const result = await send(root + "logout", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
        });
        if (!result.ok) throw new Error();
        signouts?.postMessage("logout");
        leave();
      } catch {
        logout.disabled = false;
        alert(t("Сервер не подтвердил выход. Повтори попытку.", "Sign-out was not confirmed. Please try again."));
      }
    };
  });
})();
