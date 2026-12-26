import { actionEvidence, actionLabels } from "./actions.js";
import { t } from "../i18n.js";
import { positive } from "./study.js";
import { actionStats } from "./similar.js";
import { requiredReviews } from "./review-policy.js";

function example(c,event) {
  const labels={discussion:t("Комментарий","Comment"),note:"Comment/Updates",field:"Smartsheet",
    description:t("Описание","Description")};
  return {number:c.number,link:c.link,source:labels[event.source] || event.source,excerpt:event.quote,archived:!!c.actions};
}

// The handbook distinguishes a component change, a packaging specification,
// and a customer letter. Internal completion recipients do not trigger a letter.
function procedure(row,matrix,sections,current,stats) {
  const guidance=new Map();
  const has=id=>sections.some(s=>s.id==="kb:handbook:"+id);
  const applies=(...lines)=>matrix.matches.some(m=>lines.includes(m.line));
  const known=(...lines)=>matrix.matches.length===1 && matrix.matches[0].confidence==="exact" && applies(...lines);
  const indicated=id=>positive(current.get(id)) || stats[id].count>=2 && stats[id].count>=stats[id].total*.25;
  const add=(id,reason,departments=[],status="check")=>guidance.set(id,{reason,departments,status});
  if (applies(30,31) || indicated("packagingSpec") || indicated("packagingSpecApproval")) {
    if (has(39)) {
      add("packagingSpec",t("Сверь PGS с BOM, количеством в коробе, этикеткой и схемой укладки. Руководство §39.",
        "Check the PGS against the BOM, case pack, label and stacking pattern. Handbook §39."));
      if (applies(31)) add("customerSignoff",t("При изменении заказной упаковки нужно письменное согласование клиента. Руководство §39.",
        "Custom packaging changes require written customer approval. Handbook §39."),[],known(31) ? "required" : "check");
    }
    add("packagingSpecApproval",t("Проверь, требуется ли новая ревизия PGS и подписи по ней. Состав Pre-Approval проверяется отдельно.",
      "Confirm whether a new PGS revision needs signatures. Check Pre-Approval separately."));
    if (indicated("packagingSpecApproval")) add("packagingSpecRelease",t("После подписания проверь выпуск нужной ревизии.",
      "After sign-off, verify release of the correct revision."));
  }
  if (has(48) && has(49) && (applies(18,19,20,21,28,29,30,31) ||
      ["customerNotificationDraft","customerNotificationApproval","customerNotification"].some(indicated))) {
    add("customerNotificationDraft",t(
      "PM определяет, нужно ли письмо. Проверь where-used, продажи за три года, открытые заказы и условия клиента. Для catalog без продаж и заказов письмо по этому критерию не требуется. Руководство §48–49.",
      "PM decides whether to draft a letter. Check where-used, three years of sales, open orders and customer terms. Catalog items without sales or open orders are exempt under this criterion. Handbook §§48–49."),
      ["Product Management"]);
    add("customerNotificationApproval",t(
      "Если PM подтвердил письмо по этой инструкции, согласуй форму Generic 52732 или Signature 52733 и верни подписанный PDF в PM. Руководство §48.",
      "If PM confirms a letter under this procedure, route Generic 52732 or Signature 52733 for approval and return the approved PDF to PM. Handbook §48."),
      ["VP Marketing","VP Quality"]);
    add("customerNotification",t("После согласования проверь фактическую отправку, дату и исполнителя. Для Signature 52733 нужен контроль ответа. Руководство §48.",
      "After approval verify dispatch, date and sender. Track the customer response for Signature 52733. Handbook §48."));
  }
  if (applies(18,19,26,27) && has(43))
    add("inspection",t("Новый материал или изменение form, fit, function. Сверь флаг и текст входного контроля с Quality. Руководство §43.",
      "For a new material or a change to form, fit or function, check the incoming inspection flag and text with Quality. Handbook §43."),["Quality"]);
  if (applies(28) && has(44) && /\b(?:discontinu\w*|obsolet\w*|delet\w*|phase out)\b/i.test(row.description))
    add("stock",t("Сверь остатки, заказы и прогнозы в MD04 перед выбором статуса 57 или 56. Руководство §44–46.",
      "Check stock, orders and forecasts in MD04 before selecting status 57 or 56. Handbook §§44–46."));
  if (applies(20,21,28,41,42) || /\b(?:vendor change|supplier change|purchasing info record|adhesives?)\b/i.test(row.description))
    add("purchasing",t("Уточни у Materials, кто сверит изменённые закупочные данные и открытые PO.",
      "Ask Materials who will check the changed purchasing data and open POs."));
  if (applies(28))
    add("planning",t("Уточни у Planning открытые заказы, остатки, потребности и дату переключения.",
      "Ask Planning to check open orders, stock, demand and the changeover date."));
  if (applies(35,36,37,38))
    add("planning",t("Уточни, затрагивает ли изменение routing планирование или открытые производственные заказы.",
      "Check whether the routing change affects planning or open production orders."));
  return guidance;
}

const names={...actionLabels,inspection:["Проверить Incoming Inspection","Check incoming inspection"],
  stock:["Проверить запасы и потребности","Check stock and requirements"]};
function stateOf(signal) {
  if (["planning","purchasing"].includes(signal.action) && signal.state==="requested" &&
      signal.evidence.some(e=>e.state==="requested" && e.source!=="description" &&
        /\b(?:sent|forwarded|assigned|submitted|emailed)\b|(?:отправ|направ)(?:ил[иа]?|лен[аоы]?)/iu.test(e.quote))) return "pending";
  if (signal.state==="requested")
    return signal.evidence.some(e=>e.source==="field" && e.state==="requested" && !/effective when/i.test(e.quote)) ? "pending" : "required";
  return ["notRequired","pending","completed"].includes(signal.state) ? signal.state : "check";
}

export function nextSteps({row,cohort,matrix,sections,byStep={},signals=actionEvidence(row)}) {
  const current=new Map(signals.map(e=>[e.action,e]));
  const stats=Object.fromEntries(Object.keys(names).map(id=>[id,byStep[id] || actionStats(cohort.rows,id)]));
  const notes=procedure(row,matrix,sections,current,stats);
  for (const rule of requiredReviews(row)) notes.set(rule.id,{...rule,status:"required",
    departments:[rule.id==="purchasing" ? "Purchasing" : "Planning"]});
  const result=[];
  for (const [id,label] of Object.entries(names)) {
    const signal=current.get(id), note=notes.get(id);
    const {count,total,completed,waived,conflicts,groups,support,likely}=stats[id];
    const signature=id.endsWith("Approval");
    const core=signature || ["planning","purchasing","customerNotificationDraft","customerNotification","packagingSpec","spec"].includes(id);
    if (!signal && !note && !(count>=2 && count>=total*(core ? .15 : .4))) continue;
    let status=signal ? stateOf(signal) : note?.status==="required" ? "required" :
      likely && (cohort.strong || stats[id].byTopic) && !(id.startsWith("customer") && note) ? "likely" : "check";
    const reasons=[], examples=[];
    let departments=signal?.departments.length ? signal.departments : note?.departments || [];
    if (signal) {
      const relevant=signal.evidence.filter(e=>signal.state==="conflict" || e.state===signal.state);
      const visible=signal.state==="conflict" ?
        [relevant.find(positive),relevant.find(e=>e.state==="notRequired") || relevant.at(-1)].filter(Boolean) :
        (relevant.length ? relevant : signal.evidence).slice(-2);
      examples.push(...visible.map(e=>example({number:row.ecnNumber,link:""},e)));
      reasons.push(signal.state==="conflict" ?
        t("В текущей ECN есть противоречие. Проверь последние указания.","The current ECN contains conflicting instructions. Check the latest update.") :
        t("Есть сведения в текущей ECN. Сверь источник ниже.","There is evidence in this ECN. Verify the source below."));
      if (note?.status==="required" && status==="notRequired") {
        status="check";
        reasons.push(t("Указания в заявке расходятся с процедурой. Уточни исключение.",
          "Instructions differ from the procedure. Verify the exception."));
      }
    }
    if (note && !["completed","notRequired","pending"].includes(status)) reasons.push(note.reason);
    if (id==="purchasingPlanning") reasons.push(t("Общая отметка не указывает, какой отдел выполнил проверку.",
      "The combined field does not identify the department that reviewed the change."));
    if (total) {
      if (stats[id].byTopic) reasons.push(t("Для этого шага учтены все ECN той же темы и типа, включая составные запросы.",
        "This step uses all requests for this topic and ECN type, including mixed changes."));
      reasons.push(t("В аналогах выполнено или подписано ","Completed or signed in similar ECNs · ")+completed+
        t(", запрошено или ожидается ",", requested or pending · ")+(count-completed)+
        t(", явно отменено или не требуется ",", explicitly waived or cancelled · ")+waived+
        t(", противоречий ",", conflicting · ")+conflicts+
        t(", без ясного ответа ",", no clear evidence · ")+(total-count-waived-conflicts)+".");
      if (groups.length && signature) {
        reasons.push(t("Группы подписантов в архиве · ","Archived sign-off groups · ")+
          groups.slice(0,3).map(([name,n])=>name+" ("+n+")").join(" / ")+".");
        if (!departments.length && count>=5 && id!=="customerNotificationApproval" && !signal) {
          const common=new Map();
          for (const c of support) for (const dept of c.actions[id].departments)
            common.set(dept,1+(common.get(dept) || 0));
          departments=[...common].filter(([,n])=>n>=.8*count).map(([d])=>d);
          if (departments.length)
          reasons.push(t("Указаны типичные подписанты по архиву. Проверь актуальный состав.",
            "These are typical signers in the archive. Verify current roles."));
          const autopack=common.get("Production Autopack");
          if (autopack && !departments.includes("Production Autopack"))
            reasons.push(t("Отдельно проверь Production Autopack. Подразделение участвовало в ","Check Production Autopack separately. It signed or was assigned in ")+
              autopack+t(" из "," of ")+count+t(" случаев."," cases."));
        }
      }
      examples.push(...support.slice(0,2).map(c=>example(c,c.actions[id])));
      const negative=stats[id].exception;
      if (negative) examples.push(example(negative,negative.actions[id]));
    }
    result.push({id,label:t(...label),status,departments,reason:reasons.join(" "),count,total,examples,
      ...(note?.rule ? {reviewRule:note.rule,sources:[note.source],conflict:signal?.state==="notRequired"} : {})});
  }
  const priority=["required","pending","likely","check","completed","notRequired"];
  return result.sort((a,b)=>priority.indexOf(a.status)-priority.indexOf(b.status));
}
