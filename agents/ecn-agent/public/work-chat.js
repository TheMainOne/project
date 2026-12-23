import { t, locale } from "./i18n.js";
import { icon } from "./work-icons.js";

const endpoint = "/api/jarvis/chat";
const views = new Set(["/", "/approvals", "/followups", "/jarvis", "/jarvis/approval-monitor",
  "/jarvis/archive", "/jarvis/learning", "/jarvis/implementation-monitor"]);
const unavailable = t("Чат или выбранная ECN недоступны.", "Chat or the selected ECN is unavailable.");
const interrupted = t("Нет ответа от JARVIS. Повтори запрос.", "No response from JARVIS. Try again.");
// Keep unsent questions in this page only. Never store ECN text in a browser preference.
const drafts = new Map();

function node(tag, text, css) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (css) el.className = css;
  return el;
}

// Stored messages can outlive both the ECN and the version of the app.
// Render all contents as text and only allow links to local reading views.
function reference(label, path) {
  if (typeof path === "string" && /^\/(?!\/)/.test(path) && URL.canParse(path, location.origin)) {
    const url = new URL(path, location.origin);
    if (url.origin === location.origin && views.has(url.pathname)) {
      const link = node("a", label);
      link.href = url.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return link;
    }
  }
  return node("span", label);
}

function message(turn) {
  const article = node("article");
  const meta = node("div", "", "row gap6 small muted");
  meta.innerHTML = icon("sparkle", 16);
  meta.append(node("strong", "JARVIS"), turn.mode === "ai" ? "OpenAI" : t("Локальный поиск", "Local search"));
  article.append(node("div", turn.question, "wc-question"), meta, node("p", turn.answer, "wc-answer"));
  if (turn.notice) article.append(node("p", turn.notice, "note mt8"));
  for (const draft of turn.drafts || []) {
    const box = node("details", "", "mt8 note");
    const body = node("p", draft.text, "wc-answer");
    body.lang = "en";
    box.append(node("summary", t("Черновик · ", "Draft · ") + draft.label), body,
      reference(t("Проверить напоминание", "Review reminder"), draft.url));
    article.append(box);
  }
  if (turn.sources?.length) {
    const refs = node("details", "", "small mt8");
    refs.append(node("summary", t("Источники", "Sources") + " (" + turn.sources.length + ")"));
    for (const source of turn.sources) {
      const line = node("div", "", "mt8");
      line.append(reference(source.label, source.url));
      if (source.detail) line.append(node("p", source.detail));
      refs.append(line);
    }
    article.append(refs);
  }
  return article;
}

export function mountChat(container, rowId) {
  rowId = rowId == null ? null : String(rowId);
  let data, thread, retry, current, disposed = false;
  const query = rowId ? "?rowId=" + encodeURIComponent(rowId) : "";
  const full = node("a", t("Полный чат", "Full chat"), "link");
  full.insertAdjacentHTML("beforeend", icon("external", 14));
  full.href = "/jarvis/chat" + query;
  full.target = "_blank";
  full.rel = "noopener noreferrer";
  const heading = node("strong", "", "ellipsis");
  const top = node("div", "", "between wc-top");
  top.append(heading, full);
  const log = node("div", "", "wc-log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-label", t("Переписка с JARVIS", "JARVIS conversation"));
  const form = node("form", "", "wc-compose");
  const status = node("p", "", "small");
  status.setAttribute("role", "status");
  const question = node("textarea");
  question.dataset.draft = "";
  question.placeholder = t("Спроси об ECN…", "Ask about an ECN…");
  question.setAttribute("aria-label", t("Вопрос для JARVIS", "Question for JARVIS"));
  question.maxLength = 2000;
  question.rows = 2;
  const allow = node("input");
  allow.type = "checkbox";
  try { allow.checked = localStorage.getItem("jarvis.chat.ai") === "on"; } catch { /* Local search only. */ }
  const ai = node("label", "", "row gap6 small");
  ai.append(allow, t("Разрешить ИИ", "Allow AI"));
  const privacy = node("p", "", "small");
  const send = node("button", "", "button primary");
  send.type = "submit";
  const stop = node("button", t("Прекратить ожидание", "Stop waiting"), "button");
  stop.type = "button";
  const actions = node("div", "", "between");
  actions.append(ai, send, stop);
  form.append(status, question, actions, privacy);
  container.classList.add("work-chat");
  container.replaceChildren(top, log, form);

  const useAi = () => !!data?.aiEnabled && allow.checked;
  const retrying = () => !!retry && retry.question === question.value.trim() && retry.useAi === useAi();

  function controls() {
    const busy = !!current;
    question.hidden = privacy.hidden = !data;
    question.readOnly = allow.disabled = busy;
    ai.hidden = !data?.aiEnabled || busy;
    privacy.textContent = useAi() ?
      t("Для сложных вопросов JARVIS может передать вопрос и фрагменты данных в OpenAI.",
        "For complex questions JARVIS may send your question and relevant excerpts to OpenAI.") :
      t("Поиск по сохранённым данным без обращения в OpenAI.", "Searches saved data without contacting OpenAI.");
    const again = !data || retrying();
    stop.hidden = !busy;
    send.hidden = busy;
    send.disabled = busy || (!!data && !question.value.trim());
    send.innerHTML = icon(again ? "rotate" : "send", 16);
    send.append(again ? t("Повторить", "Retry") : t("Отправить", "Send"));
  }

  function draw() {
    const scope = thread ? thread.context : data.context;
    heading.textContent = scope?.ecnNumber ? "ECN " + scope.ecnNumber :
      scope?.rowId ? t("Выбранная ECN", "Selected ECN") : t("Все ECN", "All ECNs");
    if (thread) full.href = "/jarvis/chat?thread=" + encodeURIComponent(thread.id);
    const stamp = thread?.turns.at(-1)?.lastSyncAt || data.lastSyncAt;
    log.replaceChildren();
    if (stamp) log.append(node("p", t("Снимок от ", "Snapshot from ") +
      new Date(stamp).toLocaleString(locale, {dateStyle:"short", timeStyle:"short"}), "small muted"));
    if (thread) {
      if (thread.truncated) log.append(node("p", t("Показаны последние 40 вопросов.", "Showing the last 40 questions."), "small muted"));
      log.append(...thread.turns.map(message));
      log.scrollTop = log.lastElementChild.offsetTop;
      return;
    }
    const title = node("div", "", "row");
    title.innerHTML = '<span class="type purple">' + icon("sparkle", 22) + '</span>';
    title.append(node("h3", t("Что проверим?", "What should we check?")));
    log.append(title);
    const prompts = scope ? [
      t("Какой статус у этой ECN?", "What is the status of this ECN?"),
      t("Кто ещё должен согласовать эту ECN?", "Who still needs to approve this ECN?"),
      t("Покажи последние комментарии.", "Show the latest comments."),
    ] : [
      t("Какие ECN требуют моего внимания?", "Which ECNs need my attention?"),
      data.monitorEnabled ? t("Какие согласования просрочены?", "Which approvals are overdue?") :
        t("Какие ECN на этапе Initial Review?", "Which ECNs are in Initial Review?"),
      t("Какие ECN можно закрыть?", "Which ECNs are ready to close?"),
    ];
    for (const prompt of prompts) {
      const choice = node("button", prompt, "choice");
      choice.onclick = () => {
        if (disposed || current || (question.value.trim() && !confirm(t("Заменить вопрос?", "Replace your question?")))) return;
        question.value = prompt;
        controls();
        question.focus();
      };
      log.append(choice);
    }
  }

  async function request(body) {
    if (disposed || current) return;
    const owner = current = new AbortController();
    const timeout = AbortSignal.timeout(body ? 150000 : 20000);
    status.textContent = body ? t("Проверяю данные ECN…", "Checking ECN data…") : t("Загрузка…", "Loading…");
    controls();
    try {
      const response = await fetch(endpoint + (body ? "" : query), {
        cache:"no-store", signal:AbortSignal.any([owner.signal, timeout]),
        ...(body && {method:"POST", headers:{"X-ECN-UI":"1","Content-Type":"application/json"}, body:JSON.stringify(body)}),
      });
      const result = await response.json();
      if (current !== owner) return;
      if (!response.ok) {
        status.textContent = response.status === 409 ?
          t("Диалог изменился. Проверь последние ответы в полном чате.", "Conversation changed. Check the full chat for recent answers.") :
          response.status === 404 ? unavailable : result.error || interrupted;
        return;
      }
      if (body) {
        if (result.id !== body.threadId || !result.turns?.some(turn => turn.requestId === body.requestId)) throw new Error();
        thread = result;
        question.value = "";
        retry = null;
      } else {
        if (rowId && result.context?.rowId !== rowId) { status.textContent = unavailable; return; }
        data = result;
        const draft = drafts.get(rowId);
        drafts.delete(rowId);
        if (draft && draft.number === data.context?.ecnNumber) {
          question.value = draft.text;
          // A deleted thread must not be restored from a cached transcript.
          if (!draft.thread || data.threads?.some(item => item.id === draft.thread.id)) {
            thread = draft.thread;
            retry = draft.retry;
          }
        }
      }
      status.textContent = retrying() ? t("Ответ мог сохраниться. Проверь историю или повтори запрос.",
        "The answer may already be saved. Check chat history or retry.") : "";
      draw();
    } catch {
      if (current === owner) status.textContent = interrupted;
    } finally {
      if (current === owner) {
        current = null;
        controls();
        if (data) question.focus({preventScroll:true});
      }
    }
  }

  allow.onchange = () => {
    try { localStorage.setItem("jarvis.chat.ai", allow.checked ? "on" : "off"); } catch { /* Session only. */ }
    controls();
  };
  question.oninput = controls;
  question.onkeydown = event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!current) form.requestSubmit();
    }
  };
  stop.onclick = () => {
    if (disposed || !current) return;
    current.abort();
    current = null;
    status.textContent = data ? t("Ожидание остановлено. Ответ может сохраниться в истории.",
      "Stopped waiting. The answer may still appear in history.") : "";
    controls();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (disposed || current) return;
    if (!data) return void request();
    const text = question.value.trim();
    if (!text) return;
    // An interrupted response might already have been committed to history.
    // Retry the same request ID so the server can return it exactly once.
    if (!retrying()) {
      retry = {threadId:thread?.id || crypto.randomUUID(), requestId:crypto.randomUUID(),
        previousRequestId:thread?.turns.at(-1)?.requestId ?? null, question:text, useAi:useAi(),
        ...(!thread && rowId && {rowId})};
    }
    void request(retry);
  };
  void request();
  return {destroy() {
    if (disposed) return;
    disposed = true;
    if (data && question.value.trim()) {
      drafts.set(rowId, {text:question.value, number:data.context?.ecnNumber, thread, retry});
    }
    current?.abort();
    current = null;
    container.classList.remove("work-chat");
    container.replaceChildren();
  }};
}
