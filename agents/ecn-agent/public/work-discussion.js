import { locale, t } from "./i18n.js";
import { icon } from "./work-icons.js";

const storageKey = "ecn-comment-drafts";
const drafts = new Map();
const seen = new Map();
let lastPosition;
const headers = { "X-ECN-UI": "1" };
const endpoint = id => "/api/rows/" + encodeURIComponent(id);
const metaKeys = ["name", "size", "type"];

// Share the existing draft format with the full sheet. File bytes stay in
// memory while moving between ECNs and must be reselected after a reload.
try {
  for (const [id, saved] of JSON.parse(sessionStorage.getItem(storageKey) || "[]")) {
    if (/^[1-9]\d*$/.test(id) && typeof saved?.text === "string")
      drafts.set(String(id), { ...saved, file: null, busy: false, notify: null });
  }
} catch { /* Storage can be disabled. */ }

function changed(draft, sent = false) {
  try {
    const values = [...drafts].map(([id, { file, busy, notify, ...data }]) => [id, data]);
    sessionStorage.setItem(storageKey, JSON.stringify(values));
  } catch { /* Continue to keep the draft in memory. */ }
  draft.notify?.(sent);
}

function node(tag, css, text) {
  const el = document.createElement(tag);
  if (css) el.className = css;
  if (text !== undefined) el.textContent = text;
  return el;
}
function glyph(key, size = 16) {
  const span = node("span", "wd-icon");
  span.innerHTML = icon(key, size);
  return span;
}
function button(text, action, css = "link") {
  const el = node("button", css, text);
  el.type = "button";
  el.addEventListener("click", action);
  return el;
}
function date(value) {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString(locale, { dateStyle:"short", timeStyle:"short" }) : "—";
}
const author = entry => entry.author?.name || entry.author?.email || t("Автор не указан", "Unknown author");
const byCreation = (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0)
  || String(a.id).localeCompare(String(b.id));

function size(kb) {
  if (typeof kb === "string" && kb.trim()) kb = Number(kb);
  if (!Number.isFinite(kb) || kb < 0) return t("Размер не указан", "Size unknown");
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits:1 });
  return kb >= 1024 ? formatter.format(kb / 1024) + t(" МБ"," MB") : formatter.format(kb) + t(" КБ"," KB");
}
function fileLink(rowId, file, compact = false) {
  const link = node("a", compact ? "wd-inline-file" : "wd-file");
  link.href = endpoint(rowId) + "/attachments/" + encodeURIComponent(file.id) + "/open";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.dataset.fileId = file.id;
  const name = file.name || t("Вложение без названия", "Untitled attachment");
  link.setAttribute("aria-label", t("Открыть в новой вкладке · ", "Open in a new tab · ") + name);
  const caption = node("span", "wd-caption");
  caption.append(node("strong", "", name));
  const isFile = file.attachmentType === "FILE";
  if (!compact) {
    const details = [file.parentType === "COMMENT" ? t("Комментарий", "Comment") : t("Строка ECN", "ECN row"),
      isFile ? size(file.sizeInKb) : t("Внешняя ссылка", "External link"), author(file), date(file.createdAt)];
    const info = node("span", "wd-muted", details.join(" · "));
    info.title = file.author?.email || "";
    caption.append(info);
  }
  link.append(glyph(compact ? "paperclip" : "file", compact ? 15 : 20), caption, glyph("external", 15));
  return link;
}
function renderFiles(root, row) {
  const files = row.attachmentsLoaded ? [...(row.attachments || [])].sort((a,b) => byCreation(b,a)) : [];
  const focus = root.contains(document.activeElement) && document.activeElement.dataset.fileId;
  root.replaceChildren(node("h2", "", t("Вложения", "Attachments")));
  if (!files.length) root.append(node("p", "wd-empty", row.attachmentsLoaded
    ? t("В строке ECN и обсуждениях пока нет вложений.", "No attachments on this ECN or its comments yet.")
    : t("Вложения ещё не загружены.", "Attachments have not loaded yet.")));
  for (const file of files) {
    const link = fileLink(row.id,file);
    root.append(link);
    if (link.dataset.fileId === focus) link.focus({preventScroll:true});
  }
}

function readingPosition(list) {
  if (list.scrollHeight - list.scrollTop - list.clientHeight <= 3) return null;
  const top = list.getBoundingClientRect().top;
  const first = [...list.querySelectorAll("article")].find(el=>el.getBoundingClientRect().bottom > top);
  return {id:first?.dataset.commentId, offset:first && first.getBoundingClientRect().top - top, scroll:list.scrollTop};
}
function renderComments(list, row, reply, position) {
  const threads = (row.discussions || []).filter(d=>d.comments?.length)
    .map(d=>({id:d.id, comments:[...d.comments].sort(byCreation)}))
    .sort((a,b)=>byCreation(a.comments.at(-1),b.comments.at(-1)));
  const unread = new Set(row.unreadCommentIds);
  let anchor;
  const content = document.createDocumentFragment();
  if (!row.commentsLoaded || !threads.length) content.append(node("p", "wd-empty", row.commentsLoaded
    ? t("В этой заявке пока нет комментариев.", "No comments yet.")
    : t("Комментарии ещё не загружены.", "Comments have not loaded yet.")));
  else for (const thread of threads) {
    const group = node("section", "wd-thread");
    group.setAttribute("aria-label", t("Обсуждение","Conversation"));
    for (const comment of thread.comments) {
      const item = node("article", "wd-entry");
      item.dataset.commentId = comment.id;
      if (position?.id === item.dataset.commentId) anchor = item;
      const name = author(comment);
      const initials = name.split(/[\s.@_-]+/).filter(Boolean).slice(0,2).map(s=>s[0]).join("").toUpperCase();
      const head = node("div", "wd-head");
      const who = node("strong", "", name);
      who.title = comment.author?.email || name;
      head.append(who);
      if (unread.has(comment.id)) head.append(node("span","wd-new",t("Новое / изменено","New / edited")));
      const when = node("time", "wd-muted", date(comment.createdAt));
      if (comment.createdAt) when.dateTime = comment.createdAt;
      if (comment.modifiedAt && comment.modifiedAt !== comment.createdAt)
        when.textContent += t(" · изменён ", " · edited ") + date(comment.modifiedAt);
      head.append(when);
      const body = node("div", "wd-body");
      body.append(head, node("p", "wd-text", comment.text || t("Без текста", "No text")));
      for (const file of row.attachments || [])
        if (file.parentType === "COMMENT" && file.parentId === comment.id) body.append(fileLink(row.id,file,true));
      item.append(node("span","avatar blue",initials), body);
      group.append(item);
    }
    group.append(button(t("↳ Ответить", "↳ Reply"), ()=>reply(thread.id, author(thread.comments[0])), "wd-reply link"));
    content.append(group);
  }
  list.replaceChildren(content);
  if (!position) list.scrollTop = list.scrollHeight;
  else if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - list.getBoundingClientRect().top - position.offset;
  else list.scrollTop = position.scroll;
}

// Delivery belongs to a row draft, not to a specific mount of the card.
// Polling and verification can never send the original multipart request.
async function delivery(id, draft, mode) {
  if (draft.busy || (!draft.operationId && mode !== "send")) return;
  draft.busy = true;
  const send = mode === "send", verify = mode === "verify";
  if (send) {
    draft.operationId ||= crypto.randomUUID();
    draft.operationStatus = "pending";
    draft.message = t("Отправляем в Smartsheet…", "Sending to Smartsheet…");
  }
  changed(draft);
  let sent = false;
  try {
    let path = endpoint(id), body;
    if (send) {
      path += "/comments";
      body = new FormData();
      body.append("operationId", draft.operationId);
      body.append("text", draft.text);
      if (draft.discussionId) body.append("discussionId", draft.discussionId);
      if (draft.file) body.append("file", draft.file);
    } else path += "/comment-operations/" + encodeURIComponent(draft.operationId) + (verify ? "/verify" : "");
    const response = await fetch(path, { method:send || verify ? "POST" : "GET", body, headers,
      cache:"no-store", signal:AbortSignal.timeout(send ? 120000 : verify ? 60000 : 15000) });
    const {operation, error} = await response.json();
    if (operation?.status === "sent") {
      sent = true;
      const message = operation.attachmentIds?.length
        ? t("Комментарий и файл отправлены в Smartsheet.", "Comment and file sent to Smartsheet.")
        : t("Комментарий отправлен в Smartsheet.", "Comment sent to Smartsheet.");
      Object.assign(draft, {text:"",file:null,fileMeta:null,discussionId:null,replyName:"",sentCommentId:operation.commentId,
        operationId:null,operationStatus:"sent",message});
    } else if (operation?.status === "pending") {
      draft.operationStatus = "pending";
      draft.message = t("Smartsheet обрабатывает комментарий…","Smartsheet is processing the comment…");
    } else if (!send && response.status === 404) {
      // Repeating only with the SAME ID prevents replay of a delayed first request.
      draft.operationStatus = "not_found";
      draft.message = t("Запрос ещё не зарегистрирован. Его можно повторить с тем же идентификатором.",
        "The request is not registered yet. Retry with the same ID.");
    } else if (operation?.status === "rejected" || (send && !operation && response.status >= 400 && response.status < 500)) {
      draft.operationStatus = "rejected";
      draft.operationId = null;
      draft.message = error || operation?.error || t("Проверь комментарий и попробуй снова.","Check the comment and try again.");
    } else {
      draft.operationStatus = "uncertain";
      draft.message = operation?.error || error || t("Не удалось подтвердить отправку. Проверь результат.",
        "Delivery unconfirmed. Check the result.");
      if (operation?.discussionId) draft.message += t(" Обсуждение № ", " Conversation #") + operation.discussionId;
      if (operation?.commentId) draft.message += t(" Комментарий № ", " Comment #") + operation.commentId;
    }
  } catch {
    draft.operationStatus = send ? "pending" : "uncertain";
    draft.message = t("Нет ответа от агента. Черновик сохранён. Проверь результат отправки.",
      "Agent unavailable. Draft kept. Check the delivery result.");
  } finally {
    draft.busy = false;
    changed(draft,sent);
  }
}

export function mountDiscussion(container, row, {tab, state, onRefresh = ()=>{}}) {
  const id = String(row.id);
  const root = node("section","panel wd-panel");
  container.replaceChildren(root);
  let active = true, timer, signature;
  if (tab === "files") {
    function update(next) {
      if (!active || String(next.id) !== id) return;
      const key = JSON.stringify([next.attachmentsLoaded, next.attachments]);
      if (key !== signature) { renderFiles(root,next); signature = key; }
    }
    update(row);
    return {update, destroy(){active=false;}};
  }
  if (!drafts.has(id)) drafts.set(id, {text:""});
  const draft = drafts.get(id);
  const list = node("div", "wd-history");
  list.tabIndex = 0;
  list.setAttribute("aria-label", t("История комментариев","Comment history"));
  const warning = node("p","wd-muted");
  warning.setAttribute("role","status");
  const form = node("form","wd-compose");
  const text = node("textarea");
  text.rows = 2; text.maxLength = 10000; text.dataset.draft = "";
  text.placeholder = t("Написать комментарий в Smartsheet…", "Write a comment in Smartsheet…");
  text.setAttribute("aria-label",text.placeholder);
  text.value = draft.text;
  const upload = node("input");
  upload.type = "file"; upload.hidden = true;
  const attach = button(t("Прикрепить файл","Attach file"), ()=>upload.click());
  attach.prepend(glyph("paperclip"));
  const send = node("button","button primary");
  send.type = "submit";
  const status = node("p","wd-status");
  status.setAttribute("role","status");
  const retry = button(t("Комментария нет в Smartsheet. Разрешить повтор","Comment missing in Smartsheet. Allow a retry"), ()=>{
    if (draft.busy || draft.operationStatus !== "uncertain" || !confirm(t("Ты проверил обсуждение в Smartsheet? Если комментарий уже есть, повтор создаст дубликат.",
      "Have you checked Smartsheet? If the comment exists already, sending again creates a duplicate."))) return;
    draft.operationId = null;
    resetMessage();
    changed(draft);
  },"link wd-retry");
  const reply = node("div","wd-reference");
  const cancelReply = button("×",()=>{draft.discussionId=null; draft.replyName=""; changed(draft);},"iconbtn");
  cancelReply.setAttribute("aria-label",t("Отменить ответ","Cancel reply"));
  const file = node("div","wd-reference");
  const remove = button("×",()=>{draft.file=null; draft.fileMeta=null; resetMessage(); changed(draft);},"iconbtn");
  remove.setAttribute("aria-label",t("Убрать файл","Remove file"));
  const actions = node("div","wd-actions");
  actions.append(attach,send);
  form.append(reply,text,upload,file,status,retry,actions);
  root.append(node("h2","",t("Комментарии","Comments")),warning,list,form);

  const writable = ()=>state?.tokenConfigured && state.commentsWritable !== false;
  const resetMessage = ()=>{if (!draft.operationId) {draft.message=""; draft.operationStatus=null;}};
  async function requestRefresh() {
    try { await onRefresh(); }
    catch {
      if (active) warning.textContent = t("Не удалось обновить обсуждение.", "Could not refresh the conversation.");
    }
  }
  function startReply(discussionId,name) {
    if (!active || draft.busy || draft.operationId) return;
    draft.discussionId = discussionId; draft.replyName = name;
    resetMessage(); changed(draft); text.focus();
  }
  function refresh(sent) {
    if (!active) return;
    if (sent) text.value = "";
    const verifying = !!draft.operationId && draft.operationStatus !== "not_found";
    const locked = draft.busy || !!draft.operationId;
    text.disabled = cancelReply.disabled = remove.disabled = locked;
    attach.disabled = draft.busy || verifying || (!!draft.operationId && (!draft.fileMeta || !!draft.file));
    for (const b of list.querySelectorAll(".wd-reply")) b.disabled = locked;
    reply.hidden = !draft.discussionId;
    reply.replaceChildren(node("span","",t("В ответ · ", "Reply to ") + draft.replyName), cancelReply);
    file.hidden = !draft.fileMeta;
    file.replaceChildren(node("span","",(draft.fileMeta?.name || "") + (draft.file ? "" : t(" · выбери файл повторно"," · select the file again"))),remove);
    status.textContent = draft.message || (writable() ? "" : t("Отправка комментариев недоступна. Проверь подключение Smartsheet.",
      "Comment sending is unavailable. Check the Smartsheet connection."));
    status.hidden = !status.textContent;
    status.dataset.status = draft.operationStatus || "";
    retry.hidden = draft.operationStatus !== "uncertain"; retry.disabled = draft.busy;
    send.textContent = draft.busy ? t("Выполняется…","Working…") : verifying ? t("Проверить результат","Check result") :
      draft.operationId ? t("Повторить запрос","Retry request") : t("Отправить","Send");
    send.disabled = draft.busy || (!verifying && (!writable() || !draft.text.trim() || !!(draft.fileMeta && !draft.file)));
    if (!locked) send.append(glyph("send"));
    if (!draft.busy && draft.operationStatus === "pending" && !timer) {
      timer = setTimeout(()=>{timer=null; if (active && draft.operationStatus==="pending") void delivery(id,draft,"poll");},2500);
    }
    if (sent) void requestRefresh();
  }
  draft.notify = refresh;
  text.addEventListener("input",()=>{
    draft.text = text.value;
    resetMessage(); changed(draft);
  });
  upload.addEventListener("change",()=>{
    const selected = upload.files[0];
    upload.value = "";
    if (!selected || !active || draft.busy) return;
    if (selected.size > 30_000_000) draft.message = t("Максимальный размер файла — 30 МБ.","Choose a file of 30 MB or less.");
    else if (draft.operationId && metaKeys.some(k=>selected[k]!==draft.fileMeta?.[k]))
      draft.message = t("Для повтора выбери исходный файл.","Select the original file to retry.");
    else {
      draft.file = selected;
      draft.fileMeta = Object.fromEntries(metaKeys.map(k=>[k,selected[k]]));
      draft.message="";
    }
    changed(draft);
  });
  form.addEventListener("submit",event=>{
    event.preventDefault();
    if (!active || send.disabled || draft.busy) return;
    void delivery(id,draft,draft.operationId && draft.operationStatus!=="not_found" ? "verify" : "send");
  });

  async function markRead() {
    if (!active || document.hidden || !root.isConnected || !row.commentsLoaded || !row.unreadCommentCount || !row.commentsRevision) return;
    const revision = row.commentsRevision;
    if (seen.get(id) === revision) return;
    seen.set(id,revision);
    try {
      const res = await fetch(endpoint(id)+"/comments/seen", {method:"POST", headers:{...headers,"Content-Type":"application/json"},
        body:JSON.stringify({revision}),signal:AbortSignal.timeout(15000)});
      if (!res.ok && res.status!==409) throw new Error();
      if (active && revision===row.commentsRevision) {
        warning.textContent = "";
        void requestRefresh();
      }
    } catch {
      if (seen.get(id) === revision) seen.delete(id);
      if (active && revision===row.commentsRevision)
        warning.textContent = t("Не удалось отметить комментарии прочитанными.","Could not mark comments as read.");
    }
  }
  function update(next,nextState=state) {
    if (!active || String(next.id)!==id) return;
    row=next; state=nextState;
    const key=JSON.stringify([row.commentsRevision,row.commentsLoaded,row.discussions,row.attachments]);
    const own = draft.sentCommentId && row.discussions?.some(d=>d.comments.some(c=>c.id===draft.sentCommentId));
    if (key!==signature || own) {
      const position = signature ? readingPosition(list) : lastPosition?.rowId === id && lastPosition.position;
      renderComments(list,row,startReply,own ? null : position);
      if (own) draft.sentCommentId=null;
      signature=key;
    }
    refresh();
    void markRead();
  }
  document.addEventListener("visibilitychange",markRead);
  if (root.isConnected) update(row,state);
  else queueMicrotask(()=>update(row,state));
  if (draft.operationId && !draft.busy) void delivery(id,draft,"poll");
  return {update,destroy(){
    if (active && root.isConnected) lastPosition = {rowId:id,position:readingPosition(list)};
    active=false;
    clearTimeout(timer);
    if (draft.notify===refresh) draft.notify=null;
    document.removeEventListener("visibilitychange",markRead);
  }};
}
