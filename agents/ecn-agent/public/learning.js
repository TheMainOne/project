import { t, locale, switchingLanguage } from "./i18n.js";
import { categories, receiveSeed } from "./learning-links.js";

const el=id=>document.getElementById(id);
const kind=el("kind"),row=el("row"),review=el("review"),form=el("edit");
const tabs={
  review:t("Проверить","Review"), active:t("Действуют","Active"),
  cases:t("Поправки","Corrections"), history:t("История","History"),
};
const states={
  candidate:t("Нужно решение","Review needed"), published:t("Действует","Published"),
  conflict:t("Противоречие","Conflict"), stale:t("Нужна сверка","Outdated"),
  rejected:t("Отклонено","Rejected"), revoked:t("Отозвано","Revoked"),
};
const actions={
  correct:t("Поправка сохранена","Correction saved"),withdraw:t("Поправка отозвана","Correction withdrawn"),
  publish:t("Рекомендация опубликована","Guidance published"),
  reject:t("Предложение отклонено","Suggestion rejected"),revoke:t("Рекомендация отозвана","Guidance revoked"),
};
const verbs={
  withdraw:t("Отозвать поправку","Withdraw correction"),publish:t("Опубликовать","Publish"),
  reject:t("Отклонить","Reject"),revoke:t("Отозвать","Revoke"),
};
const copy={
  title:t("Обучение JARVIS","Intelligent Learning Agent"),
  intro:t("Сохраняй поправки к конкретным ECN. Когда решение повторится, проверь примеры и реши, стоит ли применять его к похожим заявкам.",
    "Record corrections for individual ECNs. When a decision repeats, review the evidence and decide whether to reuse it on similar requests."),
  "disabled-title":t("Обучение отключено","Learning is disabled"),
  enable:t("Открыть панель управления","Open Control Panel"),
  "editor-title":t("Поправка к ECN","ECN correction"),
  "search-label":t("Поиск по номеру, материалу или описанию","Find by ECN, material or description"),
  "row-label":t("Заявка","Request"),"kind-label":t("Категория","Category"),
  "original-label":t("Исходное предложение или значение","Original suggestion or value"),
  "correction-label":t("Как должно быть","Corrected decision"),
  "reason-label":t("Почему нужна поправка","Why this change is needed"),
  "reuse-label":t("Использовать предыдущую формулировку","Reuse a previous correction"),
  "only-label":t("Только для этой ECN","Only for this ECN"),
  "only-help":t("Для разовых исключений. Такие поправки не станут общим правилом.",
    "For one-off exceptions. These corrections will not contribute to shared rules."),
  undo:t("Вернуть исходные данные","Reset edits"),
  "memo-label":t("Обоснование решения (необязательно)","Reason for this decision (optional)"),
  "final-label":t("Проверь текст рекомендации","Review the guidance text"),
  cancel:t("Отмена","Cancel"),
};
for (const [id,value] of Object.entries(copy)) el(id).textContent=value;
el("tabs").setAttribute("aria-label",t("Реестр обучения","Learning register"));
el("filter").setAttribute("aria-label",t("Фильтр по категории","Filter by category"));
el("filter").append(new Option(t("Все категории","All categories"),""));
for (const [value,text] of Object.entries(categories)) {
  kind.append(new Option(text,value));
  el("filter").append(new Option(text,value));
}
const url=new URLSearchParams(location.search);
const initialId=url.get("rowId");
const category=url.get("category");
if (Object.hasOwn(categories,category)) kind.value=category;
const seed=receiveSeed(url.get("handoff"),initialId,kind.value);
let data,tab="review",busy=false,decision,baseline;
const selectedId=()=>data?.selected?.id || "";
const selectedCorrection=()=>data.corrections.find(c=>c.rowId===selectedId() && c.kind===kind.value);
const node=(tag,text,cls)=>{
  const element=document.createElement(tag);
  if (text!=null) element.textContent=text;
  if (cls) element.className=cls;
  return element;
};
const group=(cls,...children)=>{const box=node("div",null,cls);box.append(...children);return box;};
const join=(...items)=>items.filter(Boolean).join(" · ");
const date=value=>value ? new Date(value).toLocaleString(locale,{dateStyle:"short",timeStyle:"short"}) : "";
const pill=(text,state)=>{const tag=node("span",text,"pill");tag.dataset.state=state;return tag;};
function button(label,action,cls) {
  const result=node("button",label,cls);
  result.type="button";result.onclick=action;
  return result;
}
const missingSource=c=>c.missing || (c.rowId && !data.rows.some(r=>r.id===c.rowId && r.number===c.number));
const sourceLabel=c=>join("ECN "+c.number,missingSource(c) && t("Нет в текущем снимке","Not in the current snapshot"));
function ecnLink(c) {
  if (missingSource(c)) return node("strong",sourceLabel(c));
  const link=node("a","ECN "+c.number+" ↗");
  link.href="/?row="+encodeURIComponent(c.rowId || c.id);
  link.target="_blank";link.rel="noopener noreferrer";
  return link;
}
function scopeText(scope) {
  const missing=t("не указано","unspecified");
  return join(t("Тип · ","Type · ")+(scope.type || missing),t("Площадка · ","Site · ")+(scope.site || missing),
    scope.material ? t("Материал · ","Item · ")+scope.material : scope.description || "",
    scope.customer!==undefined ? t("Клиент · ","Customer · ")+(scope.customer || missing) : "");
}
function feedback(text="",state="") {
  el("feedback").dataset.state=state;
  el("feedback").textContent=text;
}
async function api(path,body) {
  const response=await fetch("/api/jarvis/learning"+path,{cache:"no-store",signal:AbortSignal.timeout(30000),
    ...(body && {method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)})});
  const result=await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || t("Не удалось загрузить данные.","Could not load data.")),{status:response.status});
  return result;
}
function disable() {
  review.close();el("dashboard").hidden=true;el("disabled").hidden=false;
  feedback();
}
async function perform(run) {
  if (busy) return;
  busy=true;el("reload").disabled=true;el("dashboard").inert=true;
  el("decision").inert=true;el("decision-error").hidden=true;
  feedback(t("Проверяю данные…","Checking data…"));
  try { await run(); }
  catch (error) {
    if (error.status===403) {disable();return;}
    const msg=error.status===409 ?
      t("Данные изменились. Скопируй правки, обнови страницу и проверь источники ещё раз.",
        "Data changed. Copy your edits, refresh this page and check the sources again.") :
      error.status ? error.message : t("Сервер не ответил. Проверь историю перед повтором.",
        "No response. Check the history before retrying.");
    if (review.open) {
      feedback();
      el("decision-error").textContent=msg;el("decision-error").hidden=false;
    } else {
      feedback(msg);el("feedback").scrollIntoView({block:"nearest"});
    }
    if (data) {row.value=selectedId();kind.value=baseline?.kind || kind.value;}
  }
  finally {
    busy=false;el("reload").disabled=false;el("dashboard").inert=false;el("decision").inert=false;
  }
}
function current() {
  return {kind:kind.value,original:el("original").value,text:el("correction").value,
    reason:el("reason").value,caseOnly:el("only").checked};
}
function dirty() {
  const values=current();
  return baseline && !form.hidden && ["original","text","reason","caseOnly"].some(k=>values[k]!==baseline[k]);
}
function safeToLeave() {
  return !dirty() || confirm(t("Отменить несохранённые изменения?","Discard unsaved changes?"));
}
window.addEventListener("beforeunload",event=>{
  if (!switchingLanguage && dirty()) {event.preventDefault();event.returnValue=true;}
});

function rowOptions() {
  const q=el("search").value.trim().toLowerCase();
  const matches=data.rows.filter(r=>[r.number,r.material,r.description,r.site].join(" ").toLowerCase().includes(q));
  row.replaceChildren(new Option(matches.length ? t("Выбери ECN","Choose an ECN") : t("Совпадений нет","No matches"),""));
  for (const r of data.rows) if (r.id===selectedId() || matches.includes(r)) {
    row.append(new Option(join(r.number,r.site,r.material || r.description).slice(0,105),r.id));
  }
  row.value=selectedId();
}
function setEditor(handoff) {
  const r=data.selected;
  const context=el("context"),guide=el("guide");
  context.replaceChildren();guide.replaceChildren();guide.hidden=true;
  form.hidden=!r;
  history.replaceState(null,"","/jarvis/learning"+(r ? "?"+new URLSearchParams({rowId:r.id,category:kind.value}) : ""));
  if (!r) {
    context.textContent=t("Выбери ECN, чтобы записать решение и посмотреть применимые рекомендации.",
      "Choose an ECN to record a decision and see matching guidance.");
    return;
  }
  context.append(ecnLink(r),node("small",join(r.type,r.status,r.site,r.material,r.customer)),node("p",r.description));
  const saved=selectedCorrection();
  const advice=data.guidance.filter(a=>a.kind===kind.value);
  if (advice.length) {
    guide.hidden=false;
    guide.append(node("strong",t("Действующая рекомендация","Current guidance")));
    for (const item of advice) guide.append(node("p",item.text,"text"));
  }
  const warning=el("warning");
  warning.hidden=!saved;
  if (saved) warning.textContent=join("v"+saved.version,date(saved.at),saved.stale ?
    t("Данные изменились. Проверь исходное значение и сохрани поправку заново.",
      "The source changed. Verify the original value and save the correction again.") :
    t("Сохранение заменит поправку для этой категории.","Saving will replace the correction in this category."));
  el("original").value=(saved && !saved.stale ? saved.original : r.originals[kind.value]) || "";
  el("correction").value=saved?.text ?? r.suggestions?.[kind.value] ?? "";
  el("reason").value=saved?.reason ?? r.reasons?.[kind.value] ?? "";
  el("only").checked=Boolean(saved?.caseOnly);
  el("save").textContent=saved ? t("Обновить поправку","Update correction") : t("Сохранить поправку","Save correction");
  baseline=current();
  if (handoff && !saved) {
    if (handoff.original) el("original").value=handoff.original.slice(0,1800);
    if (handoff.text) el("correction").value=handoff.text.slice(0,1800);
  }
  const examples=el("examples");
  examples.replaceChildren();
  el("reuse").open=false;
  const unique=new Set();
  for (const c of data.corrections) {
    if (c.rowId===r.id || c.missing || c.stale || c.caseOnly || c.kind!==kind.value || unique.has(c.text)) continue;
    if (c.scope.site!==r.site || c.scope.type!==r.type || c.scope.material!==r.material ||
      (!r.material && c.scope.description!==r.description) || (kind.value==="notification" && c.scope.customer!==r.customer)) continue;
    unique.add(c.text);
    examples.append(button(join("ECN "+c.number,c.text),()=>{
      const field=el("correction");
      if (field.value.trim() && !confirm(t("Заменить текст поправки?","Replace the corrected text?"))) return;
      field.value=c.text;field.focus();
    }));
  }
  el("reuse").hidden=!examples.children.length;
}

function evidence(item,card=false) {
  const section=node("article",null,card ? "card" : "case");
  const title=group("buttons",ecnLink(item),
    node("small",join("v"+item.version,date(item.at))));
  if (item.stale) title.append(pill(states.stale,"stale"));
  if (item.caseOnly) title.append(pill(t("Разовая","One-off")));
  if (card) section.append(node("h3",categories[item.kind]));
  section.append(title);
  if (item.original) section.append(node("small",t("Исходный вариант · ","Original · ")+item.original,"text"));
  section.append(node("p",item.text,"statement"),node("p",item.reason,"reason"));
  const controls=group("buttons");
  if (!missingSource(item)) controls.append(button(t("Редактировать","Edit"),()=>openEditor(item.rowId,item.kind)));
  controls.append(button(verbs.withdraw,()=>decide("withdraw",item),"danger"));
  section.append(controls);
  return section;
}
function ruleCard(rule) {
  const card=node("article",null,"card");
  card.append(group("queue-heading",node("h3",categories[rule.kind]),pill(states[rule.status],rule.status)),
    node("p",scopeText(rule.scope),"muted"));
  const blocked=rule.status==="conflict" || rule.status==="stale";
  if (blocked) {
    const msg=rule.status==="conflict" ?
      t("Решения различаются. Сверь примеры и исправь ошибку или отметь исключение как разовое.",
        "The decisions differ. Review the examples, fix mistakes or mark exceptions as one-off.") :
      t("Проверь изменившиеся источники. Для публикации нужны две актуальные поправки по разным ECN.",
        "Review the changed sources. Publishing requires two current corrections from different ECNs.");
    card.append(node("p",msg,"hint"));
  } else card.append(node("p",rule.text,"statement"));
  if (rule.reason) card.append(node("p",rule.reason,"reason"));
  card.append(node("small",join(rule.version && "v"+rule.version,date(rule.at))));
  const sources=node("details");
  sources.open=blocked;
  sources.append(node("summary",t("Примеры ECN","ECN examples")+" ("+rule.sources.length+")"));
  for (const c of rule.sources) sources.append(evidence(c));
  if (rule.sources.length) card.append(sources);
  const controls=group("buttons");
  if (["candidate","revoked","rejected"].includes(rule.status)) {
    controls.append(button(t("Проверить и опубликовать","Review and publish"),()=>decide("publish",rule),"primary"));
  }
  if (rule.status==="candidate") controls.append(button(verbs.reject,()=>decide("reject",rule)));
  if (rule.active) controls.append(button(verbs.revoke,()=>decide("revoke",rule),"danger"));
  if (controls.children.length) card.append(controls);
  return card;
}
function historyCard(event) {
  const item=node("article",null,"history");
  item.append(group("queue-heading",pill(actions[event.action],event.action),node("strong",categories[event.kind]),
    node("time",join(date(event.at),"v"+event.version))));
  if (event.number) item.append(ecnLink(event));
  if (event.scope) item.append(node("small",scopeText(event.scope)));
  if (event.original) item.append(node("small",t("Исходный вариант · ","Original · ")+event.original,"text"));
  if (event.text) item.append(node("p",event.text,"statement"));
  if (event.reason) item.append(node("p",event.reason,"reason"));
  if (event.sources?.length) {
    const links=group("buttons");
    for (const source of event.sources) links.append(ecnLink(source),node("small","v"+source.version));
    item.append(links);
  }
  return item;
}
function emptyState() {
  const empty=node("div",null,"empty");
  const title={
    review:t("Пока нет предложений для проверки","No suggestions to review yet"),
    active:t("Пока нет опубликованных рекомендаций","No published guidance yet"),
    cases:t("Пока нет сохранённых поправок","No saved corrections yet"),
    history:t("Здесь появятся решения и их версии","Decisions and versions will appear here"),
  };
  empty.append(node("h3",el("filter").value ? t("В этой категории записей нет","No entries in this category") : title[tab]));
  if (tab==="review" || tab==="cases") {
    const how=node("ol");
    how.append(
      node("li",t("Выбери ECN и категорию. Сохрани исправленный вариант и причину.",
        "Choose an ECN and a category. Save the corrected decision and your reason.")),
      node("li",t("Повтори решение для другой ECN с тем же типом, площадкой и материалом. Используй ту же формулировку.",
        "For another ECN with the same type, site and item, use the same wording if the same decision applies.")),
      node("li",t("Проверь оба примера. Только после публикации другие ECN получат рекомендацию.",
        "Review both examples. Other matching ECNs receive guidance only after publication.")));
    empty.append(how,node("p",t("Без номера материала учитывается полное описание изменения. Для уведомлений также должен совпадать клиент.",
      "If there is no item number, the full change description must match. Notification rules also require the same customer.")));
  } else if (tab==="active") empty.append(node("p",t(
    "Подтверждённые рекомендации видны при работе с подходящими ECN. Записи в Smartsheet и SAP не меняются.",
    "Reviewed guidance appears on matching ECNs. No changes are made to Smartsheet or SAP.")));
  return empty;
}
function register() {
  const groups={
    review:data.rules.filter(r=>["candidate","stale","conflict"].includes(r.status)),
    active:data.rules.filter(r=>r.status==="published"),
    cases:data.corrections,
    history:[...data.rules.filter(r=>["rejected","revoked"].includes(r.status)),...data.history],
  };
  const labels={review:t("Проверка предложений","Review suggestions"),active:t("Действующие рекомендации","Published guidance"),
    cases:t("Поправки по ECN","ECN corrections"),history:t("Прошлые решения","Past decisions")};
  el("list-title").textContent=labels[tab];
  const keys=Object.keys(groups);
  const filtered=part=>groups[part].filter(item=>!el("filter").value || el("filter").value===item.kind);
  el("tabs").replaceChildren(...keys.map(key=>{
    const choice=button(tabs[key],()=>{tab=key;register();});
    choice.setAttribute("aria-current",String(tab===key));
    choice.append(node("span",filtered(key).length));
    return choice;
  }));
  const records=filtered(tab);
  const box=el("results");box.replaceChildren();
  if (!records.length) box.append(emptyState());
  else for (const record of records) {
    if (tab==="cases") box.append(evidence(record,true));
    else if (record.action) box.append(historyCard(record));
    else box.append(ruleCard(record));
  }
}
function decide(action,item) {
  if (!safeToLeave()) return;
  decision={action,item};
  const publishing=action==="publish", withdrawing=action==="withdraw";
  const prompts={
    withdraw:t("Эта поправка перестанет участвовать в обучении. Проверь связанные правила.",
      "This correction will stop contributing to learning. Review any related rules."),
    publish:t("На совпадающих ECN появится рекомендация. Она не меняет получателей и ничего не отправляет.",
      "Matching ECNs will show this guidance. It neither changes recipients nor sends messages."),
    reject:t("Предложение останется в истории. Его можно будет пересмотреть.",
      "The suggestion will stay in history for future review."),
    revoke:t("Рекомендация перестанет показываться в подходящих ECN. Примеры сохранятся.",
      "This guidance will stop appearing on matching ECNs. The evidence will remain available."),
  };
  el("review-title").textContent=join(verbs[action],categories[item.kind]);
  el("review-caption").textContent=prompts[action];
  const target=action==="revoke" && item.publication || item;
  el("review-target").textContent=withdrawing ? sourceLabel(item) :
    join(scopeText(item.scope),target.sources.map(sourceLabel).join(", "));
  el("final").hidden=!publishing;
  el("final-text").value=publishing ? item.text : "";
  el("final-text").required=publishing;
  el("review-text").hidden=publishing;
  el("review-text").textContent=target.text;
  el("memo").hidden=withdrawing;
  el("memo-text").value="";
  el("decision-error").hidden=true;
  el("confirm").textContent=verbs[action];
  review.showModal();
}
async function read(id,category,initial=false) {
  let result;
  try {result=await api(id ? "?rowId="+encodeURIComponent(id) : "");}
  catch (error) {
    if (!id || ![400,404].includes(error.status)) throw error;
    result=await api();
  }
  if (!result.enabled) {disable();return;}
  data=result;el("dashboard").hidden=false;el("disabled").hidden=true;
  el("search").value="";
  if (category) kind.value=category;
  rowOptions();setEditor(initial ? await seed : null);register();
  feedback(id && !selectedId() ? t("Эта ECN уже недоступна. Выбери другую заявку.","This ECN is unavailable. Choose another request.") : "");
}
function openEditor(id,category) {
  if (safeToLeave()) void perform(async()=>{
    await read(id,category);
    el("editor").scrollIntoView({block:"start"});
  });
}
async function save(action,payload) {
  const id=selectedId();
  await api("/"+action,{revision:data.revision,...payload});
  review.close();
  baseline=current();
  el("filter").value="";
  tab=({publish:"active",revoke:"history",reject:"history",correct:"review",withdraw:"cases"})[action];
  try {
    await read(id);
    if (!el("dashboard").hidden) {
      feedback(actions[action],"ok");
      el("feedback").scrollIntoView({block:"nearest"});
    }
  } catch {
    el("dashboard").hidden=true;
    feedback(actions[action]+t(". Обнови страницу, чтобы получить текущие данные.",". Refresh to get current data."));
  }
}
el("reload").onclick=()=>{if (safeToLeave()) void perform(()=>read(selectedId()));};
el("search").oninput=rowOptions;
row.onchange=()=>{
  const id=row.value;
  if (safeToLeave()) void perform(()=>read(id));
  else row.value=selectedId();
};
kind.onchange=()=>{
  if (safeToLeave()) setEditor();
  else kind.value=baseline.kind;
};
el("filter").onchange=register;
el("undo").onclick=()=>{if (safeToLeave()) setEditor();};
form.onsubmit=event=>{
  event.preventDefault();
  void perform(()=>save("correct",{...current(),rowId:selectedId(),basis:data.selected.basis}));
};
el("cancel").onclick=()=>review.close();
review.oncancel=event=>{if (busy) event.preventDefault();};
el("decision").onsubmit=event=>{
  event.preventDefault();
  const {action,item}=decision;
  const input={id:item.id};
  if (action!=="withdraw") Object.assign(input,{basis:item.basis,reason:el("memo-text").value});
  if (action==="publish") input.text=el("final-text").value;
  void perform(()=>save(action,input));
};
void perform(()=>read(initialId,null,true));
