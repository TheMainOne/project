// Loaded only on the authenticated site, before the worker's ES modules.
// Keep URLs in API payloads unchanged: the worker and chat validate local routes.
(() => {
  const root = new URL(".", document.currentScript.src).pathname;
  const mount = root + "app";
  const monitor = root + "?monitor=1";
  const saved = document.documentElement.hasAttribute("data-ecn-saved");
  const send = window.fetch.bind(window);
  // A workspace visit can request a fresh sheet outside work hours.
  // Status polling, the read-only dashboard and a server restart do not.
  if (!saved && document.documentElement.hasAttribute("data-ecn-manual")) {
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
  try {
    const language = new URLSearchParams(location.search).get("savedLang") || localStorage.getItem("jarvis-web-lang");
    if (saved && ["ru", "en"].includes(language)) document.documentElement.lang = language;
    localStorage.setItem("jarvis-web-lang", t("ru", "en"));
  } catch { /* Storage disabled */ }
  const signouts = typeof BroadcastChannel === "function" ? new BroadcastChannel("jarvis-web-signout") : null;
  const reading = t("Только просмотр", "Read-only");
  const hours = t("Часы работы · Пн–Пт, 08:00–18:00 по Нью-Йорку", "Agent hours · Mon–Fri, 08:00–18:00 New York time");
  let lastSync;

  function showSync(at) {
    if (at && Number.isFinite(Date.parse(at))) lastSync = at;
    const stamp = document.getElementById("jarvis-saved-sync");
    if (stamp && lastSync) stamp.textContent = t("Снимок от ", "Snapshot as of ") +
      new Date(lastSync).toLocaleString(t("ru-RU", "en-US"), {
        dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York",
      });
  }

  function savedBanner() {
    const bar = document.createElement("section");
    bar.id = "jarvis-saved";
    bar.innerHTML = `<div><strong>${reading}</strong><span id="jarvis-saved-sync" role="status"></span>
      <span>${hours}</span></div><a href="">${t("Проверить подключение", "Reconnect")}</a>`;
    document.querySelector("#top, .app-header")?.after(bar);
    showSync();
    // The live language switch stores a preference on the worker. Here it is local.
    document.getElementById("language-switch")?.addEventListener("click", event => {
      const lang = event.target.closest("button")?.lang;
      if (!["en", "ru"].includes(lang)) return;
      event.stopPropagation();
      if (document.documentElement.lang === lang) return;
      const url = new URL(location.href);
      url.searchParams.set("savedLang", lang);
      location.replace(url);
    }, true);
  }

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
    const fallback = monitor + "&offline=1" + (/^\d{1,20}$/.test(row)
      ? "&row=" + row + (query.get("tab") === "comments" ? "&tab=comments" : "") : "");
    link.href = login ? root + "?next=" + encodeURIComponent(location.pathname + location.search) : fallback;
    link.textContent = login ? t("Войти снова", "Sign in again") : t("Открыть сохранённые ECN", "View saved ECNs");
    if (uncertain) bar.dataset.uncertain = "1";
    const message = login ? t("Сессия завершена.", "Session expired.") :
      t("Рабочий стол недоступен.", "Workspace unavailable.");
    const check = bar.dataset.uncertain
      ? t(" Проверь результат последнего действия перед повтором.", " Check the last action before trying again.") : "";
    bar.replaceChildren(message + check, link);
  }

  window.fetch = async (input, options) => {
    let response;
    if (saved) {
      // Pin the tab to the read-only API even if the worker wakes up during a visit.
      const request = new Request(input, options);
      const url = new URL(request.url);
      if (request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith("/api/"))
        return Response.json({error: reading}, {status: 403});
      response = await send(root + "saved" + url.pathname + url.search, {
        signal: request.signal, headers: {"Accept-Language": t("ru", "en")}, cache: "no-store", redirect: "error",
      });
      if (response.ok) showSync(response.headers.get("X-Jarvis-Last-Sync"));
    } else {
      if (typeof input !== "string" || !input.startsWith("/api/") || input.startsWith(mount + "/"))
        return send(input, options);
      response = await send(mount + input, options);
    }
    const state = response.headers.get("X-Jarvis-State");
    if (state === "offline" || state === "login") {
      const uncertain = state === "offline" && options?.method === "POST";
      warning(state, uncertain);
      const error = state === "login" ? t("Войди в JARVIS снова.", "Please sign in again.") : uncertain
        ? t("Нет подтверждения от агента. Проверь результат перед повтором.", "No confirmation from the agent. Check the result before retrying.")
        : t("Нет связи с агентом.", "Agent unavailable.");
      return Response.json({ error }, { status: response.status });
    } else if (!saved && response.status === 413 && input.endsWith("/comments")) {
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
    if (!link.getAttribute("href") || link.origin !== location.origin || link.getAttribute("href").startsWith("#")) return;
    if (saved) {
      const path = link.pathname.startsWith(mount + "/") ? link.pathname.slice(mount.length) : link.pathname;
      if (path === "/approvals" && link.closest(".app-header")) link.textContent = t("Согласования", "Approvals");
      if (path === "/jarvis/approval-monitor" && document.documentElement.lang === "en") {
        // This page also has server-translated labels and table headers.
        const query = new URLSearchParams(link.search);
        if (query.get("savedLang") !== "en") {
          query.set("savedLang", "en");
          link.search = query.toString();
        }
      }
      if (path === "/followups") {
        const id = new URLSearchParams(link.search).get("row");
        link.href = mount + (/^\d{1,20}$/.test(id) ? "/?row=" + id + "&tab=comments" : "/jarvis/followup-agent");
        return;
      }
      if (path === "/sheet" && !new URLSearchParams(link.search).has("tab")) {
        link.href = mount + "/?view=workspace";
        link.textContent = t("Таблица ECN", "ECN table");
        return;
      }
      if (path === "/sheet" || path.startsWith("/api/rows/") ||
          (/^\/jarvis(?:\/|$)/.test(path) && !["/jarvis/followup-agent", "/jarvis/approval-monitor"].includes(path))) {
        link.removeAttribute("href");
        link.removeAttribute("aria-label");
        link.setAttribute("aria-disabled", "true");
        link.title = t("Доступно при подключении к агенту", "Requires a live agent");
        return;
      }
    }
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
      // work.js refreshes the live health badge after each poll and route change.
      if (saved && record.target.id === "health" && record.target.lastChild?.nodeType === Node.TEXT_NODE) {
        const status = record.target;
        status.disabled = true;
        status.title = hours;
        if (!status.classList.contains("bad")) status.lastChild.textContent = reading;
      }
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
    if (saved) savedBanner();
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
