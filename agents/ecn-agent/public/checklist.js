import { t, locale, calendarDate } from "./i18n.js";

export const isChecklist=task=>task?.type==="ecn.implementation";
export const requiredActions=t("После согласования","Required actions");
export const checklistTitle=task=>"ECN "+task.ecnNumber+" · "+requiredActions;
const states={
  required:t("Требуется","Required"),
  open:t("К выполнению","To do"), requested:t("Запрошено","Requested"), pending:t("Ожидается","Pending"),
  recommended:t("Проверить","Review suggested"), unclear:t("Уточнить","Unclear"), conflict:t("Противоречие","Conflict"),
  completed:t("Выполнено","Done"), notRequired:t("Не требуется","Not required"), blocked:t("Пока недоступно","Blocked"),
};
const sources={
  field:t("Поле ECN","ECN field"),discussion:t("Обсуждение","Discussion"),
  note:"Comment/Updates",description:t("Описание","Description"),
};
const decisions={
  complete:t("Выполнено","Mark done"),waive:t("Не требуется","Not required"),
  reopen:t("Вернуть в работу","Reopen"),reset:t("Снять отметку","Clear decision"),
  add:t("Добавить","Add"),remove:t("Убрать","Remove"),
};
const decisionLog={
  complete:t("Выполнено","Done"),waive:decisions.waive,reopen:t("Возвращено в работу","Reopened"),
  reset:t("Отметка снята","Decision cleared"),add:t("Добавлено","Added"),remove:t("Убрано","Removed"),
  assign:t("Изменены исполнитель или срок","Owner or due date changed"),
  unassign:t("Сняты ручные настройки срока и исполнителя","Owner and due date overrides cleared"),
};
const fmt=new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeStyle:"short"});
function when(value) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return calendarDate(value);
  const date=new Date(value);
  return Number.isFinite(date.valueOf()) ? fmt.format(date) : "";
}
function node(tag,text,css) {
  const el=document.createElement(tag);
  if (text) el.textContent=text;
  if (css) el.className=css;
  return el;
}
function group(css,...children) {
  const el=node("div",null,css);
  el.append(...children);
  return el;
}
function link(label,href) {
  const a=node("a",label);
  a.href=href;
  return a;
}
function details(id,label,open) {
  const el=node("details");
  el.dataset.group=id;
  el.open=open.has(id);
  el.append(node("summary",label));
  return el;
}
function button(item,decision,update) {
  const label=decision==="add" ? item.label : decisions[decision];
  const button=node("button",label,decision==="complete" ? "primary" : "");
  button.type="button";
  button.dataset.decision=decision;
  button.dataset.action=item.action;
  button.setAttribute("aria-label",decisions[decision]+" · "+item.label);
  button.onclick=()=>update(item.action,decision);
  return button;
}
function step(item,system,update,open,row) {
  const el=node("li",null,"check-step");
  el.dataset.state=item.state;
  const title=node("h3",item.label);
  const badge=node("span",states[item.state] || item.state,"check-status");
  const body=group("check-body",group("check-line",title,badge));
  if (item.reason) body.append(node("p",item.reason));
  if (item.conversation && system.conversationIntelligenceEnabled) body.append(link(t("Запрос и ответ","Request and reply"),
    "/jarvis/conversations?rowId="+row+"&sourceId="+encodeURIComponent(item.conversation.sourceId)+"&action="+encodeURIComponent(item.action)));
  if (item.manual) body.append(node("small",[t("Вручную","Manual"),decisionLog[item.manual.decision],when(item.manual.at)].filter(Boolean).join(" · ")));
  if (item.evidence?.length) {
    const refs=details(item.action,t("Источники","Evidence")+" · "+item.evidence.length,open);
    for (const event of item.evidence) {
      const text=[sources[event.source] || event.source,when(event.at),states[event.state]].filter(Boolean).join(" · ");
      refs.append(group("check-evidence",node("small",text),node("blockquote",event.quote)));
    }
    body.append(refs);
  }
  if (item.ruleKey && system.implementationEnabled) body.append(link(t("Примеры и решение","Examples and decision"),
    "/jarvis/implementation?key="+encodeURIComponent(item.ruleKey)));
  const controls=group("check-buttons");
  for (const decision of item.allowed) {
    if (Object.hasOwn(decisions,decision)) controls.append(button(item,decision,update));
  }
  const icon=node("span",item.state==="completed" ? "✓" : item.state==="notRequired" ? "–" :
    ["conflict","unclear"].includes(item.state) ? "!" : "","check-mark");
  icon.setAttribute("aria-hidden","true");
  el.append(icon,body);
  if (controls.childElementCount) el.append(controls);
  return el;
}

export function checklistPanel(task,system,update,open,guide) {
  const c=task.checklist;
  const row=encodeURIComponent(task.rowId);
  const panel=node("section",null,"check-panel");
  const source=link(t("Открыть ECN","Open ECN"),"/?row="+row);
  const links=group("buttons",source);
  if (system.implementationMonitorEnabled) links.append(link(t("Контроль исполнения","Implementation Monitor"),
    "/jarvis/implementation-monitor?rowId="+row));
  if (system.conversationIntelligenceEnabled) links.append(link(t("Разбор диалогов","Conversation Intelligence"),
    "/jarvis/conversations?rowId="+row));
  if (system.implementationEnabled) links.append(link(t("Дополнительные действия","Implementation Intelligence"),
    "/jarvis/implementation?rowId="+row));
  if (system.sapPlanEnabled) links.append(link(t("План SAP","SAP plan"),"/?row="+row+"&tab=sap"));
  const head=group("check-line",node("h2",checklistTitle(task)),node("span",c.status,"tag"));
  const updated=when(task.updatedAt);
  panel.append(head,node("small",[c.site && t("Площадка ","Site ")+c.site,updated && t("Обновлено ","Updated ")+updated].filter(Boolean).join(" · ")));
  if (c.description) panel.append(node("p",c.description,"text"));
  panel.append(links);
  if (guide) panel.append(guide);
  const {done,total,attention}=task.progress;
  const counts=group("check-line",node("strong",t("Готово · ","Done · ")+done+" / "+total));
  if (attention) counts.append(node("strong",t("Проверить · ","Needs review · ")+attention,"check-attention"));
  const bar=node("progress");
  bar.max=total;bar.value=done;
  bar.setAttribute("aria-label",requiredActions);
  const progress=group("check-progress",counts,bar);
  if (c.items.some(item=>item.action==="close" && item.state==="open")) {
    const reminder=group("check-line",node("strong",t("Осталось закрыть ECN в Smartsheet.","Close the ECN in Smartsheet to finish.")));
    const match=/^https:\/\/app\.smartsheet\.com\/sheets\/[\w-]+\?rowId=(\d+)$/.exec(c.link);
    if (match && match[1]===String(task.rowId)) {
      const sheet=link(t("Открыть строку в Smartsheet","Open row in Smartsheet"),c.link);
      sheet.target="_blank";sheet.rel="noopener noreferrer";
      reminder.append(sheet);
    }
    progress.append(reminder);
  }
  panel.append(progress,node("p",t(
    "Отметки сохраняются в JARVIS. Сообщения не отправляются. ECN закрывается вручную в Smartsheet.",
    "Decisions stay in JARVIS. No messages are sent. Close the ECN manually in Smartsheet."),"muted"));
  if (c.warning || c.commentsAvailable===false)
    panel.append(node("p",c.warning || t("Обсуждения ещё не загружены.","Discussions are not available yet."),"check-warning"));
  const list=node("ol",null,"check-steps");
  list.append(...c.items.map(item=>step(item,system,update,open,row)));
  panel.append(list);
  if (c.available?.length) {
    const more=details("available",t("Добавить действие","Add an action"),open);
    more.append(group("check-buttons",...c.available.map(item=>button(item,"add",update))));
    panel.append(more);
  }
  if (c.history?.length) {
    const history=details("history",t("История решений","Decision history")+" · "+c.history.length,open);
    const log=node("ol");
    for (const item of c.history)
      log.append(node("li",[when(item.at),item.label,decisionLog[item.decision] || item.decision].filter(Boolean).join(" · ")));
    history.append(log);
    panel.append(history);
  }
  return panel;
}
