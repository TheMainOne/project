import { language, locale, t } from "./i18n.js";

const title = t("Маршрут и действия", "Routing and next steps");
const confidence = {
  confirmed:t("Подтверждено", "Confirmed"),
  matrix:t("По матрице", "Matrix"),
  historical:t("По архиву", "Historical"),
  manual:t("Нужна проверка", "Needs review"),
};
export const states = {
  unknown:t("Нет данных","Unknown"),
  conflict:t("Противоречие","Conflict"),
  blocked:t("Заблокировано","Blocked"),
  required:t("Требуется", "Required"),
  pending:t("В ожидании", "Pending"),
  likely:t("Вероятно", "Likely"),
  check:t("Уточнить", "Check"),
  completed:t("Выполнено", "Completed"),
  notRequired:t("Не требуется", "Not required"),
};
function node(tag, text, css) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (css) el.className = css;
  return el;
}
function fold(label, css) {
  const el = node("details", null, css);
  el.append(node("summary", label));
  return el;
}
function badge(label, state) {
  const el = node("span", label, "guide-badge");
  el.dataset.level = state;
  return el;
}
function frequency({count,total}) {
  return Number.isSafeInteger(count) && Number.isSafeInteger(total) && total > 0 && count >= 0 && count <= total
    ? t("Архив · ", "Archive · ") + count + t(" из ", " of ") + total : "";
}
function link(label, href) {
  const el = node("a", label);
  el.href = href;
  el.target = "_blank";
  el.rel = "noopener noreferrer";
  return el;
}

function examples(items) {
  const list = node("ul", null, "guide-sources");
  for (const item of items) {
    const entry = node("li");
    const label = "ECN " + item.number;
    let url;
    try { url = new URL(item.link); } catch {}
    entry.append(url?.origin === "https://app.smartsheet.com" && !url.username && !url.password &&
      /^\/sheets\/[\w-]+$/.test(url.pathname)
      ? link(label, url.href) : node("strong", label));
    if (item.archived === true) entry.append(link(t("История ECN ↗","Case history ↗"),"/jarvis/action-matrix?case="+encodeURIComponent(item.number)));
    if (item.source) entry.append(node("span", " · " + item.source));
    if (item.excerpt) entry.append(node("div", item.excerpt));
    list.append(entry);
  }
  return list;
}

function matrixDetails(matches) {
  const stages = [
    ["pre","Pre-Approval"],
    ["implementation","Implementation Review"],
    ["completion",t("Completion Notification · внутри компании","Completion Notification · internal")],
  ];
  const box = fold("DWKID-7206 · " + t("Роли по этапам", "Roles by stage") + " · " +
    matches.map(match=>match.line).join(", "), "guide-matrix");
  for (const match of matches) {
    const heading = node("div", null, "guide-line");
    heading.append(node("strong", match.line + " · " + match.title));
    if (match.confidence !== "exact") heading.append(badge(t("Возможный вариант", "Possible match"), "check"));
    const list = node("dl");
    for (const [key,label] of stages) {
      const roles = match[key];
      list.append(node("dt", label), node("dd", roles?.length ? roles.join(", ") : t("Нет отметок YES", "No YES marks")));
    }
    box.append(heading);
    if (match.quote && match.quote !== match.title) {
      box.append(node("div", t("Из заявки · ", "From the request · ") + match.quote, "guide-note"));
    }
    box.append(list);
  }
  return box;
}

function preApproval(route, approvalUrl) {
  const box = node("div", null, "guide-route");
  const header = node("div", null, "guide-line");
  const level = Object.hasOwn(confidence, route.confidence) ? route.confidence : "manual";
  header.append(node("strong", "Pre-Approval"), badge(confidence[level], level));
  if (route.manual && level !== "manual") header.append(badge(confidence.manual, "manual"));
  if (approvalUrl) header.append(link(t("К согласованиям ↗", "Review approvals ↗"), approvalUrl));
  box.append(header);
  if (route.departments?.length) {
    const people = node("ul", null, "guide-people");
    for (const department of route.departments) {
      const item = node("li");
      item.append(node("strong", department));
      for (const person of (route.contacts || []).filter(c=>c.department===department)) {
        const name = [person.name, person.email].filter((v,i,a)=>v && a.indexOf(v)===i).join(" · ");
        if (name && person.reason) {
          const contact = fold(name);
          contact.append(node("span", person.reason));
          item.append(contact);
        } else if (name) item.append(node("span", name));
      }
      people.append(item);
    }
    box.append(people);
  } else {
    box.append(node("div", t("Определи согласующих вручную.", "Choose approvers manually.")));
  }
  if (route.reason) box.append(node("div", route.reason));
  if (route.matrix?.length) box.append(matrixDetails(route.matrix));
  else if (route.matrixRows?.length) box.append(node("div",
    t("Строки матрицы · ", "Matrix rows · ") + route.matrixRows.join(", "), "guide-note"));
  if (route.examples?.length || route.alternatives?.length) {
    const sources = fold(t("Примеры и варианты из архива", "Archived examples and alternative routes"));
    if (route.examples?.length) sources.append(examples(route.examples));
    for (const alternative of route.alternatives || []) {
      const line = node("div", null, "guide-line");
      line.append(node("strong", alternative.departments.join(", ")), node("span", frequency(alternative), "guide-note"));
      sources.append(line);
      if (alternative.examples?.length) sources.append(examples(alternative.examples));
    }
    box.append(sources);
  }
  return box;
}

function actionRow(action, plan=false) {
  const status = Object.hasOwn(states,action.status) ? action.status : "check";
  const detail = plan || Boolean(action.reason || action.examples?.length || action.aiEvidence);
  const row = node(detail ? "details" : "div", null, "guide-action");
  const heading = node(detail ? "summary" : "div");
  const text = node("span", null, "guide-action-label");
  text.append(node("strong", action.label));
  if (action.departments?.length) text.append(node("span", action.departments.join(", "), "guide-note"));
  heading.append(text, badge(states[status], status));
  if (action.recheck) heading.append(badge(t("Перепроверить","Recheck"),"check"));
  const stats = frequency(action);
  if (stats) heading.append(node("span", stats, "guide-frequency"));
  row.append(heading);
  if (action.reason) row.append(node("div", action.reason, "guide-reason"));
  const proof=action.aiEvidence;
  if (proof && (proof.fact || proof.rule || proof.source || proof.warning)) {
    const evidence=node("div",null,"guide-proof");
    if (proof.fact) evidence.append(node("div",(proof.file
      ? t("По данным ИИ из вложения · ","AI reading of attachment · ")
      : t("Данные ECN · ","ECN evidence · "))+proof.fact));
    if (proof.rule) evidence.append(node("div",t("Правило · ","Rule · ")+proof.rule));
    if (proof.source) evidence.append(node("div",t("Источник · ","Source · ")+proof.source,"guide-note"));
    if (proof.warning) evidence.append(node("div",proof.warning,"guide-proof-warning"));
    row.append(evidence);
  }
  if (action.examples?.length) row.append(examples(action.examples));
  return row;
}


const decisions={
  complete:t("Отметить выполненным","Mark complete"),
  waive:t("Исключить из плана","Exclude from plan"),
  reset:t("Вернуть автоопределение","Restore automatic status"),
};
const decisionNames={
  complete:t("Выполнено","Completed"),
  waive:t("Исключено","Excluded"),
  reset:t("Автоопределение","Automatic status"),
};
function button(text,onClick,css) {
  const b=node("button",text,css);
  b.type="button";
  b.addEventListener("click",onClick);
  return b;
}
function decisionText(entry) {
  const date=entry.at && new Date(entry.at);
  const stamp=date && Number.isFinite(date.getTime()) ? date.toLocaleString(locale,{dateStyle:"medium",timeStyle:"short"}) : "";
  return [decisionNames[entry.decision],entry.reason,stamp].filter(Boolean).join(" · ");
}

function canDecide(item,decision) {
  if (!item.editable || decision==="waive" && (item.id==="verify" || item.waiverBlocked)) return false;
  if (decision==="reset" && !item.manual) return false;
  return item.manual?.decision!==decision || !!item.recheck;
}
// Local plan editing is separate from the Smartsheet composer and approval form.
function decisionControls(item,ctx) {
  const controls=node("div",null,"guide-decision");
  function choices() {
    const bar=node("div",null,"guide-buttons");
    for(const decision of Object.keys(decisions)) {
      if (!canDecide(item,decision)) continue;
      bar.append(button(decisions[decision],()=>edit(decision)));
    }
    controls.replaceChildren(bar);
  }
  function edit(decision,reason="") {
    if (ctx.saving) return;
    const field=node("label",t("Причина отметки","Reason for this decision") + (decision==="reset" ? t(" (необязательно)"," (optional)") : ""));
    const input=node("textarea");
    input.rows=2;
    input.maxLength=500;
    input.value=reason;
    input.required=decision!=="reset";
    input.setAttribute("data-draft","");
    field.append(input);
    const issue=node("div",null,"guide-error");
    issue.setAttribute("role","alert");
    const cancel=button(t("Отмена","Cancel"),()=>{
      ctx.edits.delete(item.id);
      choices();
    });
    const save=button(t("Сохранить","Save"),async()=>{
      if (ctx.saving) return;
      const value=input.value.trim();
      if ((input.required && !value) || value.length>500) {
        issue.textContent=t("Укажи причину длиной до 500 символов.","Enter a reason of up to 500 characters.");
        input.focus();
        return;
      }
      save.disabled=cancel.disabled=input.disabled=true;
      issue.textContent="";
      try {
        const error=await ctx.send(item.id,decision,value);
        if (error==="reload") {
          issue.append(node("div",t("Статус мог измениться. Обнови план и сверь данные перед повторным сохранением.",
            "The status may have changed. Refresh and check the plan before saving again.")),
            button(t("Обновить план","Refresh plan"),ctx.load));
        } else if (error) {
          issue.textContent=error;
          save.disabled=false;
        }
      } finally { cancel.disabled=input.disabled=false; }
    },"guide-save");
    const bar=node("div",null,"guide-buttons");
    bar.append(save,cancel);
    controls.replaceChildren(node("strong",decisions[decision]),field,node("div",
      t("Изменится только план этой ECN в JARVIS. В Smartsheet ничего не отправится.",
        "Only this ECN plan in JARVIS will change. Nothing will be sent to Smartsheet."),"guide-note"),issue,bar);
    ctx.edits.set(item.id,{decision,input});
    if (!reason) input.focus();
  }
  const draft=ctx.edits.get(item.id);
  if (draft) edit(draft.decision,draft.input.value);
  else choices();
  return controls;
}

// One entry per area, including areas with insufficient evidence. These
// details link to actual plan items only — unknowns are not new tasks.
function impactAnalysis(plan,reveal,ctx) {
  const box=node("div",null,"guide-analysis");
  const core=new Set(["planning","purchasing","drawings","packagingSpec","packagingSpecApproval",
    "spec","customerNotification","bom","costRoll","inspection"]);
  const steps=new Set(plan.stages.flatMap(s=>s.items.map(i=>i.id)));
  const more=fold("", "guide-more");
  more.open=ctx.more?.open ?? false;
  ctx.more=more;
  const rows=new Map();
  let hidden=0;
  box.append(node("strong",t("Влияние изменения","Impact analysis")));
  for (const item of plan.impactAnalysis) {
    const state=Object.hasOwn(states,item.status) ? item.status : "unknown";
    const row=fold("", "guide-area");
    row.dataset.area=item.id;
    row.open=ctx.areas?.get(item.id)?.open ?? false;
    rows.set(item.id,row);
    row.firstElementChild.append(node("span",item.label),badge(states[state],state));
    const detail=node("div");
    if (item.departments?.length) detail.append(node("strong",item.departments.join(", ")));
    if (item.reason) detail.append(node("div",item.reason));
    const source=[frequency(item),...(item.sources || [])].filter(Boolean).join(" · ");
    if (source) detail.append(node("div",source,"guide-note"));
    if (steps.has(item.id))
      detail.append(button(t("К шагу плана ↓","Go to step ↓"),()=>reveal(item.id),"guide-jump"));
    row.append(detail);
    if ((core.has(item.id) && (!ctx.compact || state!=="unknown")) || ["required","pending","conflict","likely"].includes(state)) box.append(row);
    else { more.append(row); hidden++; }
  }
  ctx.areas=rows;
  if (hidden) {
    more.firstElementChild.textContent=t("Другие направления","Other areas")+" · "+hidden;
    box.append(more);
  }
  return box;
}

function questions(plan,ctx) {
  const list=plan.questions;
  const ranked=list.filter(q=>q.rank>0 && !q.value).sort((a,b)=>a.rank-b.rank);
  const focused=ranked.length>0 && plan.editable;
  const other=list.filter(q=>!ranked.includes(q));
  const box=fold("","guide-questions");
  const heading=node("span");
  heading.append(node("strong",t("Уточнения · по желанию","Clarifying questions · optional")));
  const next=ranked[0];
  if (next) heading.append(node("span",next.label,"guide-note guide-question-preview"));
  box.firstElementChild.append(heading);
  if (focused) box.firstElementChild.append(node("span",t("Сейчас · ","Now · ")+ranked.length,"guide-count"));
  box.open=ctx.answers.size>0 || (ctx.questions?.open ?? focused);
  ctx.questions=box;
  const more=fold(t("Остальные вопросы и ответы · ","Other questions and answers · ")+other.length,"guide-other-questions");
  more.open=other.some(q=>ctx.answers.has(q.id)) || (ctx.otherQuestions?.open ?? false);
  ctx.otherQuestions=more;
  const fields=new Map();
  const issue=node("div",null,"guide-error");
  issue.setAttribute("role","alert");
  const bar=node("div",null,"guide-buttons");
  let stale=false;
  function update() {
    save.disabled=stale || !ctx.answers.size;
    discard.disabled=!ctx.answers.size;
    for (const [id,{select,baseline}] of fields) {
      baseline.hidden=!ctx.answers.has(id);
      select.dataset.changed=String(!baseline.hidden);
    }
  }
  const save=button(t("Пересчитать план","Recalculate plan"),async()=>{
    if (ctx.saving || stale || !ctx.answers.size) return;
    issue.replaceChildren();
    const answers=Object.fromEntries([...ctx.answers].map(([id,draft])=>[id,draft.value]));
    save.disabled=discard.disabled=true;
    for (const field of fields.values()) field.select.disabled=true;
    const error=await ctx.submit("answers",{answers});
    if (!error) return;
    if (error==="reload") {
      stale=true;
      issue.append(node("div",t("Обнови план и проверь ответы перед повторным сохранением.",
        "Refresh the plan and review your answers before saving again.")),button(t("Обновить план","Refresh plan"),ctx.load));
    } else issue.textContent=error;
    for (const field of fields.values()) field.select.disabled=false;
    update();
  },"guide-answer-save");
  const discard=button(t("Сбросить правки","Discard edits"),()=>{
    if (ctx.saving) return;
    ctx.answers.clear();
    for (const {select,original} of fields.values()) select.value=original;
    if (!stale) issue.replaceChildren();
    update();
  });
  box.append(node("div",t("Ответы уточняют план этой ECN. В Smartsheet ничего не отправится.",
    "Answers refine this ECN plan. Nothing is sent to Smartsheet."),"guide-note"));
  for (const q of [...ranked,...other]) {
    const label=node("label",null,"guide-question");
    const text=node("span");
    text.append(node("strong",q.label));
    if (q.why) text.append(node("span",q.why,"guide-note"));
    const select=node("select");
    select.dataset.question=q.id;
    const options=[{value:"",label:t("Неизвестно","Unknown")},...q.options.filter(o=>o.value)];
    const optionLabel=value=>options.find(o=>o.value===value)?.label;
    for (const option of options) {
      const el=node("option",option.label);
      el.value=option.value;
      select.append(el);
    }
    const original=q.value || "";
    const baseline=node("span",t("Сохранено · ","Saved · ")+optionLabel(original),"guide-note guide-baseline");
    text.append(baseline);
    fields.set(q.id,{select,original,baseline});
    select.value=ctx.answers.get(q.id)?.value ?? original;
    select.disabled=!plan.editable;
    select.addEventListener("change",()=>{
      if (select.value===original) ctx.answers.delete(q.id);
      else ctx.answers.set(q.id,{value:select.value,description:q.label+" · "+optionLabel(select.value)});
      update();
    });
    label.append(text,select);
    if (focused && !ranked.includes(q)) more.append(label);
    else box.append(label);
  }
  if (focused && other.length) box.append(more);
  if (plan.editable) {
    bar.append(save,discard);
    box.append(issue,bar);
  }
  update();
  return box;
}

function changedSteps(before,after,answers) {
  const ids=new Set(before.questions.filter(q=>Object.hasOwn(answers,q.id)).flatMap(q=>q.targets || []));
  const status=item=>item.recheck || item.conflict && !item.manual ? "conflict" : item.status;
  const previous=new Map(before.stages.flatMap(s=>s.items.map(item=>[item.id,status(item)])));
  return after.stages.flatMap(s=>s.items)
    .filter(item=>ids.has(item.id) && status(item)!==previous.get(item.id) && states[status(item)])
    .map(item=>item.label+" · "+states[status(item)]).join(" / ");
}

function planSummary(plan,body,targets,ctx) {
  const summary=node("div",null,"guide-line guide-progress");
  const bar=node("progress");
  bar.max=Math.max(1,plan.total);
  bar.value=plan.completed;
  bar.setAttribute("aria-label",t("Прогресс по плану","Execution plan progress"));
  summary.append(node("strong",t("Прогресс","Progress")),bar,node("strong",plan.completed+" / "+plan.total),
    button(t("Обновить план","Refresh plan"),ctx.load,"guide-refresh"));
  body.append(summary);
  function reveal(id) {
    const target=targets.get(id);
    if (!target) return;
    target.stage.open=target.action.open=true;
    target.action.firstElementChild.focus();
    target.action.scrollIntoView({block:"nearest"});
  }
  if (plan.next) {
    const next=plan.next;
    const jump=button("",()=>reveal(next.id),"guide-next");
    jump.append(node("span",[plan.workflow?.label,t("Следующий шаг","Next step")].filter(Boolean).join(" · ")),node("strong",next.label));
    if (next.reason) jump.append(node("span",next.reason,"guide-note"));
    body.append(jump);
    // Keep downstream work visible even when Pre-Approval is still open.
    const focus=["planning","purchasing","purchasingPlanning","drawings","drawingApproval","spec","specApproval",
      "packagingSpec","packagingSpecApproval","packagingSpecRelease","customerNotificationDraft",
      "customerNotificationApproval","customerNotification","customerSignoff"];
    const pending=plan.stages.flatMap(s=>s.items).filter(i=>focus.includes(i.id) && i.id!==next.id &&
      (i.recheck || !["completed","notRequired","blocked"].includes(i.status)));
    if (pending.length && !plan.impactAnalysis?.length) {
      const overview=node("div",null,"guide-overview");
      overview.append(node("strong",t("Проверки и документы","Reviews and documents")));
      for (const item of pending.sort((a,b)=>focus.indexOf(a.id)-focus.indexOf(b.id))) {
        const control=button("",()=>reveal(item.id),"guide-shortcut");
        control.append(node("span",item.label),item.recheck ? badge(t("Перепроверить","Recheck"),"check") :
          badge(states[item.status],item.status));
        overview.append(control);
      }
      body.append(overview);
    }
  }
  if (plan.questions?.length) body.append(questions(plan,ctx));
  if (plan.impactAnalysis?.length) body.append(impactAnalysis(plan,reveal,ctx));
  if (plan.impacts?.length) {
    const factors=node("div",null,"guide-impacts");
    for (const {label,source,quote,conditional} of plan.impacts) {
      const factor=fold(label+(conditional ? " · "+t("уточнить","check") : ""));
      factor.dataset.conditional=String(!!conditional);
      factor.append(node("div",[source,quote].filter(Boolean).join(" · ")));
      factors.append(factor);
    }
    body.append(factors);
  }
}

function planStages(data,body,targets,approvalUrl,ctx) {
  const plan=data.executionPlan;
  const groups=node("div",null,"guide-stages");
  const labels=new Map(plan.stages.flatMap(s=>s.items.map(i=>[i.id,i.label])));
  for (const [index,section] of plan.stages.entries()) {
    const items=section.items;
    const done=items.filter(item=>["completed","notRequired"].includes(item.status) && !item.recheck).length;
    const stage=node("details",null,"guide-stage");
    stage.dataset.guideStage=section.id;
    const active=section.id===plan.next?.stage;
    stage.dataset.current=String(active);
    // Expand the newly active section after a decision or evidence refresh.
    const newlyActive=active && ctx.currentStage!==section.id;
    stage.open=newlyActive || (ctx.open.get("stage-"+section.id) ?? (active || (!plan.next && section.id==="preApproval")));
    const heading=node("summary");
    heading.append(node("span",String(index+1),"guide-index"),node("strong",section.label));
    if (items.some(item=>item.recheck)) heading.append(badge(t("Перепроверить","Recheck"),"check"));
    heading.append(node("span",done+" / "+items.length,"guide-count"));
    stage.append(heading);
    if (section.id==="preApproval") stage.append(preApproval(data.route,approvalUrl));
    if (!items.length) stage.append(node("div",t("Пока нет шагов.","No steps identified yet."),"guide-note"));
    for (const item of items) {
      const action=actionRow(item,true);
      if (item.waitingFor?.length) {
        const waits=item.waitingFor.map(id=>labels.get(id)).filter(Boolean);
        if (waits.length) action.append(node("div",t("Сначала выполни — ","Complete first — ")+waits.join(" · "),"guide-note guide-reason"));
      }
      action.dataset.guideAction=item.id;
      action.open=ctx.open.get("step-"+item.id) ?? false;
      if (ctx.edits.has(item.id)) stage.open=action.open=true;
      if (item.sources?.length) action.append(node("div",item.sources.join(" · "),"guide-note guide-reason"));
      if (item.manual) action.append(node("div",t("Ручная отметка · ","Manual decision · ")+decisionText(item.manual),"guide-manual"));
      if (item.recheck) action.append(node("div",t("Сведения изменились. Проверь прежнюю отметку.","Evidence changed. Review the previous decision."),"guide-warnings"));
      if (plan.editable && item.editable) action.append(decisionControls(item,ctx));
      stage.append(action);
      targets.set(item.id,{stage,action});
    }
    groups.append(stage);
  }
  body.append(groups);
  if (plan.history?.length) {
    const history=fold(t("История решений","Decision history")+" · "+plan.history.length,"guide-history");
    for (const entry of plan.history) {
      const line=node("div");
      line.append(node("strong",entry.label),node("div",decisionText(entry),"guide-note"));
      history.append(line);
    }
    body.append(history);
  }
  if (data.report) {
    const links=node("div",null,"guide-line");
    links.append(link(t("Матрица действий ↗","Action matrix ↗"),"/jarvis/action-matrix"),
      link(t("Разбор архива ↗","Archive findings ↗"),"/jarvis/guidance"),
      link(t("Проверка прогнозов ↗","Backtesting ↗"),"/jarvis/backtest"));
    body.append(node("div",t("В статистику входят только зафиксированные действия. Отсутствие записи не исключает шаг.",
      "Counts reflect documented actions only. A missing record does not rule out a step."),"guide-note"),links);
  }
}

function content(data, approvalUrl, ctx) {
  const body = node("div", null, "guide-body");
  if (data.topic || data.scope) {
    const context = node("div", null, "guide-line");
    if (data.topic) context.append(node("strong", data.topic));
    if (data.scope) context.append(node("span", data.scope, "guide-note"));
    body.append(context);
  }
  const plan=data.executionPlan;
  const targets=new Map();
  if (plan) planSummary(plan,body,targets,ctx);
  else body.append(preApproval(data.route, approvalUrl));
  if (data.warnings?.length) {
    const warnings = node("ul", null, "guide-warnings");
    for (const warning of data.warnings) warnings.append(node("li", warning));
    body.append(warnings);
  }
  if (plan) {
    planStages(data,body,targets,approvalUrl,ctx);
    return body;
  }
  const steps = node("div", null, "guide-steps");
  steps.append(node("strong", t("Дополнительные действия и подписи", "Additional steps and signatures")));
  const resolved = [];
  for (const action of data.actions) {
    if (["completed","notRequired"].includes(action.status)) resolved.push(action);
    else steps.append(actionRow(action));
  }
  if (resolved.length) {
    const group = fold(t("Выполнено или не требуется", "Completed or not required") + " · " + resolved.length);
    group.append(...resolved.map(action=>actionRow(action)));
    steps.append(group);
  }
  if (!data.actions.length) steps.append(node("div", t("Недостаточно данных. Проверь дополнительные действия вручную.",
    "Insufficient evidence. Check additional steps manually."), "guide-note"));
  body.append(steps);
  if (data.report) body.append(link(t("Сравнить все случаи и действия ↗","Compare all cases and actions ↗"),"/jarvis/guidance"));
  body.append(node("div", t("Подсказки не меняют назначения. В архиве учтены только зафиксированные действия.",
    "Guidance leaves assignments unchanged. Archive counts reflect documented actions only."), "guide-note"));
  return body;
}

// Each request owns its DOM node. A late response cannot replace another ECN or any form fields.
const sessions=new WeakMap();
export function hasGuidanceDraft(panel) {
  const context=sessions.get(panel);
  return Boolean(context?.edits.size || context?.answers.size);
}
export function guidancePanel(rowId, number, {previous, version, approvals = false, expanded = true, compact=false, onData} = {}) {
  rowId=String(rowId);
  number=String(number);
  const key=JSON.stringify([rowId,number,version,approvals]);
  if (previous?.dataset.guide===key && version) return previous;
  const prior=sessions.get(previous);
  const same=previous?.dataset.rowId===rowId && previous.dataset.number===number;
  // Keep the draft during background updates. The server compares the original
  // version on save, and a changed version requires the user to review again.
  if (same && (prior?.edits.size || prior?.answers.size)) return previous;
  const panel=fold(title,"guidance");
  panel.dataset.guide=key;
  panel.dataset.rowId=rowId;
  panel.dataset.number=number;
  panel.open=same ? previous.open : expanded;
  const slot=node("div");
  const notice=node("div",null,"guide-notice");
  notice.setAttribute("role","status");
  panel.append(slot);
  const lang="?lang="+language;
  const path="/api/guidance/"+encodeURIComponent(rowId);
  const ctx={compact,open:new Map(),edits:new Map(),answers:new Map(),saving:false,submit,load,
    send:(action,decision,reason)=>submit("decision",{action,decision,reason})};
  sessions.set(panel,ctx);
  let plan;
  function remember(view) {
    for (const group of view.querySelectorAll?.("[data-guide-stage]") || []) {
      ctx.open.set("stage-"+group.dataset.guideStage,group.open);
      if (group.dataset.current==="true") ctx.currentStage=group.dataset.guideStage;
    }
    for (const step of view.querySelectorAll?.("[data-guide-action]") || []) ctx.open.set("step-"+step.dataset.guideAction,step.open);
  }
  if (same) remember(previous);
  function show(data,message="") {
    if (data.rowId!==rowId || data.number!==number || !data.route || !Array.isArray(data.actions)) throw new Error();
    plan=data.executionPlan;
    remember(slot);
    notice.replaceChildren();
    notice.removeAttribute("data-error");
    if (message) notice.append(node("div",message));
    // A refreshed row may no longer ask the same questions. Never send
    // answers for removed options. Keep the old text visible for review.
    for (const [id,draft] of ctx.answers) {
      const q=plan?.questions?.find(q=>q.id===id);
      if (q && draft.value===(q.value || "")) ctx.answers.delete(id);
      else if (!plan?.editable || !q || (draft.value && !q.options.some(o=>o.value===draft.value))) {
        notice.append(node("div",t("Ответ больше недоступен. Черновик · ","Answer unavailable. Previous draft · ")+draft.description));
        ctx.answers.delete(id);
      }
    }
    // A request can become mandatory while an exclusion draft is open.
    // Keep the reason visible without restoring an invalid submit control.
    for (const [id,draft] of ctx.edits) {
      if (!plan?.editable || !plan.stages.some(stage=>stage.items.some(i=>i.id===id && canDecide(i,draft.decision)))) {
        notice.append(node("div",t("Шаг больше недоступен. Черновик · ","Step unavailable. Previous draft · ")+draft.input.value));
        ctx.edits.delete(id);
      }
    }
    const body=content(data,approvals ? "/approvals?row="+encodeURIComponent(rowId) : null,ctx);
    panel.children[0].textContent=plan ? t("План выполнения ECN","ECN execution plan") : title;
    ctx.currentStage=plan?.next?.stage;
    slot.replaceChildren(notice,body);
    onData?.(data,panel);
  }
  async function submit(kind,input) {
    if (ctx.saving || !plan?.version) return "reload";
    ctx.saving=true;
    slot.setAttribute("aria-busy","true");
    try {
      const response=await fetch(path+"/"+kind+lang,{
        method:"POST",headers:{"X-ECN-UI":"1","Content-Type":"application/json"},
        body:JSON.stringify({...input,version:plan.version}),
        signal:AbortSignal.timeout(25000)
      });
      if (response.status===400) return kind==="answers" ? t("Проверь ответы и обнови план.","Check your answers and refresh the plan.") :
        t("Проверь причину отметки и повтори попытку.","Check the reason and try again.");
      if (!response.ok) return "reload";
      const data=await response.json();
      if (data.rowId!==rowId || data.number!==number || !data.executionPlan || !data.route || !Array.isArray(data.actions)) return "reload";
      ctx.saving=false;
      if (kind==="answers") {
        const changed=changedSteps(plan,data.executionPlan,input.answers);
        ctx.answers.clear();
        ctx.questions=ctx.otherQuestions=null;
        show(data,[t("Ответы сохранены. План пересчитан.","Answers saved. Plan recalculated."),changed].filter(Boolean).join(" "));
        ctx.questions?.firstElementChild.focus({preventScroll:true});
      } else {
        ctx.edits.delete(input.action);
        show(data,t("План обновлён. ","Plan updated. ")+decisionNames[input.decision]+".");
        const current=[...(slot.querySelectorAll?.("[data-guide-action]") || [])].find(step=>step.dataset.guideAction===input.action);
        current?.firstElementChild.focus({preventScroll:true});
      }
      return "";
    } catch { return "reload"; }
    finally {
      ctx.saving=false;
      slot.removeAttribute("aria-busy");
    }
  }
  async function load(event) {
    if (ctx.saving) return;
    ctx.saving=true;
    slot.setAttribute("aria-busy","true");
    if (!plan) slot.replaceChildren(node("div",t("Сверяем с матрицей и архивом…","Checking the matrix and archive…"),"guide-note"));
    try {
      const response=await fetch(path+lang,{cache:"no-store",signal:AbortSignal.timeout(20000)});
      if (!response.ok) throw new Error();
      const data=await response.json();
      ctx.saving=false;
      show(data,ctx.edits.size || ctx.answers.size ? t("План обновлён. Проверь новые данные и черновик.","Plan refreshed. Review the new data and your draft.") :
        event && plan ? t("План обновлён.","Plan refreshed.") : "");
      if (event) slot.querySelector?.(".guide-refresh")?.focus({preventScroll:true});
    } catch {
      const note=node("div",t("Нет актуальных подсказок. Проверь маршрут и действия вручную.",
        "No current guidance. Check the route and actions manually."),"guide-note");
      const retry=button(t("Повторить","Retry"),load);
      if (plan) notice.setAttribute("data-error","true");
      (plan ? notice : slot).replaceChildren(note,retry);
      onData?.(null,panel);
    } finally {
      ctx.saving=false;
      slot.removeAttribute("aria-busy");
    }
  }
  void load();
  return panel;
}
