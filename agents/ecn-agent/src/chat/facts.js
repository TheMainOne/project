import { t } from "../i18n.js";
import { localDay } from "../approval-monitor/clock.js";
import { clean, decision, declinedRow, trackedDepartments } from "../approval-monitor/tracking.js";
import { commentEntries } from "../comments.js";
import { isActiveRow } from "../store.js";

const rowUrl = row => "/?row="+encodeURIComponent(row.id);
const title = row => row.ecnNumber ? "ECN "+row.ecnNumber : t("Строка ","Row ")+(row.rowNumber || row.id);
const join = (...values) => values.filter(Boolean).join(" · ");
const dateOf = row => localDay(row.createdAt) || localDay(String(row.ecnNumber).replace(/^(\d{4})(\d{2})(\d{2})-\d+$/,"$1-$2-$3"));
const newest = (a,b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
const short = (value,max=160) => {
  const text=String(value || "").replace(/\s+/g," ").trim();
  return text.length>max ? text.slice(0,max-1)+"…" : text;
};
const description = row => short(row.description || row.itemDescription);
const departmentMatches = (query,item) => !query.department || clean(item.department)===clean(query.department);
const rowSummary = row => join(row.status,row.site,short(row.itemNumber,70),description(row));
const numbered = (items,format) => items.map((item,index)=>(index+1)+". "+format(item)).join("\n");

// The returned links only open existing views. Never return an operation,
// confirmation token, remote file URL or executable instruction to a client.
function result() {
  const sources=[], notices=[], drafts=[], ids=new Set();
  const options=[];
  let clipped=false;
  function source(label,url,detail) {
    if (sources.some(s=>s.url===url)) return;
    if (sources.length>=30) {clipped=true;return;}
    sources.push({label:short(label,120),url,...(detail ? {detail:short(detail)} : {})});
  }
  function rowSource(row,numberedItem=true) {
    ids.add(row.id);
    if (numberedItem) options.push({rowId:row.id,ecnNumber:row.ecnNumber});
    source(title(row),rowUrl(row),rowSummary(row));
  }
  function notice(text) {
    if (text && !notices.includes(text)) notices.push(text);
  }
  function answer(...lines) {
    let text=lines.filter(Boolean).join("\n");
    if (text.length>12000) {
      clipped=true;
      text=text.slice(0,11998);
      text=text.slice(0,text.lastIndexOf("\n")>0 ? text.lastIndexOf("\n") : text.length)+"…";
    }
    if (clipped) notice(t("Показана часть результатов. Уточни запрос.","Showing a subset of results. Narrow the request."));
    return {answer:text,sources,options,...(drafts.length ? {drafts} : {}),...(notices.length ? {notice:notices.join(" ")} : {}),
      ...(ids.size===1 ? {rowId:ids.values().next().value} : {})};
  }
  function list(items,format,limit=30) {
    if (items.length>limit) clipped=true;
    return numbered(items.slice(0,limit),format);
  }
  return {source,rowSource,notice,answer,list,drafts,options};
}

function approvalsReport({approvalMonitor},query,rows,out) {
  if (!approvalMonitor) {
    const note=t("Контроль согласований отключён.","Approval monitoring is disabled.");
    if (query.intent!=="pending" || query.department || query.minDays || query.overdue) return out.answer(note);
    const waiting=rows.filter(row=>clean(row.status)==="sent for approvals");
    return out.answer(note,"Sent for Approvals · "+waiting.length,out.list(waiting,row=>{
      out.rowSource(row);
      return join(title(row),rowSummary(row));
    }));
  }
  const report=approvalMonitor.overview();
  const reminders=query.intent==="reminders", min=query.minDays;
  const byId=new Map(rows.map(row=>[row.id,row]));
  const items=report.items.filter(i=>byId.has(i.rowId) && i.status==="pending" && departmentMatches(query,i) &&
    (min!=null ? (Number.isFinite(i.days) && i.days>=min) : !query.overdue || i.level>0));
  const scope=join(query.department,min!=null ? t("от "+min+" раб. дн.","at least "+min+" business days") :
    query.overdue ? t("по порогам мониторинга","monitor thresholds") : "");
  const link=t("Контроль согласований","Approval monitoring");
  if (!items.length) {
    out.source(link,"/jarvis/approval-monitor");
    return out.answer(join(t("Нет подходящих ожидающих согласований.","No pending approvals match."),scope));
  }
  const eligible=items.filter(i=>i.draft && !i.blocked && report.remindersEnabled===true);
  const url=i=>"/jarvis/approval-monitor?row="+encodeURIComponent(i.rowId)+"&department="+encodeURIComponent(i.department);
  if (reminders) {
    for (const i of eligible.slice(0,10)) {
      out.drafts.push({label:join(title(byId.get(i.rowId)),i.department),text:i.draft,url:url(i)});
    }
    if (eligible.length>10) out.notice(t("Показаны первые 10 черновиков.","Showing the first 10 drafts."));
  }
  const ordered=reminders ? [...eligible,...items.filter(i=>!eligible.includes(i))] : items;
  return out.answer(join(t("Ожидают согласования","Pending approvals")+" · "+items.length,scope),
    reminders && t("Черновиков доступно · "+eligible.length+". Ничего не отправлено. Каждый текст нужно проверить и подтвердить отдельно.",
      "Eligible drafts · "+eligible.length+". Nothing sent. Review and confirm each reminder separately."),
    out.list(ordered,i=>{
      const row=byId.get(i.rowId);
      out.rowSource(row);
      const age=Number.isFinite(i.days) ? (i.sinceSource==="observed" ? t("не менее ","at least ") : "")+
        i.days+t(" раб. дн.",i.days===1 ? " business day" : " business days") : t("срок неизвестен","age unknown");
      out.source(join(link,title(row),i.department),url(i),age);
      const blocked=reminders && !eligible.includes(i) && (i.blocked || t("Напоминание недоступно.","Reminder unavailable."));
      return join(title(row),i.department,i.name || i.email,age,blocked && short(blocked,220));
    },15));
}

function followupReport({followups},rows,out) {
  if (!followups) return out.answer(t("Follow-up отключён.","Follow-up is disabled."));
  const active=rows.filter(isActiveRow), byId=new Map(active.map(row=>[row.id,row]));
  const report=followups.overview(active,false);
  if (report.configured===false) out.notice(t("Настройки Follow-up неполны.","Follow-up setup is incomplete."));
  if (report.waiting?.length) out.notice(t("Ещё не проверено заявок · ","ECNs awaiting review · ")+report.waiting.length+".");
  const items=report.items.filter(i=>byId.has(i.rowId));
  out.source("Follow-up","/followups");
  return out.answer(t("Просьбы, по которым пора уточнить ответ","Follow-ups due")+" · "+items.length,
    out.list(items,item=>{
      const row=byId.get(item.rowId), subject=short(item.topics?.map(topic=>topic.subject).join(", ") || item.original);
      out.rowSource(row);
      out.source(join("Follow-up",title(row)),"/followups?row="+encodeURIComponent(item.rowId),subject);
      return join(title(row),localDay(item.due),subject,item.blocked && t("нужна сверка","needs review"));
    },14));
}

function sapReport({sap},row,out) {
  if (!sap) return out.answer(t("Планы SAP отключены.","SAP plans are disabled."));
  out.source(t("План SAP","SAP plan"),rowUrl(row)+"&tab=sap",title(row));
  const {latest,stale}=sap.status(row.id);
  if (!latest || stale) return out.answer(title(row),stale ?
    t("План SAP устарел. Подготовь новый план по текущим данным.","The SAP plan is outdated. Generate a plan from current data.") :
    t("Сохранённого плана SAP нет.","No SAP plan is saved."));
  const {plan,status,note}=latest;
  return out.answer(join(title(row),"SAP",status),short(note,300),
    plan?.questions?.length && t("Требуют уточнения","Open questions"),
    out.list(plan?.questions || [],q=>short(q,360),8),
    ["PASS","SOURCE_CHECKED"].includes(status) ? (plan?.noAction ? t("По процедуре действий в SAP не требуется.","No SAP action is required by the procedure.") :
      out.list(plan?.steps || [],s=>join(s.tool?.name,short(s.instruction,400),s.rule?.label),15)) :
      t("Готового подтверждённого плана пока нет. Проверь статус и замечания в SAP-панели.","There is no confirmed plan yet. Check the SAP panel for status and findings."));
}

// Read only the current recommendation. openDetail() records rule usage, and
// generate() can submit a new model job, so neither belongs in this read path.
function whyReport({approvals},query,row,out) {
  if (!approvals || clean(row.status)!=="initial review" || !row.ecnNumber)
    return out.answer(title(row),t("Текущий подбор доступен только для пронумерованных ECN в Initial Review. По факту назначения нельзя восстановить причину.",
      "Current recommendations are available only for numbered ECNs in Initial Review. An assignment alone does not explain why someone was selected."));
  out.source(t("Подбор согласующих","Approval recommendations"),"/approvals?row="+encodeURIComponent(row.id),title(row));
  let data;
  try {data=approvals.detail(row.id);}
  catch {return out.answer(title(row),t("Не удалось проверить текущий подбор. Проверь данные в разделе согласований.","The current route could not be verified. Check the Approvals page."));}
  const choices=(data.plan?.choices || []).filter(c=>departmentMatches(query,c));
  if (data.learnedRoute?.conflicts)
    out.notice(t("Есть расхождения между правилом обучения и исходным маршрутом. Проверь отделы вручную.",
      "The learned rule differs from the current route. Review the departments manually."));
  else if (data.learnedRoute && !data.plan?.choices?.length) {
    for (const department of data.learnedRoute.departments) {
      if (departmentMatches(query,{department})) choices.push({department,source:"Intelligent Learning 2.0"});
    }
  }
  const memory=data.memory;
  if (memory?.status==="review")
    out.notice(t("Сохранённую поправку нужно сверить с текущими данными.","Review the saved correction against current data."));
  if (memory?.record && ["case","rule"].includes(memory.status)) {
    const selected=memory.record.contacts.filter(c=>departmentMatches(query,c) && c.email);
    return out.answer(join(title(row),memory.status==="case" ? t("Поправка координатора","Coordinator correction") : t("Подтверждённое правило","Confirmed rule")),
      selected.length ? out.list(selected,c=>join(c.department,c.email)) : t("Указанный отдел не выбран.","The requested department is not selected."),
      short(memory.record.reason,850));
  }
  return out.answer(join(title(row),query.department),choices.length ? t("Рекомендации по текущим данным","Current recommendations") :
    t("Для этого запроса нет подтверждённой рекомендации.","There is no verified recommendation for this request."),
    out.list(choices,c=>join(c.department,c.email || t("сотрудник не выбран","person not selected"),short(c.reason,560),short(c.source,280))),
    short(data.plan?.note || data.notice,650));
}

function rowReport({jarvis},row,out) {
  const departments=trackedDepartments(row).filter(a=>a.available!==false);
  const task=jarvis?.listTasks?.().find(i=>i.rowId===row.id && i.status!=="STALE");
  if (task) out.source("Command Center","/jarvis?task="+encodeURIComponent(task.id),task.status);
  const review=task?.status==="COMPLETED" && jarvis.getTask?.(task.id)?.result?.analysis;
  return out.answer(join(title(row),row.status,row.priority,row.ecnType),short(row.description,1100),
    join(dateOf(row),row.site,short(row.itemNumber),short(row.itemDescription),row.requestedBy),
    departments.length && t("Согласующие в листе","Approvers on the sheet"),
    out.list(departments,a=>join(a.department,a.status || t("нет решения","no decision"),short(a.contacts?.map(c=>c.name || c.email).join(", ")))),
    join(t("Комментариев · ","Comments · ")+commentEntries(row).length,t("Вложений · ","Attachments · ")+(row.attachments?.length ?? 0)),
    task && join(t("Задача","Task"),task.status,task.dueDate),review && short(review.summary?.text,750));
}

function dateWindow(deps,query,out) {
  if (query.daysBack==null) return ()=>true;
  const today=localDay(Number(deps.now?.() ?? Date.now()));
  const from=new Date(Date.parse(today)-Math.max(0,query.daysBack-1)*86400000).toISOString().slice(0,10);
  out.notice(join(from,today,t("включительно.","inclusive.")));
  return day=>day && day>=from && day<=today;
}

async function materialReport({archive},query,rows,inRange,out) {
  const material=clean(query.material);
  if (!material) return out.answer(t("Укажи номер материала.","Enter the material number."));
  // Do not match 1001 inside 10012 or a different hyphenated item code.
  const code=new RegExp("(?<![\\p{L}\\p{N}_-])"+RegExp.escape(material)+"(?![\\p{L}\\p{N}_-])","u");
  const matches=row=>code.test(clean(row.itemNumber));
  const found=rows.filter(row=>matches(row) && inRange(dateOf(row)))
    .map(row=>({row,day:dateOf(row)}));
  if (archive) {
    // Query saved cases only. The archive agent is triggered manually and
    // may have been limited to specific sites or completion dates.
    out.notice(t("Архив ограничен ранее разобранными ECN без устаревших записей.",
      "Archive coverage is limited to previously analyzed ECNs, excluding stale cases."));
    try {
      for (let page=1;page<=3;page++) {
        const report=await archive.list(new URLSearchParams({q:material,page:String(page)}));
        for (const row of report.items) {
          if (row.displayState!=="stale" && matches(row) && inRange(row.completed))
            found.push({row,day:row.completed,archived:true});
        }
        if (page>=report.pages) break;
        if (page===3) out.notice(t("Проверены первые три страницы архива.","Only the first three archive pages were checked."));
      }
    } catch {
      out.notice(t("Не удалось полностью проверить архив.","The archive could not be fully checked."));
    }
  } else out.notice(t("Архив недоступен. Проверен только лист ECF.","Archive unavailable. Only the ECF sheet was searched."));
  if (query.daysBack!=null) out.notice(t("Для ECF использована дата создания, для архива — дата завершения.",
    "Dates use creation in ECF and completion in the archive."));
  found.sort((a,b)=>String(b.day || "").localeCompare(String(a.day || "")));
  const seen=new Set();
  const unique=found.filter(({row})=>{
    const key=row.ecnNumber || row.number;
    if (key && seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!unique.length) out.source(t("Таблица ECN","ECN sheet"),"/");
  const lines=out.list(unique,({row,day,archived})=>{
    const label=archived ? join(t("Архив","Archive"),"ECN "+row.number) : title(row);
    if (archived) {
      out.options.push({archive:row.number});
      out.source(label,"/jarvis/archive?q="+encodeURIComponent(row.number),description(row));
    }
    else out.rowSource(row);
    return join(label,day,archived ? "" : row.status,row.site,description(row));
  });
  const answer=out.answer(join("Item Number "+short(query.material),t("Найдено ECN","Matching ECNs"),String(unique.length)),lines);
  if (unique.length!==1) delete answer.rowId;
  return answer;
}

const author = entry => entry.author?.name || entry.author?.email;
const contains = (value,search) => clean(value).includes(search);
function searchReport(query,rows,inRange,out) {
  const needle=clean(query.search), files=query.intent==="attachments", search=query.intent==="search";
  const items=[];
  if (search && !needle) return out.answer(t("Укажи слово, имя или номер для поиска.","Enter a keyword, name or number to search."));
  for (const row of rows) {
    if (search && inRange(dateOf(row))) {
      const fields=[row.ecnNumber,row.itemNumber,row.description,row.itemDescription,row.requestedBy,row.site,
        ...(row.fields || []).map(field=>field.value)];
      const match=fields.find(value=>contains(value,needle));
      if (match) items.push({row,createdAt:row.createdAt,text:short(match,250)});
    }
    for (const item of (files ? row.attachments || [] : commentEntries(row))) {
      const text=files ? item.name : item.text;
      if (!inRange(localDay(item.createdAt)) || (needle && ![text,author(item),item.author?.email].some(value=>contains(value,needle)))) continue;
      items.push({row,createdAt:item.createdAt,text:join(author(item),short(text,files ? 190 : 390))});
    }
  }
  items.sort(newest);
  const heading=search ? t("Совпадения в строках и комментариях","Matches in rows and comments") :
    files ? t("Вложения","Attachments") : t("Комментарии","Comments");
  if (!items.length) out.source(t("Таблица ECN","ECN sheet"),"/");
  return out.answer(join(heading,short(query.search),String(items.length)),out.list(items,item=>{
    out.rowSource(item.row);
    return join(title(item.row),localDay(item.createdAt),item.text);
  },20));
}

function unresolved(row) {
  return trackedDepartments(row).filter(a=>decision(a)!=="approved");
}

function decisionReport(query,rows,out) {
  const accepted=query.intent==="approved";
  const label=accepted ? "Approved" : "Declined";
  const individual=query.rowId || query.ecn || query.department;
  const matches=rows.flatMap(row=>{
    const decisions=trackedDepartments(row).filter(a=>departmentMatches(query,a) && decision(a)===query.intent);
    const overall=accepted ? clean(row.status)==="approved" : declinedRow(row);
    if (individual ? decisions.length : overall) return [{row,decisions}];
    return [];
  });
  out.source(t("Таблица ECN","ECN sheet"),"/");
  return out.answer(join(individual ? t("Решения отделов","Department decisions") : t("Статус ECN","ECN status"),
    label,query.department,t("Заявок · ","Requests · ")+matches.length),
    out.list(matches,({row,decisions})=>{
      out.rowSource(row);
      return join(title(row),row.status,decisions.map(a=>join(a.department,short(a.contacts?.map(c=>c.name || c.email).join(", ")))).join(", "));
    }));
}

function closureBlockers({approvalMonitor},row,out) {
  const status=clean(row.status);
  const heading=join(title(row),row.status);
  if (!isActiveRow(row)) return out.answer(heading,
    t("Заявка уже выбыла из активных. Дополнительное закрытие не предлагается.",
      "This ECN is no longer active. No further closure is suggested."));
  const remaining=unresolved(row);
  if (approvalMonitor && status==="sent for approvals") out.source(t("Контроль согласований","Approval monitoring"),
    "/jarvis/approval-monitor?row="+encodeURIComponent(row.id),title(row));
  if (status==="initial review") out.source(t("Подбор согласующих","Approval recommendations"),"/approvals?row="+encodeURIComponent(row.id),title(row));
  const step=status==="initial review" ? t("Сначала проверь маршрут согласования.","Review the approval route first.") :
    status.startsWith("customer notification") ? t("Проверь, выполнено ли уведомление заказчика.","Check whether customer notification is complete.") :
    status.startsWith("approved - awaiting") ? t("После согласования требуются дополнительные действия. Проверь обсуждение ECN.",
      "Further action is required after approval. Review the ECN discussion.") :
    status==="sent for approvals" && !remaining.length && trackedDepartments(row).length ?
      t("Все указанные отделы согласовали заявку, но статус ECN ещё не обновлён.","All listed departments approved, but the ECN status has not updated.") :
    status!=="approved" ? t("В листе ещё нет статуса Approved.","The sheet does not yet show Approved.") : "";
  return out.answer(heading,t("Пока нельзя подтвердить готовность к закрытию.","Readiness for closure cannot be confirmed."),step,
    out.list(remaining,a=>join(a.department,a.available===false ? t("нет данных","unavailable") :
      a.status || t("решение не указано","no decision recorded"),short(a.contacts?.map(c=>c.name || c.email).join(", ")))));
}

function listReport(deps,query,rows,out) {
  const active=rows.filter(isActiveRow);
  const initial=active.filter(row=>clean(row.status)==="initial review");
  const urgent=active.filter(row=>clean(row.priority)==="urgent");
  let selected,heading;
  if (query.intent==="closure") {
    selected=active.filter(row=>clean(row.status)==="approved" && !unresolved(row).length);
    if ((query.rowId || query.ecn) && rows.length===1 && !selected.length) return closureBlockers(deps,rows[0],out);
    heading=t("ECN со статусом Approved для проверки перед закрытием","Approved ECNs to review for closure");
    out.notice(t("Это кандидаты. Проверь выполнение изменений, действия в SAP и уведомления заказчика перед закрытием.",
      "These are candidates only. Check implementation, SAP work and customer notification before closing."));
  } else if (query.intent==="initial") {
    selected=initial;
    heading="Initial Review";
  } else if (query.intent==="urgent") {
    selected=urgent;
    heading=t("Срочные активные ECN","Urgent active ECNs");
  } else {
    const tasks=deps.jarvis?.listTasks?.().filter(task=>task.status!=="STALE") || [];
    const blocked=tasks.filter(task=>["BLOCKED","FAILED"].includes(task.status));
    const approvals=active.filter(row=>clean(row.status)==="sent for approvals");
    const important=new Set([...urgent,...initial]);
    for (const task of blocked) {
      const row=active.find(row=>row.id===task.rowId);
      if (row) important.add(row);
    }
    out.source("Command Center","/jarvis");
    out.source(t("Таблица ECN","ECN sheet"),"/");
    return out.answer(t("Активных ECN · ","Active ECNs · ")+active.length,
      join("Initial Review "+initial.length,t("На согласовании ","Sent for approvals ")+approvals.length,t("Срочных ","Urgent ")+urgent.length),
      join(t("Заблокировано или с ошибкой ","Blocked or failed tasks ")+blocked.length,
        t("Ожидают подтверждения ","Awaiting confirmation ")+tasks.filter(task=>task.needsConfirmation).length),
      important.size && t("Стоит проверить","For review"),out.list([...important],row=>{
        out.rowSource(row);
        return join(title(row),row.priority,rowSummary(row));
      },12));
  }
  if (!selected.length) out.source(t("Таблица ECN","ECN sheet"),"/");
  return out.answer(join(heading,String(selected.length)),out.list(selected,row=>{
    out.rowSource(row);
    return join(title(row),rowSummary(row));
  }));
}

export async function chatFacts(deps,query) {
  const {store}=deps, out=result(), intent=query.intent;
  let rows=[...store.readRows()].sort(newest);
  const scoped=Boolean(query.rowId || query.ecn);
  if (scoped) {
    rows=rows.filter(row=>(!query.rowId || row.id===query.rowId) && (!query.ecn || row.ecnNumber===query.ecn));
    if (rows.length!==1) {
      out.source(t("Таблица ECN","ECN sheet"),"/");
      return out.answer(rows.length ? t("Номер неоднозначен. Открой нужную строку ECN.","This ECN number is ambiguous. Open the exact row.") :
        t("Эта заявка отсутствует в текущем снимке ECF.","This request was not found in the current ECF snapshot."));
    }
    out.rowSource(rows[0],false);
  }
  if (["row","learning","why","sap"].includes(intent)) {
    if (!scoped) return out.answer(t("Укажи номер ECN или открой чат из строки.","Specify an ECN number or open chat from a row."));
    if (intent==="learning") return out.answer(title(rows[0]));
    if (intent==="why") return whyReport(deps,query,rows[0],out);
    if (intent==="sap") return sapReport(deps,rows[0],out);
    return rowReport(deps,rows[0],out);
  }
  const inRange=dateWindow(deps,query,out);
  if (intent==="material") return materialReport(deps,query,rows,inRange,out);
  if (["search","comments","attachments"].includes(intent)) {
    const files=intent==="attachments";
    if (!store.getMeta?.(files ? "attachmentsInitialized" : "commentsInitialized"))
      out.notice(files ? t("Вложения ещё не синхронизированы.","Attachments have not synced yet.") :
        t("Комментарии ещё не синхронизированы.","Comments have not synced yet."));
    return searchReport(query,rows,inRange,out);
  }
  if (intent==="pending" && scoped && !query.overdue && query.minDays==null && clean(rows[0].status)==="initial review") {
    out.notice(t("Заявка ещё на первичной проверке. Ниже предложенный маршрут до отправки на согласование.",
      "This ECN is still in Initial Review. The route below is a suggestion before dispatch."));
    return whyReport(deps,query,rows[0],out);
  }
  if (intent==="pending" || intent==="reminders") return approvalsReport(deps,query,rows,out);
  if (intent==="approved" || intent==="declined") return decisionReport(query,rows,out);
  if (intent==="followups") return followupReport(deps,rows,out);
  return listReport(deps,query,rows.filter(row=>inRange(dateOf(row))),out);
}
