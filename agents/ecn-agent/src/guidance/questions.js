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
  const yesNo=[{value:"yes",label:t("Да","Yes")},{value:"no",label:t("Нет","No")}];
  function ask(id,ru,en,whyRu,whyEn,options=yesNo) {
    const answer=answers && Object.hasOwn(answers,id) ? answers[id] : "";
    const value=options.some(o=>o.value===answer) ? answer : "";
    result.questions.push({id,label:t(ru,en),why:t(whyRu,whyEn),options,value});
    return value;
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
    const type=ask("productType","Изделие каталожное или заказное?","Is this a catalog or custom product?",
      "Тип изделия определяет строку матрицы согласования.","The product type determines which approval matrix row applies.",
      [{value:"catalog",label:t("Каталожное","Catalog")},{value:"custom",label:t("Заказное","Custom")}]);
    if (type) result.row.productType=type;
  }

  if (any("adhesive") && !pack && !pgs && !/\b(?:packaging|package|cartons?|labels?)\b|упаковк|этикетк/u.test(text)) {
    const value=ask("packaging","Изменение клея касается упаковки?","Does the adhesive change affect packaging?",
      "От этого зависит проверка PGS и выбор маршрута.","This determines whether to check the PGS and packaging approval route.");
    if (value) result.row.clarifiedPackaging=value==="yes";
    if (value==="yes") factor("packaging","Изменение клея в упаковке","Packaging adhesive change");
  }

  if ((pack || material || topic==="alternate-change") && !known("vendor") && !known("inHouse") &&
      !blocked.has("sourceList") && !vendorKnown.some(re=>re.test(text))) {
    const value=ask("supplier","Меняется ли поставщик или добавляется новый?","Is the supplier changing or is a new supplier being added?",
      "Проверим маршрут для смены источника поставки и закупочные данные.","Check the sourcing approval route and purchasing records.");
    if (value) result.row.clarifiedVendor=value==="yes";
    if (value==="yes") {
      factor("vendor","Смена или добавление поставщика","Supplier change or addition");
      effect("supplier","purchasing","check","Сверь открытые PO при смене поставщика.",
        "Review open purchase orders for the supplier change.",["Purchasing"]);
    }
  } else if ((lifeCycle || any("newItem","mro")) && !sourcing && !known("inHouse") &&
             !settled("purchasing") && !/\b(?:not purchased|no external purchas\w*)\b|без закупок/u.test(text)) {
    const value=ask("purchased","Позицию закупают у внешнего поставщика?","Is the item purchased from an external supplier?",
      "Для закупаемой позиции нужно сверить закупочные записи и открытые PO.",
      "For purchased items check purchasing records and open orders.");
    if (value==="yes") factor("purchased","Внешняя закупка","Purchased item");
    // No external procurement of the item does not exclude bought-in components.
    if (value==="no") effect("purchased","purchasing","check","Позицию не закупают извне. Уточни, затронуты ли закупаемые компоненты.",
      "The item is not purchased externally. Check whether purchased components are affected.",["Purchasing"]);
  }

  if (pack && !dimensionsKnown.some(re=>re.test(text))) {
    const value=ask("dimensions","Меняются ли габариты упаковки?","Are the packaging dimensions changing?",
      "Размеры влияют на данные SAP и схему укладки.","Dimensions affect SAP data and the stacking pattern.");
    if (value==="yes") effect("dimensions","verifySap","required","Сверь новые габариты упаковки и единицы измерения в SAP.",
      "Verify the new packaging dimensions and units in SAP.");
  }
  if ((pack || any("artwork")) && !known("packagingSpec") && !settled("packagingSpec")) {
    const value=ask("pgs","Нужно создать или обновить спецификацию упаковки?","Does the packaging specification need creation or revision?",
      "Для новой ревизии отдельно проверим подписи и выпуск PGS.","For a new PGS revision, check signatures and release separately.");
    if (value==="yes") {
      factor("packagingSpec","Создать или обновить PGS","Create or revise PGS");
      effect("pgs","packagingSpec","required","Подготовь актуальную ревизию PGS.","Prepare the current PGS revision.");
    } else if (value==="no") {
      effect("pgs","packagingSpec","notRequired","Новая ревизия PGS не нужна.","No new PGS revision is needed.");
    }
  }
  if ((physical || any("vendor")) && !known("drawing") && !settled("drawings")) {
    const value=ask("drawing","Нужно создать или изменить инженерный чертёж?","Does an engineering drawing need creation or revision?",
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
    const value=ask("depletion","Нужно сначала израсходовать текущие запасы?","Must current stock be used up before the change?",
      "Проверим остатки и дату перехода с Planning.","Check remaining stock and changeover timing with Planning.");
    if (value==="yes") {
      factor("depletion","Переход после исчерпания запасов","Change after stock depletion");
      effect("depletion","stock","required","Подтверди остатки и момент перехода с Planning.",
        "Confirm remaining stock and the changeover date with Planning.",["Planning"]);
    }
  }
  if ((production || lifeCycle) && !settled("planning") &&
      !/\bopen (?:production |work )?orders?\b|открыт\p{L}* (?:производственн\p{L}* )?заказ/u.test(text)) {
    const value=ask("openOrders","Есть затронутые производственные заказы?","Are open production orders affected?",
      "Для открытых заказов нужно проверить применимость изменения.","Check which open orders need the change.");
    if (value==="yes") effect("openOrders","planning","check","Уточни с Planning, какие заказы перевести на новые условия.",
      "Ask Planning which open orders need to move to the new conditions.",["Planning"]);
  }
  if ((production || material || known("vendor")) && !known("cost") && !settled("costRoll") &&
      !/\b(?:no (?:change (?:to|in) )?(?:standard )?cost|costs? (?:will not change|unchanged))\b|себестоимост\p{L}* не меня/u.test(text)) {
    const value=ask("cost","Меняется стандартная себестоимость?","Is the standard cost changing?",
      "Влияние на себестоимость стоит сверить с Finance.","Confirm the cost impact with Finance.");
    if (value==="yes") {
      factor("cost","Изменение стандартной себестоимости","Standard cost change");
      effect("cost","costRoll","check","Уточни необходимость пересчёта себестоимости.","Check whether a cost roll is needed.",["Finance"]);
    }
  }

  if ((changes || any("artwork","shelfLife")) && !known("customerApproval") && !known("customerNotification") &&
      !settled("customerNotification") && !settled("customerSignoff") &&
      !/\b(?:special|specific) customer (?:requirements?|terms)\b|\bcustomer[- ]specific requirements?\b|особ\p{L}* требовани\p{L}* (?:заказчик|клиент)/u.test(text)) {
    const value=ask("customerRequirements","Есть особые требования клиента к этому изменению?","Are there special customer requirements for this change?",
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
    const value=ask("customerNotice","Какое решение принял PM об уведомлении клиента?","What did PM decide about customer notification?",
      "Сохрани подтверждённое решение PM. При отсутствии решения оставь вопрос открытым.",
      "Record the confirmed PM decision. Leave unanswered if still pending.",
      [{value:"yes",label:t("Нужно письмо","Letter required")},{value:"no",label:t("Письмо исключено","Letter waived")}]);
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
    const value=ask("customerConsent","Нужно получить письменное согласие клиента?","Is written customer approval required?",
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
