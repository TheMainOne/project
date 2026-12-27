import { t } from "../i18n.js";
import { clean, classify } from "../rules/topics.js";
import { variant } from "./matrix.js";
import { actionEvidence } from "./actions.js";
import { detectImpacts, impactCatalog, suppressedActions } from "./impact.js";

const vendorKnown=[
  /\b(?:same|unchanged) (?:supplier|vendor)\b/,
  /\b(?:vendor|supplier) (?:is |will |will be )?(?:unchanged|the same|(?:stay|remain)s? the same|not chang\w*|does not change)\b/,
  /\bno (?:changes? (?:to|in) (?:the )?(?:vendor|supplier)|(?:vendor|supplier)(?: or dimensional)? changes?)\b/,
  /поставщик\p{L}* (?:не меня|остается|прежн)|без смены поставщик/u,
];
const dimensionsKnown=[
  /\b(?:chang\w*|modify|increase|decrease|reduce) (?:the |outer |package |packaging |box |carton )*(?:dimensions?|size|length|width|height)\b/,
  /\b(?:dimensions?|size) (?:will |are |is )?(?:not )?(?:chang\w*|unchanged|the same|(?:stay|remain)s? the same)\b/,
  /\b(?:(?:same|unchanged|no changes? (?:in|to)) (?:the )?(?:size|dimensions?)|no (?:(?:supplier|vendor) or )?dimensional changes?)\b/,
  /(?:измен|меня|сохран|прежн)\p{L}* (?:габарит|размер)|(?:габарит|размер)\p{L}* (?:не )?(?:измен|меня|прежн)/u,
];

// Only these questions accept coordinator input. Keep the same vocabulary for
// the plan and the model, and never forward arbitrary keys or free text.
const topics={
  productType:[["preApproval"],"Изделие каталожное или заказное?","Is this a catalog or custom product?"],
  packaging:[["preApproval","packagingSpec"],"Изменение клея касается упаковки?","Does the adhesive change affect packaging?"],
  supplier:[["purchasing","pir","sourceList","preApproval"],"Меняется или добавляется поставщик?","Is a supplier changing or being added?"],
  purchased:[["purchasing","pir"],"Позицию закупают у поставщика?","Is this item purchased externally?"],
  dimensions:[["verifySap"],"Меняются габариты упаковки?","Are packaging dimensions changing?"],
  pgs:[["packagingSpec","packagingSpecApproval","packagingSpecRelease"],"Нужно создать или обновить PGS?","Create or revise the packaging specification?"],
  drawing:[["drawings","drawingApproval","verifySap"],"Нужно создать или изменить чертёж?","Create or revise the drawing?"],
  depletion:[["stock","planning"],"Нужно сначала израсходовать запасы?","Must current stock be used up first?"],
  openOrders:[["planning"],"Затронуты открытые производственные заказы?","Are open production orders affected?"],
  cost:[["costRoll"],"Меняется стандартная себестоимость?","Is the standard cost changing?"],
  customerRequirements:[["customerImpact","customerNotificationDraft","customerSignoff"],"Есть особые требования клиента?","Are there special customer requirements?"],
  customerNotice:[["customerNotification","customerNotificationDraft","customerNotificationApproval"],"PM подтвердил необходимость письма клиенту?","Did PM confirm a customer letter is needed?"],
  customerConsent:[["customerSignoff"],"Нужно письменное согласие клиента?","Is written customer approval required?"],
};

// A direct decision only concerns the step named here. A change of supplier
// or depletion schedule alone cannot waive or mandate a formal review.
const stepTopics={
  purchasingReview:[["purchasing"],"Нужен Purchasing Review?","Is Purchasing Review required?",
    "Учти изменения условий закупки и открытых PO.","Consider changes to purchasing terms and open POs."],
  planningReview:[["planning"],"Нужен Planning Review?","Is Planning Review required?",
    "Учти остатки, дату перехода и производственные заказы.","Consider stock, changeover timing and production orders."],
  bom:[["bom"],"Нужна проверка BOM?","Is a BOM check needed?",
    "Состав, количество или срок действия компонента.","Component, quantity or effective date."],
  sap:[["sap"],"Нужно обновить SAP?","Does SAP need updating?",
    "Уточни, меняются ли данные в системе.","Check whether system records change."],
  verifySap:[["verifySap"],"Нужно сверить данные в SAP?","Is verification in SAP needed?",
    "Сверка записи и её изменение учитываются отдельно.","Verification and editing are separate steps."],
  spec:[["spec"],"Изменить спецификацию изделия?","Revise the product specification?",
    "Изменение спецификации изделия учитывается отдельно от PGS.","Product specifications are separate from packaging specifications."],
  signPgs:[["packagingSpecApproval"],"Нужны подписи для PGS?","Does the PGS need signatures?",
    "Для согласования действующей или новой ревизии.","For approval of the current or revised packaging specification."],
  signDrawing:[["drawingApproval"],"Нужна подпись на чертеже?","Does the drawing need sign-off?",
    "Подпись учитывается отдельно от выпуска чертежа.","Sign-off is separate from issuing the drawing."],
  signSpec:[["specApproval"],"Нужно согласовать спецификацию?","Does the specification need approval?",
    "Проверяем подписи для выбранной ревизии.","Check sign-off for the selected revision."],
};

const choices={
  productType:[["catalog","Каталожное","Catalog"],["custom","Заказное","Custom"]],
  customerNotice:[["yes","Нужно письмо","Letter required"],["no","Письмо исключено","Letter waived"]],
};
const yesNo=[["yes","Да","Yes"],["no","Нет","No"]];
const definitions={...topics,...stepTopics};
function question(id,answers) {
  const [targets,ru,en]=definitions[id];
  const options=(choices[id] || yesNo).map(([value,ru,en])=>({value,label:t(ru,en)}));
  const answer=answers && Object.hasOwn(answers,id) ? answers[id] : "";
  const value=options.some(o=>o.value===answer) ? answer : "";
  return {id,label:t(ru,en),targets:[...targets],options,value};
}

export function allAnswerLabels(answers,available) {
  const ids=available && new Set(available.map(q=>q.id));
  const result=[];
  for (const id of Object.keys(definitions)) {
    if (!answers || !Object.hasOwn(answers,id) || ids && !ids.has(id)) continue;
    const q=question(id,answers);
    if (q.value) result.push({id,question:q.label,value:q.value,label:q.options.find(o=>o.value===q.value).label});
  }
  return result;
}

const undecided=item=>item && !item.reviewRule && !item.waiverBlocked &&
  !item.conflict && !item.recheck && !item.manual && ["check","likely"].includes(item.status);

// Ask for a decision only if there is an actual unresolved step. Never infer
// that work was completed. Retain an earlier answer for editing if a model
// changes its suggestion, but defer to the current sheet and binding rules.
export function clarifySteps(clarification,answers,items,signals=[]) {
  const {questions}=clarification;
  for (const [id,[[action],,,whyRu,whyEn]] of Object.entries(stepTopics)) {
    const item=items.get(action);
    if (questions.some(q=>q.id===id) || item?.reviewRule || item?.waiverBlocked ||
        signals.some(s=>s.action===action && s.state!=="unclear")) continue;
    const q=question(id,answers);
    if (!q.value && (!undecided(item) || clarification.effects.some(e=>e.id===action && e.status!=="check"))) continue;
    questions.push({...q,why:t(whyRu,whyEn)});
    if (!q.value) continue;
    const required=q.value==="yes";
    const departments=action==="purchasing" ? ["Purchasing"] : action==="planning" ? ["Planning"] : [];
    // A direct decision answers a prior "check" from supplier or order
    // scope. Keep contradictory firm answers visible for reconciliation.
    clarification.effects=clarification.effects.filter(e=>e.id!==action || e.status!=="check");
    clarification.effects.push({questionId:id,id:action,status:required ? "required" : "notRequired",departments,
      reason:required ? t("По твоему ответу этот шаг нужен.","You confirmed this step is required.") :
        t("По твоему ответу этот шаг не нужен.","You confirmed this step is not required.")});
  }
}

// Rank only answers that could change the current plan. Preserve canonical
// ordering for validation, edits, resets and the plan revision fingerprint.
export function focusQuestions(questions,work) {
  const candidates=[];
  const priority=["purchasingReview","planningReview","productType","packaging","bom","sap","pgs","drawing",
    "spec","signPgs","signDrawing","signSpec","customerNotice","customerConsent","dimensions","verifySap"];
  for (const q of questions) {
    if (q.value || !q.targets?.length) continue;
    const target=work.get(q.targets[0]);
    if (target && !undecided(target)) continue;
    if (!target && !["productType","packaging","supplier","purchased","depletion","pgs","drawing","customerNotice","customerConsent"].includes(q.id)) continue;
    if (q.id==="verifySap" && questions.some(other=>other.id==="dimensions" && !other.value)) continue;
    const index=priority.indexOf(q.id);
    const weight=target ? 0 : 20;
    candidates.push({id:q.id,order:weight+(index===-1 ? priority.length : index)});
  }
  const top=candidates.sort((a,b)=>a.order-b.order).slice(0,2).map(q=>q.id);
  return questions.map(q=>({...q,rank:top.indexOf(q.id)+1}));
}

// Questions are about this request. An old case, a contact name or a blank
// checkbox cannot supply an answer. Only return questions relevant to the
// original request so edits and resets can be validated against the same set.
export function clarify(row,answers={},signals) {
  const result={row:{...row},questions:[],effects:[],impacts:[]};
  const text=clean(String(row.description || "").split(/^\s*(?:>|from:|от:|-{2,}\s*(?:original message|forwarded))/imu,1)[0]).replaceAll("ё","е");
  const topic=classify({...row,description:text}).id;
  if (!text || clean(row.ecnType)==="system" || ["csd","inspection-release","inspection-flag","cgs-new"].includes(topic)) return result;
  const intake=detectImpacts(row);
  const known=id=>intake.some(i=>i.id===id && !i.conditional);
  const any=(...ids)=>intake.some(i=>ids.includes(i.id));
  const blocked=suppressedActions(row);
  const facts=signals ?? actionEvidence(row);
  const settled=id=>blocked.has(id) || facts.some(s=>s.action===id && ["requested","pending","completed","notRequired"].includes(s.state));
  const field=name=>clean(row.fields?.find(f=>clean(f.title)===name)?.value);
  const when=clean(row.implementation) || field("effective when");
  const pack=any("packaging") || (!blocked.has("packagingSpec") && ["pack","new-pack"].includes(topic));
  const pgs=any("packagingSpec");
  const material=any("component","adhesive");
  const lifeCycle=any("discontinue","reactivate") || topic==="delete";
  const production=any("routing","rate");
  const sourcing=any("vendor","purchased");
  const physical=pack || material || any("formFitFunction");
  const changes=physical || lifeCycle || sourcing;
  function ask(id,whyRu,whyEn) {
    const q=question(id,answers);
    result.questions.push({...q,why:t(whyRu,whyEn)});
    return q.value;
  }
  function effect(questionId,id,status,ru,en,departments=[]) {
    // A direct PM decision supersedes the more general suggestion to check terms.
    if (status!=="check") result.effects=result.effects.filter(e=>e.id!==id || e.status!=="check");
    result.effects.push({questionId,id,status,reason:t(ru,en),departments});
  }
  function factor(id,ru,en) {
    if (known(id)) return;
    const {label}=impactCatalog().find(f=>f.id===id);
    result.impacts.push({id,label,source:"answer",quote:t(ru,en),conditional:false});
  }

  if ((physical || pgs || production || any("vendor","newItem","cost") || topic==="alternate") && !variant(row,text)) {
    const type=ask("productType","Тип изделия определяет строку матрицы согласования.","The product type determines which approval matrix row applies.");
    if (type) result.row.productType=type;
  }

  if (any("adhesive") && !pack && !pgs && !/\b(?:packaging|package|cartons?|labels?)\b|упаковк|этикетк/u.test(text)) {
    const value=ask("packaging",
      "От этого зависит проверка PGS и выбор маршрута.","This determines whether to check the PGS and packaging approval route.");
    if (value) result.row.clarifiedPackaging=value==="yes";
    if (value==="yes") factor("packaging","Изменение клея в упаковке","Packaging adhesive change");
  }

  if ((pack || material || topic==="alternate-change") && !known("vendor") && !known("inHouse") &&
      !blocked.has("sourceList") && !vendorKnown.some(re=>re.test(text))) {
    const value=ask("supplier",
      "Проверим маршрут для смены источника поставки и закупочные данные.","Check the sourcing approval route and purchasing records.");
    if (value) result.row.clarifiedVendor=value==="yes";
    if (value==="yes") {
      factor("vendor","Смена или добавление поставщика","Supplier change or addition");
      effect("supplier","purchasing","check","Сверь открытые PO при смене поставщика.",
        "Review open purchase orders for the supplier change.",["Purchasing"]);
    }
  } else if ((lifeCycle || any("newItem","mro")) && !sourcing && !known("inHouse") &&
             !settled("purchasing") && !/\b(?:not purchased|no external purchas\w*)\b|без закупок/u.test(text)) {
    const value=ask("purchased",
      "Для закупаемой позиции нужно сверить закупочные записи и открытые PO.",
      "For purchased items check purchasing records and open orders.");
    if (value==="yes") factor("purchased","Внешняя закупка","Purchased item");
    // No external procurement of the item does not exclude bought-in components.
    if (value==="no") effect("purchased","purchasing","check","Позицию не закупают извне. Уточни, затронуты ли закупаемые компоненты.",
      "The item is not purchased externally. Check whether purchased components are affected.",["Purchasing"]);
  }

  if (pack && !dimensionsKnown.some(re=>re.test(text))) {
    const value=ask("dimensions",
      "Размеры влияют на данные SAP и схему укладки.","Dimensions affect SAP data and the stacking pattern.");
    if (value==="yes") effect("dimensions","verifySap","required","Сверь новые габариты упаковки и единицы измерения в SAP.",
      "Verify the new packaging dimensions and units in SAP.");
  }
  if ((pack || any("artwork")) && !known("packagingSpec") && !settled("packagingSpec")) {
    const value=ask("pgs",
      "Для новой ревизии отдельно проверим подписи и выпуск PGS.","For a new PGS revision, check signatures and release separately.");
    if (value==="yes") {
      factor("packagingSpec","Создать или обновить PGS","Create or revise PGS");
      effect("pgs","packagingSpec","required","Подготовь актуальную ревизию PGS.","Prepare the current PGS revision.");
    } else if (value==="no") {
      effect("pgs","packagingSpec","notRequired","Новая ревизия PGS не нужна.","No new PGS revision is needed.");
    }
  }
  if ((physical || any("vendor")) && !known("drawing") && !settled("drawings")) {
    const value=ask("drawing",
      "Уточним работу Engineering и проверку ревизии.","This identifies drawing work and revision checks for Engineering.");
    if (value==="yes") {
      factor("drawing","Создать или обновить чертёж","Create or revise the drawing");
      effect("drawing","drawings","required","Согласуй новую ревизию с Engineering.","Coordinate the drawing revision with Engineering.",["Engineering"]);
    } else if (value==="no") {
      effect("drawing","drawings","notRequired","Изменение чертежа не требуется.","No drawing change is needed.");
    }
  }
  if ((changes || any("artwork")) && !known("depletion") && !settled("stock") &&
      !/\b(?:immediate(?:ly)?|no (?:stock|inventory) (?:left|remaining)|no (?:need to )?(?:use up|depletion)|without depletion)\b|немедленно|сразу|без (?:исчерпания|расходован)/u.test(when+" "+text)) {
    const value=ask("depletion",
      "Проверим остатки и дату перехода с Planning.","Check remaining stock and changeover timing with Planning.");
    if (value==="yes") {
      factor("depletion","Переход после исчерпания запасов","Change after stock depletion");
      effect("depletion","stock","required","Подтверди остатки и момент перехода с Planning.",
        "Confirm remaining stock and the changeover date with Planning.",["Planning"]);
    }
  }
  if ((production || lifeCycle) && !settled("planning") &&
      !/\bopen (?:production |work )?orders?\b|открыт\p{L}* (?:производственн\p{L}* )?заказ/u.test(text)) {
    const value=ask("openOrders",
      "Для открытых заказов нужно проверить применимость изменения.","Check which open orders need the change.");
    if (value==="yes") effect("openOrders","planning","check","Уточни с Planning, какие заказы перевести на новые условия.",
      "Ask Planning which open orders need to move to the new conditions.",["Planning"]);
  }
  if ((production || material || known("vendor")) && !known("cost") && !settled("costRoll") &&
      !/\b(?:no (?:change (?:to|in) )?(?:standard )?cost|costs? (?:will not change|unchanged))\b|себестоимост\p{L}* не меня/u.test(text)) {
    const value=ask("cost",
      "Влияние на себестоимость стоит сверить с Finance.","Confirm the cost impact with Finance.");
    if (value==="yes") {
      factor("cost","Изменение стандартной себестоимости","Standard cost change");
      effect("cost","costRoll","check","Уточни необходимость пересчёта себестоимости.","Check whether a cost roll is needed.",["Finance"]);
    }
  }

  if ((changes || any("artwork","shelfLife")) && !known("customerApproval") && !known("customerNotification") &&
      !settled("customerNotification") && !settled("customerSignoff") &&
      !/\b(?:special|specific) customer (?:requirements?|terms)\b|\bcustomer[- ]specific requirements?\b|особ\p{L}* требовани\p{L}* (?:заказчик|клиент)/u.test(text)) {
    const value=ask("customerRequirements",
      "Условия заказчика могут потребовать уведомления или письменного согласия.",
      "Customer terms may call for notice or written consent.");
    if (value==="yes") {
      effect("customerRequirements","customerImpact","required","Проверь условия клиента вместе с PM.",
        "Review the customer terms with PM.",["Product Management"]);
      if (!settled("customerNotificationDraft")) effect("customerRequirements","customerNotificationDraft","check","Уточни у PM необходимость письма и тип формы.",
        "Ask PM whether a letter is needed and which form applies.",["Product Management"]);
      effect("customerRequirements","customerSignoff","check","Сверь пункт договора о предварительном согласии клиента.",
        "Check the contractual requirement for prior customer consent.");
    }
  }
  if (lifeCycle && !settled("customerNotification") && !known("customerNotification")) {
    const value=ask("customerNotice",
      "Сохрани подтверждённое решение PM. При отсутствии решения оставь вопрос открытым.",
      "Record the confirmed PM decision. Leave unanswered if still pending.");
    if (value==="yes") {
      factor("customerNotification","Требуется уведомление клиента","Customer notification required");
      effect("customerNotice","customerNotification","required","PM подтвердил необходимость уведомления клиента.",
        "PM confirmed that customer notification is required.",["Product Management"]);
    } else if (value==="no") {
      for (const id of ["customerNotificationDraft","customerNotificationApproval","customerNotification"])
        if (!settled(id)) effect("customerNotice",id,"notRequired","PM подтвердил, что письмо не требуется.",
          "PM confirmed that a customer letter is not needed.");
    }
  }
  if (any("customerNotification") && !known("customerApproval") && !settled("customerSignoff")) {
    const value=ask("customerConsent",
      "Отправка уведомления и согласие клиента учитываются отдельно.","Notification delivery and customer approval are tracked separately.");
    if (value==="yes") {
      factor("customerApproval","Получить согласие клиента","Obtain customer approval");
      effect("customerConsent","customerSignoff","required","Сохрани подтверждение согласия клиента.","Record the customer's written approval.");
    } else if (value==="no") {
      effect("customerConsent","customerSignoff","notRequired","Письменное согласие не требуется.","Written approval is not needed.");
    }
  }
  return result;
}
