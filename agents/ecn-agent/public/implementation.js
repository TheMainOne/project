import { t, language, locale, calendarDate } from "./i18n.js";

const el=id=>document.getElementById(id);
const fmt=n=>n.toLocaleString(locale);
const ratio=(n,total)=>fmt(n)+" / "+fmt(total);
const when=value=>!value ? "" : /^\d{4}-\d{2}-\d{2}$/.test(value) ? calendarDate(value) :
  new Date(value).toLocaleString(locale,{dateStyle:"medium",timeStyle:"short"});
function node(tag,text,css) {
  const n=document.createElement(tag);
  if (text!=null) n.textContent=text;
  if (css) n.className=css;
  return n;
}
function box(css,...children) {
  const d=node("div",null,css);
  d.append(...children);
  return d;
}
function button(text,click,css) {
  const b=node("button",text,css);
  b.type="button"; b.onclick=click;
  return b;
}
function link(label,href) {
  const a=node("a",label);
  a.href=href;
  return a;
}
function input(elem,title) {
  elem.setAttribute("aria-label",title);
  elem.placeholder=title;
}
function options(select,label,items) {
  const current=select.value;
  select.setAttribute("aria-label",label);
  select.replaceChildren(new Option(label,""),...Object.entries(items).map(([v,s])=>new Option(s,v)));
  if (Object.hasOwn(items,current)) select.value=current;
}
const muted=text=>node("p",text,"muted");
const empty=text=>node("p",text,"empty");
const badge=(css,text)=>node("span",text,"badge "+css);
const names={
  purchasing:"Purchasing Review",planning:"Planning Review",pricing:"Pricing Review",
  purchasingPlanning:t("Purchasing / Planning · общая отметка","Purchasing / Planning · shared flag"),
  customerNotification:t("Уведомление клиента","Customer notification"),
  drawings:t("Чертежи","Drawings"),costRoll:"Cost Roll",
  packagingSpec:t("Спецификация упаковки","Packaging specification"),sap:t("Действия в SAP","SAP actions"),
};
const states={
  required:t("Требуется","Required"),
  requested:t("Запрошено","Requested"),pending:t("Ожидается","Pending"),
  completed:t("Выполнено","Completed"),notRequired:t("Не требуется","Not required"),
  unclear:t("Нужно уточнить","Unclear"),unknown:t("Нет сведений","No evidence"),
  recommended:t("Проверить","Review suggested"),conflict:t("Противоречие","Conflict"),
};
const sources={
  note:"Comment/Updates",discussion:t("Обсуждение","Discussion"),
  description:t("Описание","Description"),field:t("Поле ECN","ECN field"),
};
const statuses={
  review:t("На проверке и пересмотре","For review or revisit"),
  pending:t("На проверке","For review"),approved:t("Утверждено","Approved"),
  rejected:t("Отклонено","Rejected"),revoked:t("Отозвано","Revoked"),
  stale:t("Пересмотреть","Revisit"),manual:t("Только примеры","Examples only"),
};
const levels={
  strong:t("Устойчивая практика","Strong evidence"),
  limited:t("Данных мало или они неполные","Limited evidence"),
  exceptions:t("Есть исключения","Exceptions"),
  manual:t("Для ручного разбора","Manual review"),
};
const combined="Planning + Purchasing";
const reviewable=p=>p.eligible && ["pending","stale"].includes(p.status);
const departmental=p=>["planning","purchasing"].includes(p.action);
const strengthBadge=p=>badge(p.reliability.level,levels[p.reliability.level]);
const decisions={approve:t("Утвердить подсказку","Approve suggestion"),reject:t("Отклонить","Reject"),revoke:t("Отозвать","Revoke")};
const effects={
  approve:t("В похожих заявках с одной темой JARVIS предложит проверить это действие. Согласующие и статус ECN не изменятся. Сообщений не будет.",
    "JARVIS will suggest checking this action on matching single-topic requests. ECN status and approvers stay unchanged. No messages will be sent."),
  reject:t("JARVIS сохранит причину отклонения. Новая подсказка не появится в активных ECN.",
    "JARVIS will record your reason and keep this suggestion out of active ECNs."),
  revoke:t("JARVIS перестанет применять эту подсказку. История решения сохранится.",
    "JARVIS will stop applying this suggestion and keep the decision history."),
};
const phases={
  backtest:t("Проверяю прогнозы по закрытым ECN","Testing predictions on closed ECNs"),
  rows:t("Читаю ECN Archive","Reading ECN Archive"),discussions:t("Читаю обсуждения и ответы","Reading conversations and replies"),
  analysis:t("Сопоставляю действия и отметки","Comparing actions and review flags"),saving:t("Сохраняю результаты","Saving results"),
};
const title=t("Дополнительные действия","Implementation Intelligence");
const copy={
  rules:t("Правила согласования","Approval Rules Center"),archive:t("Архив ECN","ECN Archive"),
  sheet:t("Лист ECN","ECN sheet"),eyebrow:"Intelligent Learning 4.0",title,
  "coverage-title":t("Какие данные учтены","Data coverage"),
  filtered:t("Выбери запись из отфильтрованного списка.","Select an entry in the filtered list."),
  refresh:t("Обновить","Refresh"),scan:t("Изучить архив и обсуждения","Analyze archive and discussions"),
  back:t("↑ К списку","↑ Back to list"),cancel:t("Отмена","Cancel"),
  "reason-label":t("Причина решения","Decision rationale"),
  "next-label":t("После сохранения открыть следующее предложение","Open the next suggestion after saving"),
};
for (const [id,value] of Object.entries(copy)) el(id).textContent=value;
document.title="JARVIS · "+title;
options(el("action"),t("Все действия","All actions"),{departments:combined,...names});
options(el("strength"),t("Надёжность данных","Evidence strength"),levels);
options(el("status"),t("Все статусы","All statuses"),statuses);

const initial=new URLSearchParams(location.search);
let rowId=initial.get("rowId") || initial.get("row"), key=initial.get("key");
let active=!!rowId,data,detail,busy=false,choice,focusAfter;
const heading=p=>p.title[language];
const actionName=p=>names[p.action] || p.action;
const stateOf=p=>p.status==="pending" && !p.eligible ? "manual" : p.status;
const stateBadge=p=>badge(stateOf(p),statuses[stateOf(p)]);
const allSites=t("Все площадки","All sites");
const scope=p=>[p.type,p.site || allSites,p.mixed ? t("Несколько тем","Mixed topics") : t("Одна тема","Single topic")].join(" · ");
const dialog=el("decision");
function message(value="",problem=false) {
  el("notice").classList.toggle("problem",problem);
  el("notice").textContent=value;
}
async function api(path="",body) {
  const response=await fetch("/api/jarvis/implementation"+path,{
    cache:"no-store",signal:AbortSignal.timeout(path==="/scan" ? 16*60000 : 45000),
    ...(body && {method:"POST",headers:{"X-ECN-UI":"1","Content-Type":"application/json"},body:JSON.stringify(body)}),
  });
  const result=await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || "HTTP "+response.status),{status:response.status});
  return result;
}
async function work(job) {
  if (busy) return;
  busy=true;
  message();
  el("error").textContent="";
  el("desk").inert=true;
  for (const id of ["scan","refresh","submit","cancel","reason"]) el(id).disabled=true;
  try { await job(); }
  catch (e) {
    const problem=e.name==="TimeoutError" ? t("Время ожидания истекло. Обнови данные перед повтором.","Request timed out. Refresh before retrying.") : e.message;
    if (dialog.open) el("error").textContent=problem;
    else {
      message(problem,true);
      el("notice").scrollIntoView({block:"nearest"});
    }
  } finally {
    busy=false;
    el("desk").inert=false;
    el("progress").hidden=true;
    for (const id of ["refresh","submit","cancel","reason"]) el(id).disabled=false;
    el("scan").disabled=!data;
    if (focusAfter) {focusPanel(focusAfter);focusAfter=null;}
  }
}
function progress({phase,current,total}) {
  el("progress").hidden=false;
  el("phase").textContent=phases[phase] || t("Изучаю архив…","Analyzing archive…");
  el("amount").textContent=total ? ratio(current,total) : "";
  if (total) {el("bar").max=total;el("bar").value=current;}
  else el("bar").removeAttribute("value");
}
// A refresh during an existing scan resumes its progress without starting another scan.
async function monitor(start) {
  progress({});
  let done=false;
  const scan=start && api("/scan",{token:data.token}).finally(()=>{done=true;});
  const poll=async()=>{
    while (!done) {
      await new Promise(resolve=>setTimeout(resolve,1800));
      if (done) break;
      try {
        const next=await api("/progress");
        if (done) break;
        if (next.busy) progress(next);
        else if (!start) break;
      } catch (e) { if (!start) throw e; }
    }
  };
  if (start) {void poll();return scan;}
  else await poll();
}
function metric(value,label,note) {
  return box("metric",node("span",label),node("strong",fmt(value)),node("small",note));
}
function summary() {
  el("desk").hidden=false;
  el("coverage").hidden=el("stats").hidden=!data.ready;
  el("guide").hidden=data.ready;
  el("snapshot").textContent=data.ready ? "ECN Archive · v"+data.version+" · "+when(data.at) : "";
  if (data.ready) {
    const a=data.totals;
    el("stats").replaceChildren(
      metric(a.valid,t("ECN в анализе","ECNs analyzed"),t("Закрытых","Closed")+" · "+fmt(a.closed)),
      metric(a.comments,t("Комментариев в закрытых ECN","Comments on closed ECNs"),t("Обсуждений","Discussions")+" · "+fmt(a.threads)),
      metric(a.withActions,t("ECN с действиями","ECNs with actions"),t("ECN с Comment/Updates","ECNs with Comment/Updates")+" · "+fmt(a.notes)),
      metric(data.proposals.filter(p=>p.status==="approved").length,t("Утверждено подсказок","Approved suggestions"),
        t("На проверке","For review")+" · "+fmt(data.proposals.filter(p=>stateOf(p)==="pending").length)),
    );
    const fields=[
      [t("Строк в архиве","Archive rows"),a.raw],
      [t("Всего обсуждений","All threads"),a.totalThreads],
      [t("Всего комментариев","All comments"),a.totalComments],
      [t("Закрытые ECN с комментариями","Closed ECNs with comments"),a.rowsWithComments],
      [t("Исключено строк с повторяющимися номерами","Duplicate-number rows excluded"),a.duplicates],
      [t("ECN с несколькими темами","Mixed-topic ECNs"),a.mixed],
    ];
    el("coverage-counts").replaceChildren(...fields.filter(([,n])=>n!=null).map(([name,n])=>node("small",name+" · "+fmt(n))));
  } else {
    el("guide").textContent=data.refreshRequired
      ? t("База знаний изменилась. Повтори анализ архива, чтобы сверить предложения.","Knowledge has changed. Analyze the archive again to check the suggestions.")
      : t("Нажми «Изучить архив и обсуждения». JARVIS сопоставит переписку, журнал строки и отметки проверок в закрытых ECN. Подсказки начнут действовать после твоего подтверждения.",
        "Select Analyze archive and discussions. JARVIS will compare conversations, row updates and review flags on closed ECNs. Suggestions require your approval.");
  }
  el("proposals").textContent=t("Подсказки из архива","Archive suggestions")+" · "+fmt(data.proposals.length);
  el("active").textContent=t("Активные ECN","Active ECNs")+" · "+fmt(data.rows.length);
  const sites=[...new Set(data.proposals.map(p=>p.site).filter(Boolean))].sort();
  options(el("site"),t("По площадке","Site filter"),{"*":allSites,...Object.fromEntries(sites.map(s=>[s,s]))});
}
function saveView() {
  const params=new URLSearchParams();
  if (active && rowId) params.set("rowId",rowId);
  if (!active && key) params.set("key",key);
  history.replaceState(null,"",location.pathname+(params.size ? "?"+params : ""));
}
function focusPanel(id) {
  if (busy) {focusAfter=id;return;}
  el(id).focus({preventScroll:true});
  el(id).scrollIntoView({block:"start"});
}
function focusDetail() {
  if (matchMedia("(max-width:820px)").matches || el("detail").getBoundingClientRect().top<0) focusPanel("detail");
}
function clearFilters() {
  for (const id of ["find","action","site","status","strength"]) el(id).value="";
}
function shortcuts() {
  const container=el("shortcuts");
  container.hidden=active || !data.ready;
  if (container.hidden) return;
  const pending=data.proposals.filter(reviewable);
  const views=[
    [t("Все предложения","All suggestions"),{},data.proposals.length],
    [t("К рассмотрению","Awaiting review"),{status:"review"},pending.length],
    [t("Приоритетные","Strong candidates"),{status:"review",strength:"strong"},pending.filter(p=>p.reliability.level==="strong").length],
    [combined,{status:"review",action:"departments"},pending.filter(departmental).length],
    [t("С исключениями","With exceptions"),{status:"review",strength:"exceptions"},pending.filter(p=>p.reliability.exceptions).length],
  ];
  container.replaceChildren(...views.map(([title,filters,count])=>{
    const b=button(title+" · "+fmt(count),()=>work(async()=>{
      clearFilters();
      for (const [id,value] of Object.entries(filters)) el(id).value=value;
      el("list").scrollTop=0;
      const first=filtered()[0];
      if (first) await inspect(first.key);
      else list();
    }));
    b.disabled=count===0;
    b.setAttribute("aria-pressed",String(["action","strength","site","status","find"].every(id=>el(id).value===(filters[id]||""))));
    return b;
  }));
}
function filtered() {
  const q=el("find").value.trim().toLowerCase();
  if (active) return data.rows.filter(r=>[r.number,r.status].join(" ").toLowerCase().includes(q));
  const action=el("action").value, site=el("site").value, status=el("status").value, strength=el("strength").value;
  return data.proposals.filter(p=>(!action || (action==="departments" ? departmental(p) : p.action===action)) &&
    (!site || (p.site || "*")===site) && (!strength || p.reliability.level===strength) &&
    (!status || (status==="review" ? reviewable(p) : stateOf(p)===status)) &&
    [p.title.en,p.title.ru,p.topic,actionName(p),scope(p)].join(" ").toLowerCase().includes(q));
}
function list(scroll=false) {
  shortcuts();
  const items=filtered();
  el("count").textContent=ratio(items.length,active ? data.rows.length : data.proposals.length);
  const fragment=document.createDocumentFragment();
  for (const p of items) {
    const b=button("",()=>work(async()=>{
      if (active) await load(p.id);
      else await inspect(p.key);
      focusDetail();
    }),"item");
    if (active) {
      b.append(node("strong",p.number),node("small",p.status));
      b.setAttribute("aria-current",String(rowId===p.id));
    } else {
      b.append(node("strong",actionName(p)),node("span",heading(p)),node("small",scope(p)),
        box("line",stateBadge(p),node("small",ratio(p.support,p.total)+" ECN")));
      if (p.eligible) b.append(strengthBadge(p));
      b.setAttribute("aria-current",String(key===p.key));
    }
    b.dataset.id=active ? p.id : p.key;
    fragment.append(b);
  }
  if (!items.length) {
    const exists=active ? data.rows.length : data.proposals.length;
    fragment.append(empty(exists ? t("Нет совпадений","No matches") : active ? t("Активных ECN нет","No active ECNs") : t("Пока нет предложений","No suggestions yet")));
    if (exists) fragment.append(button(t("Сбросить фильтры","Clear filters"),()=>{clearFilters();list(true);},"reset"));
  }
  const container=el("list");
  container.replaceChildren(fragment);
  const current=container.querySelector('[aria-current="true"]');
  // Never leave an actionable decision form for an entry excluded by a new filter.
  const excluded=!current && !!(active ? rowId : key);
  el("filtered").hidden=!excluded;
  el("content").hidden=excluded;
  if (scroll && current) {
    const bounds=container.getBoundingClientRect(), target=current.getBoundingClientRect();
    if (target.top<bounds.top || target.bottom>bounds.bottom) container.scrollTop+=target.top-bounds.top-8;
  }
}
function navigation() {
  el("proposals").setAttribute("aria-pressed",String(!active));
  el("active").setAttribute("aria-pressed",String(active));
  el("heading").textContent=active ? t("Заявки","Requests") : t("Темы и действия","Topics and actions");
  el("filters").hidden=active;
  input(el("find"),active ? t("Номер ECN или статус","ECN number or status") : t("Тема или действие","Topic or action"));
}
async function load(requested=rowId) {
  const request=async()=>{
    if (!requested) return api();
    try {return await api("?rowId="+encodeURIComponent(requested));}
    catch (e) {
      if (e.status!==404) throw e;
      return {...await api(),selected:null};
    }
  };
  let next=await request();
  if (next.busy) {
    await monitor(false);
    next=await request();
  }
  data=next;
  data.rows ??=[];
  data.proposals ??=[];
  rowId=data.selected?.id;
  if (active && requested && requested!==rowId) message(t("Этой ECN больше нет в активном списке.","The selected ECN is no longer active."),true);
  summary();
  await showView();
}
async function showView() {
  navigation();
  if (active) {
    list(true);
    card(data.selected);
    saveView();
    return;
  }
  const selected=key ? data.proposals.find(p=>p.key===key) : filtered()[0] || data.proposals[0];
  el("content").replaceChildren();
  list(true);
  if (selected) await inspect(selected.key);
  else if (key && data.proposals.length) {
    key=null;
    list();
    el("content").append(box("panel",empty(t("Это предложение больше недоступно. Выбери другое в списке.",
      "This suggestion is no longer available. Choose another from the list."))));
    saveView();
  }
  else {
    key=null;
    list();
    el("content").append(box("panel",node("h2",t("Что попадёт в подсказки","How suggestions work")),
      muted(t("Проверь, как часто встречалось действие, и открой примеры. Отсутствие отметки не доказывает, что действие можно пропустить.",
        "Check how often an action appears and open individual examples. A missing flag does not establish that an action can be skipped."))));
    saveView();
  }
}
async function inspect(id,{filter="all",query="",page=0}={},move=false) {
  const result=await api("/inspect",{token:data.token,key:id,filter,query,page});
  key=id;
  detail={...result,filter,query};
  proposalPanel();
  list(!move);
  saveView();
  if (move) focusPanel("evidence");
}
function timeline(entries,focus) {
  const timeline=node("ol",null,"timeline");
  for (const entry of entries) {
    const item=node("li",null,entry.action===focus ? "relevant" : "");
    item.append(box("buttons",node("strong",actionName(entry)),badge(entry.state,states[entry.state])),
      node("small",sources[entry.source]+" · "+(when(entry.at) || t("Дата не указана","Undated"))),
      node("blockquote",entry.quote));
    timeline.append(item);
  }
  return timeline;
}
function breakdown(p) {
  const r=p.reliability, limits=data.reliabilityCriteria;
  const area=box("assessment",box("line",strengthBadge(p),
    node("small",t("Надёжность данных архива","Archive evidence strength"))));
  const counts=box("breakdown");
  for (const [filter,title,value] of [
    ["completed",states.completed,p.completed],
    ["requested",t("Только запрос или ожидание","Request or pending only"),p.requested],
    ["written",t("Есть комментарий или запись","Discussion or update"),r.written],
    ["unknown",states.unknown,p.unknown],
  ]) {
    const b=button("",()=>work(()=>inspect(p.key,{filter},true)));
    b.append(node("strong",fmt(value)),node("span",title));
    b.disabled=!value;
    b.dataset.scope=filter;
    counts.append(b);
  }
  area.append(counts);
  if (r.exceptions) {
    const view=button(t("Проверить исключения","Review exceptions")+" · "+fmt(r.exceptions),
      ()=>work(()=>inspect(p.key,{filter:"exceptions"},true)),"review-exceptions");
    area.append(box("callout warning line",node("span",states.notRequired+" · "+fmt(p.notRequired)+"   /   "+
      t("Противоречия","Conflicts")+" · "+fmt(p.conflicts)),view));
  }
  const criteria=node("details",null,"criteria");
  criteria.append(node("summary",t("Как рассчитан приоритет","How priority works")));
  const items=[
    ["sample",t("Закрытые ECN","Closed ECNs"),fmt(p.total),fmt(limits.minimum)],
    ["support",t("Запрос или выполнение","Request or completion"),ratio(p.support,p.total),limits.support+"%"],
    ["completed",t("Выполнение","Completion"),ratio(p.completed,p.total),limits.completed+"%"],
    ["written",t("Есть подтверждающий комментарий или запись в Comment/Updates","Supporting discussion or row update"),
      ratio(r.written,p.support),limits.written+"%"],
  ];
  criteria.append(muted(t("Для высокого приоритета нужны все условия. Доля запросов и выполнений считается от всех ECN в выборке.",
    "High priority requires every condition. Request and completion rates use the entire sample.")));
  for (const [id,name,value,min] of items) {
    const met=!r.gaps.includes(id) && (id!=="written" || !!p.support);
    criteria.append(box("line",node("span",name),badge(met?"approved":"unclear",value+" · "+
      t("минимум ","min. ")+min)));
  }
  criteria.append(box("line",node("span",t("Без исключений, противоречий и неясных результатов",
    "No waivers, conflicting or unclear outcomes")),badge(r.exceptions+p.unclear ? "unclear" : "approved",
    fmt(r.exceptions+p.unclear)+" ECN")));
  criteria.append(muted(t("Долю письменных подтверждений считаем среди ECN с запросом или выполнением. Рейтинг помогает выбрать порядок проверки. Он не гарантирует применимость правила к конкретной ECN.",
    "Written support is measured among ECNs with a request or completion. Ranking helps prioritize review. Check applicability to each ECN.")));
  area.append(criteria);
  return area;
}
function proposalPanel() {
  const p=detail.proposal;
  const summary=box("panel overview",box("line",node("span",scope(p),"muted"),stateBadge(p)),
    node("h2",actionName(p)),node("p",heading(p),"subject"));
  const ratioText=ratio(p.support,p.total);
  const counts=box("counts",node("strong",ratioText+" ECN"),
    node("span",t("Действие запросили или выполнили","Requested or completed")));
  const progress=node("progress");
  progress.max=p.total;progress.value=p.support;
  progress.setAttribute("aria-label",ratioText+" ECN");
  summary.append(counts,progress,breakdown(p));
  if (!p.eligible) {
    const caution=p.action==="purchasingPlanning" ? t("По общей отметке нельзя определить, какой отдел проверил ECN.",
      "The shared flag does not identify the department that reviewed this ECN.") :
      p.mixed ? t("В этих ECN несколько изменений. Каждую заявку нужно рассматривать отдельно.",
        "These ECNs combine multiple changes. Review each request individually.") :
      p.support<3 ? t("Для подсказки нужны хотя бы три разные ECN с запросом или выполнением действия.",
        "Suggestions need at least three distinct ECNs with a request or completion.") :
      t("Эта тема требует ручной проверки.","This topic requires manual review.");
    summary.append(muted(caution));
  } else if (p.status==="approved") summary.append(node("p",p.reason,"callout"));
  else summary.append(muted(effects.approve));
  const tools=box("buttons choices");
  if (p.status==="approved") tools.append(button(decisions.revoke,()=>edit("revoke"),"danger"));
  else {
    if (p.eligible) tools.append(button(decisions.approve,()=>edit("approve"),"primary"));
    if (p.status!=="rejected") tools.append(button(decisions.reject,()=>edit("reject")));
  }
  if (detail.history.length) {
    const log=node("details",null,"log");
    log.append(node("summary",t("История решений","Decision history")+" · "+fmt(detail.history.length)));
    for (const event of detail.history) log.append(box("history",box("buttons",
      badge(event.status,statuses[event.status]),node("time",when(event.at))),node("p",event.reason)));
    summary.append(log);
  }
  summary.append(tools);
  el("content").replaceChildren(summary,examples());
}
function examples() {
  const {proposal:p,examples,total,page,size,filter,query}=detail;
  const pane=box("panel");
  const h=node("h3",t("Примеры из архива","Archive examples"));
  h.id="evidence";h.tabIndex=-1;
  pane.append(box("line",h,node("small",fmt(total)+" ECN")));
  const search=node("input");
  search.type="search";search.maxLength=200;search.value=query;
  input(search,t("Номер ECN, площадка, описание или цитата","ECN number, site, description or quote"));
  const select=next=>work(()=>inspect(key,{filter,query,...next},true));
  const filters=box("example-filters"), sourceButtons=box("example-filters");
  const outcomes=[
    ["all",t("Все","All"),p.total],["support",t("Запрос или выполнение","Requested or completed"),p.support],
    ["completed",states.completed,p.completed],["requested",t("Запрошено или ожидается","Requested or pending"),p.requested],
    ["notRequired",states.notRequired,p.notRequired],["conflicts",t("Противоречия","Conflicts"),p.conflicts],
    ["unclear",states.unclear,p.unclear],["unknown",states.unknown,p.unknown],
  ];
  const bySource=[
    ["written",t("Обсуждения или журнал","Discussion or update")],
    ["discussion",sources.discussion],["note",sources.note],
    ["fieldOnly",t("Только поле","Field only")],["descriptionOnly",t("Только описание","Description only")],
  ];
  function filterButton(value,name,n) {
    const b=button(name+" · "+fmt(n),()=>select({filter:value,query:search.value.trim()}));
    b.dataset.filter=value;
    b.disabled=!n;
    b.setAttribute("aria-pressed",String(value===filter));
    return b;
  }
  if (p.reliability.exceptions) outcomes.push(["exceptions",t("Все исключения","All exceptions"),p.reliability.exceptions]);
  for (const [value,name,n] of outcomes) filters.append(filterButton(value,name,n));
  for (const [value,name] of bySource) sourceButtons.append(filterButton(value,name,p.reliability[value]));
  const form=node("form",null,"query");
  const submit=node("button",t("Найти","Search"));
  form.append(search,submit);
  if (query) form.append(button(t("Сбросить","Clear"),()=>select({query:""})));
  form.onsubmit=e=>{e.preventDefault();select({query:search.value.trim()});};
  pane.append(filters,node("strong",t("Где подтверждён запрос или результат","Sources supporting a request or completion"),"source-title"),
    sourceButtons,muted(t("Счётчики относятся ко всей выборке. Одна ECN может встречаться в обсуждениях и в журнале. В общем числе она учитывается один раз.",
    "Counts cover the full sample. One ECN can appear in both discussions and updates. It counts once in the total.")),form);
  for (const row of examples) {
    const record=node("details",null,"example");
    const title=node("summary");
    title.append(box("line",node("strong","ECN "+row.number+(row.site ? " · "+row.site : "")),badge(row.state,states[row.state])),
      node("span",row.description,"description"));
    record.append(title);
    if (/^https:\/\/app\.smartsheet\.com\/sheets\/[\w-]+\?rowId=\d+$/.test(row.link)) {
      const a=link(t("Открыть в Smartsheet ↗","Open in Smartsheet ↗"),row.link);
      a.target="_blank";a.rel="noopener noreferrer";record.append(a);
    }
    if (row.state==="unknown") record.append(muted(t("Не найдено сведений об этом действии. Уточни, требовалось ли оно.",
      "There is no evidence of this action. Check whether it was required.")));
    if (row.evidence.length) record.append(timeline(row.evidence,p.action));
    pane.append(record);
  }
  if (!examples.length) pane.append(empty(t("Нет подходящих примеров","No matching examples")));
  if (total>size) {
    const prev=button(t("Назад","Previous"),()=>select({page:page-1}));
    const next=button(t("Далее","Next"),()=>select({page:page+1}));
    prev.disabled=!page;next.disabled=(page+1)*size>=total;
    pane.append(box("buttons pages",prev,node("span",ratio(page+1,Math.ceil(total/size))),next));
  }
  return pane;
}
function card(row) {
  const content=el("content");
  if (!row) {
    content.replaceChildren(box("panel",empty(t("Выбери активную ECN для проверки действий.","Select an active ECN to check actions."))));
    return;
  }
  const path="?row="+encodeURIComponent(row.id);
  const head=box("panel overview",box("line",node("h2","ECN "+row.number),badge("",row.status)),
    node("strong",[heading(row),row.site].filter(Boolean).join(" · ")),node("p",row.description,"description"),
    box("buttons",link(t("Открыть ECN","Open ECN"),"/"+path)));
  if (row.checklistActive)
    head.querySelector(".buttons").append(link(t("Сопровождение ECN","Required actions"),
      "/jarvis?implementation="+encodeURIComponent(row.id)));
  if (row.checklistActive && row.implementationMonitorEnabled)
    head.querySelector(".buttons").append(link(t("Контроль исполнения","Implementation Monitor"),
      "/jarvis/implementation-monitor?rowId="+encodeURIComponent(row.id)));
  if (row.commentsAvailable===false) head.append(node("p",t("Обсуждения не загружены. Проверь переписку в Smartsheet.",
    "Discussions are unavailable. Check the conversation in Smartsheet."),"callout warning"));
  if (row.mixed) head.append(node("p",t("В заявке несколько изменений. Проверь каждое отдельно.",
    "This request combines several changes. Check each one separately."),"callout warning"));
  if (!row.commentsAvailable) head.append(node("p",t(
    "Обсуждения этой ECN не загружены. Подсказки по архиву приостановлены до синхронизации.",
    "Discussions for this ECN are unavailable. Archive suggestions are paused until the next successful sync."),"callout warning"));
  const pre=box("line",node("h3","Pre-Approval"));
  if (row.status.trim().toLowerCase()==="initial review") pre.append(link(t("К согласованию","Review approvers"),"/approvals"+path));
  head.append(box("stage",pre,muted(row.preApproval.join(", ") || t("Нет назначенных отделов","No departments assigned"))));
  const review=box("panel",node("h3",t("Проверка действий","Action review")),
    muted(t("Сверь отметки с первоисточником. Если сведений нет, проверь применимость действия по процедуре.",
      "Verify each result against the source. When evidence is missing, check the procedure for applicability.")));
  const order=["conflict","required","recommended","pending","requested","unclear","completed","notRequired","unknown"];
  for (const item of [...row.actions].sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state))) {
    const record=node("details",null,"signal"), title=node("summary");
    title.append(box("line",node("strong",actionName(item)),badge(item.state,states[item.state])));
    record.append(title,muted(item.reason));
    if (item.evidence.length) record.append(timeline(item.evidence,item.action));
    const p=item.proposal;
    if (p) {
      if (item.state==="unknown" && p.eligible && p.status==="pending") {
        title.append(node("small",t("В архиве · ","In the archive · ")+ratio(p.support,p.total)+
          t(" ECN · подсказка на проверке"," ECNs · suggestion under review")));
      }
      const open=link(t("Примеры из архива","Archive examples")+" · "+ratio(p.support,p.total),
        "?key="+encodeURIComponent(p.key));
      record.append(box("buttons",open,stateBadge(p),node("small",p.site || allSites)));
    }
    record.open=["required","recommended","conflict"].includes(item.state);
    review.append(record);
  }
  const closure=box("panel",node("h3",t("Перед закрытием","Before closure")),
    muted(row.closure==="check" ? t("Сверь выполнение работ, SAP и уведомление клиента перед закрытием ECN.",
      "Verify implementation, SAP work and customer notification before closing the ECN.") :
      t("Проверь статус, согласования и незавершённые действия.","Check status, approvals and outstanding actions.")));
  const links=box("buttons",link(t("Строка и обсуждения","Row and discussions"),"/"+path));
  if (row.sapEnabled) links.append(link(t("План SAP","SAP plan"),"/"+path+"&tab=sap"));
  closure.append(links);
  content.replaceChildren(head,review,closure);
}
function edit(action) {
  const p=detail.proposal;
  choice={key:p.key,token:data.token,action};
  el("decision-title").textContent=decisions[action];
  el("scope").replaceChildren(node("strong",actionName(p)),node("p",heading(p)),muted(scope(p)));
  el("scope").append(box("line",strengthBadge(p),node("span",ratio(p.support,p.total)+" ECN")));
  if (p.reliability.exceptions) el("scope").append(node("p",
    t("Исключений и противоречий · ","Waivers and conflicts · ")+fmt(p.reliability.exceptions),"callout warning"));
  el("next-choice").hidden=!nextSuggestion();
  el("consequence").textContent=effects[action];
  el("error").textContent="";
  el("reason").value="";
  el("submit").textContent=decisions[action];
  el("submit").className=action==="approve" ? "primary" : "danger";
  dialog.showModal();
  el("reason").focus();
}
function nextSuggestion() {
  const pending=filtered().filter(reviewable);
  const index=pending.findIndex(p=>p.key===key);
  if (index>=0 && pending.length>1) return pending[(index+1)%pending.length];
}
el("editor").onsubmit=e=>{
  e.preventDefault();
  const reason=el("reason").value.trim();
  if (!reason) {
    el("error").textContent=t("Укажи причину решения.","Enter the reason for your decision.");
    return;
  }
  work(async()=>{
    const next=el("advance").checked && nextSuggestion();
    await api("/decide",{...choice,reason});
    dialog.close();
    el("desk").hidden=true;
    if (next) key=next.key;
    else el("status").value="";
    await load();
    message(next ? t("Решение сохранено. Открыто следующее предложение.","Decision saved. Opened the next suggestion.") :
      t("Решение сохранено.","Decision saved."));
    if (next) focusDetail();
  });
};
el("cancel").onclick=()=>dialog.close();
dialog.oncancel=e=>{if (busy) e.preventDefault();};
el("refresh").onclick=()=>work(()=>load());
el("scan").onclick=()=>work(async()=>{
  const {unchanged}=await monitor(true);
  await load();
  message(unchanged ? t("Архив и обсуждения проверены. Результаты не изменились.","Archive and discussions checked. Results are unchanged.") :
    t("Анализ завершён. Проверь предложения.","Analysis complete. Review the suggestions."));
});
el("find").oninput=el("action").onchange=el("site").onchange=el("status").onchange=el("strength").onchange=()=>{
  list();el("list").scrollTop=0;
};
el("back").onclick=()=>focusPanel("heading");
for (const id of ["active","proposals"]) el(id).onclick=()=>work(async()=>{
  active=id==="active";
  clearFilters();
  await showView();
});
work(()=>load());
