import { t } from "../i18n.js";
import { classify } from "../rules/topics.js";
import { actionLabels } from "./actions.js";

// Factors describe the requested change. They are independent of the people
// actually assigned and the steps observed later in a discussion or status log.
const factors = {
  inspectionRelease:["Снятие флага после приёмки трёх партий","Release after three accepted lots",null],
  qualityText:["Изменение текста Quality","Quality text change",/\b(?:add|change|update|revise|remove|modify) (?:the |existing |following |below ){0,3}(?:quality|qa|qc) text\b|(?:измен|обнов|добав)\p{L}* текст (?:quality|контроля качества)/u],
  whereUsed:["Анализ применения материала","Where-used analysis",/\b(?:run|check|review|perform|provide|verify|need|prepare|conduct) (?:the |an? |current |new ){0,3}where[- ]used\b|проверить применяемость/u],
  classification:["Классификация материала","Material classification",/\b(?:chang\w*|correct\w*|updat\w*|add|modify|revis\w*) (?:\w+ ){0,4}(?:classification|material (?:class|group|type)|product hierarchy|commodity code)\b|(?:измен|обнов|исправ)\p{L}* классификаци/u],
  shelfLife:["Срок годности","Shelf life",/\b(?:shelf[- ]life|expiration dates?)\b|срок\p{L}* годност/u],
  adhesive:["Изменение клея","Adhesive change",/\b(?:(?:replac\w*|chang\w*|new|alternate|different|switch\w*|substitut\w*) (?:\w+ ){0,4}(?:adhesives?|glue)|(?:adhesive|glue) (?:change|replacement))\b|(?:смен|замен|измен)\p{L}* кле[яй]/u],
  component:["Замена компонента или изменение BOM","Component substitution or BOM change",/\b(?:boms?|bill of materials?|(?:replac\w*|substitut\w*|swap\w*|alternat\w*|chang\w*) (?:\w+ ){0,4}(?:components?|raw materials?)|component (?:replac\w*|substitution|change|swap))\b|замен\p{L}* (?:\p{L}+ ){0,3}компонент|измен\p{L}* состав\p{L}* издели/u],
  vendor:["Изменение источника поставки","Source of supply change",/\b(?:(?:new|different|second|secondary|alternate|alternative|additional|replace|change|switch|changing|switching|add) (?:of |to |the |our |an? ){0,3}(?:supplier|vendor|source)(?!['’]s\b| (?:item|part|material|address|information|name|text|code|number|id|no\.|#|contact|details?|pricing|price|proposal|quote|quality|drawing|packaging)\b)|(?:vendor|supplier|source) (?:change|switch|replacement)|move (?:to|from) (?:vendor|supplier)|(?:change|update) (?:the )?(?:vendor|supplier) from)\b|(?:замен|смен|поменя|нов)\p{L}* (?:\p{L}+ )?поставщик/u],
  depletion:["Переход после исчерпания запасов","Change after depletion",/\b(?:deplet\w* (?:of )?(?:(?:current|old|remaining|existing|all|the|on.hand) ){0,3}(?:stock|inventory|materials?|suppl(?:y|ies))|(?:stock|inventory|supply) (?:\w+ ){0,2}(?:deplet\w*|exhaust\w*|used up|consumed)|(?:use up|consume|run out of|use until exhausted) (?:\w+ ){0,3}(?:stock|inventory))\b|(?:после|по мере) (?:исчерпани|расходовани|использовани|выработк)\p{L}* (?:\p{L}+ ){0,2}(?:запас|остатк)/u],
  packaging:["Изменение упаковки","Packaging change",/\b(?:packaging (?:component|material|configuration|change|method|quantity|size|dimensions?)s?|(?:replac\w*|chang\w*|updat\w*|revis\w*|modif\w*|new|alternat\w*) (?:\w+ ){0,3}(?:packaging(?! (?:spec|artwork|label|logo))|cartons?|box(?:es)?|pack size|case pack|pallet pattern|pack configuration)|repackag\w*|palletization)\b|(?:замен|измен|обнов|нов)\p{L}* (?:\p{L}+ ){0,3}(?:упаковк|упаковочн|короб)|упаковочн\p{L}* (?:материал|компонент)/u],
  packagingSpec:["Спецификация упаковки","Packaging specification",/\b(?:pgs|(?:pack(?:age|aging|ing)?|pkg)[. -]*spec(?:ification)?s?)\b|спецификац\p{L}* (?:на )?упаковк|упаковочн\p{L}* спецификац/u],
  specification:["Спецификация изделия","Product specification",/\b(?:specs?|specifications?)\b|спецификац/u],
  artwork:["Этикетка или макет","Label or artwork",/\b(?:art ?work|rebrand\w*|branding|logos?|(?:add|change|revise|update|replace|remove|new) (?:\w+ ){0,3}labels?|label (?:text|format|change|update|content))\b|этикетк|макет|маркировк/u],
  drawing:["Инженерный чертёж","Engineering drawing",/\b(?:csds?|mfds?|dwgs?|drawings?|(?:create|revise|update|convert|request) (?:\w+ ){0,2}print(?! operation))\b|чертеж/u],
  routing:["Технологический маршрут","Manufacturing routing",/\b(?:routings?|work centers?)\b|технологическ\p{L}* маршрут|маршрут\p{L}* производств/u],
  rate:["Производственная норма","Production rate",/\b(?:(?:production|run|labor|machine|routing|throughput) rates?|(?:pieces|pcs|units|ea|cas) ?(?:per |\/)h(?:r|our)?)\b|норм\p{L}* выработк|производительност/u],
  cost:["Себестоимость","Item cost",/\b(?:cost roll\w*|roll (?:the )?costs?|(?:standard|unit|material|production|manufacturing) costs?|cost (?:increase|decrease|reduction|change)|(?:recalculat\w*|chang\w*|increas\w*|decreas\w*|adjust\w*|updat\w*) (?:the )?costs?)\b|себестоимост/u],
  price:["Цены","Pricing",/\b(?:(?:sales?|list|supplier|purchase|vendor|selling) prices?|price (?:changes?|increase|decrease|list)|(?:load|end|update|add|change|revise|remove|new) (?:the )?(?:prices?|pricing))\b|(?:измен|обнов|нов|продажн|закупочн)\p{L}* цен[ауы]/u],
  inspection:["Входной контроль","Incoming inspection",/\b(?:incoming inspection|inspection (?:text|flag)|post to insp\.? stock|first (?:three|3) lots?|(?:three|3) (?:manufacturing |production )?lots? (?:have been )?accepted)\b|входн\p{L}* контрол/u],
  qaBlock:["Блокировка Quality","Quality block",/\b(?:qa|quality|q)[ -](?:block\w*|hold)\b|блокировк\p{L}* (?:качества|qa)/u],
  poText:["Текст заказа на закупку","Purchase order text",/\b(?:p\.?o\.?|purchase order)[ -](?:tab )?text\b|текст\p{L}* заказа на закупк/u],
  newItem:["Новый материал","New material",/\b(?:new (?:\w+ ){0,3}(?:materials?|part numbers?|items?|products?|skus?)|(?:create|set ?up|assign|issue|generate) (?:an? |new |the |attached |cgs |mro ){0,4}(?:materials?|items?|part numbers?|skus?|products?))\b|нов\p{L}* (?:материал|издели|артикул|номер материал)/u],
  discontinue:["Прекращение выпуска","Discontinuation",/\b(?:discontinu\w*|obsolet\w*|phase[- ]out|hard delet\w*|(?:dchain|status) (?:56|57))\b|сня\p{L}* с (?:производств|выпуск)|прекращени\p{L}* выпуск/u],
  reactivate:["Возобновление выпуска","Reactivation",/\b(?:re[- ]?activat\w*|reinstate|unobsolete)\b|возобнов\p{L}* (?:производств|выпуск)/u],
  formFitFunction:["Форма, посадка или функция","Form, fit or function",/\b(?:form[, /]+fit[, /]+(?:(?:or|and|&) )?function|(?:change|modify|alter) (?:the )?(?:form|fit|function) of (?:the )?(?:product|item)|fff change)\b|измен\p{L}* (?:формы|функции|посадки) издели/u],
  customerApproval:["Согласие клиента","Customer approval",/\b(?:customer (?:approval|signature|sign[ -]?off)|(?:approval|signature|sign[ -]?off) (?:by|from) (?:the )?customer)\b|(?:согласи|согласовани|подпис)\p{L}* (?:с |от )?(?:заказчик|клиент)/u],
  customerNotification:["Уведомление клиента","Customer notification",/\b(?:customer (?:notification|letter|notice)s?|notify (?:the |our )?customers?|notifications? to (?:the )?customers?)\b|уведом\p{L}* (?:для )?(?:клиент|заказчик)/u],
  planning:["Проверка планирования","Planning review",/\bplanning review\b|проверк\p{L}* планировани/u],
  purchasing:["Проверка закупок","Purchasing review",/\bpurchasing review\b|проверк\p{L}* закупок/u],
  purchased:["Закупаемая позиция","Purchased item",/\b(?:purchased|purchasable|buy[- ]out|bought[- ]in|externally (?:procured|sourced)|purchasing info record|pir|source list|procured from|purchase from|to be purchased)\b|закупаем\p{L}* (?:материал|позици|компонент)|внешн\p{L}* закупк/u],
  inHouse:["Собственное производство","In-house production",/\b(?:in[- ]?house|(?:manufactur\w*|produc\w*|made) internally|internally (?:made|manufactur\w*|produc\w*)|own production)\b|собственн\p{L}* производств|производ\p{L}* внутри/u],
  mro:["Материал MRO","MRO material",/\b(?:mro|store ?room addition|stock ?room addition)\b|материал\p{L}* мро/u],
  cgs:["Заказ CGS","CGS order",/\b(?:cgs|custom glass shop)\b/u],
};

export function impactCatalog() {
  return Object.entries(factors).map(([id,[ru,en]])=>({id,label:t(ru,en)}));
}

export const impactActionLabels=Object.freeze({
  bom:["Сверить состав BOM","Check the BOM"],
  whereUsed:["Проверить применение компонента","Run where-used"],
  pir:["Проверить закупочную запись PIR","Verify the purchasing info record"],
  sourceList:["Проверить Source List","Check the source list"],
  stock:["Проверить остатки и заказы","Check stock and orders"],
  inspection:["Сверить входной контроль","Verify incoming inspection"],
  drawingApproval:["Проверить согласование чертежа","Check drawing approval"],
  qaBlock:["Сверить блокировку QA","Check the QA block"],
  poText:["Проверить текст заказа","Verify purchase order text"],
  routing:["Сверить технологический маршрут","Verify manufacturing routing"],
  verifySap:["Проверить результат в SAP","Verify the saved SAP data"],
  customerImpact:["Проверить влияние на клиентов","Check customer impact"],
});


const normalize=s=>String(s??"").normalize("NFKC").toLowerCase().replaceAll("ё","е").trim();
const negate=/\b(?:no|never|do not|does not|not to|not (?:a |applicable|required|needed|necessary|changing|requested|purchased|approved)|without|waived|cancel(?:led|ed)?|skip|unnecessary|unchanged|remains? the same|for reference only)\b|(?:^|\s)(?:не (?:надо|нужно|требу\p{L}*|меня\p{L}*|измен\p{L}*|обнов\p{L}*|закуп\p{L}*|отправ\p{L}*)|без|отмен\p{L}*)/u;
const uncertain=/\?|\b(?:if|unless|should we|whether|consider|may|might|possibly|proposed|proposal|potential|evaluate|depends on)\b|если|возможно|проверить необходимость|нуж\p{L}* ли/u;
const edit=/\b(?:replac\w*|chang\w*|updat\w*|revis\w*|modify|creat\w*|add|set ?up|remove|correct|new|reduc\w*|increas\w*|decreas\w*|issue|prepar\w*|convert|generat\w*|adjust|switch|clear|lift|set|release)\b|измен|обнов|созда|замен|смен|добав|установ|снять|сняти|убрать|исправ|нов[а-я]+/u;
const signature=/\b(?:approval|approve|sign[ -]?off|sign|signature)\b|подпис|согласова|утверд/u;
const datedUpdate=/^(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d\d-\d\d)\s*[-–—:]|^(?:sent for approval|completed and closed|approved by|previous ecn|prior ecn|per previous ecn|from:|>)/u;
const reference=/\b(?:reference only|for reference|refer to|see attached|as per attached|existing (?:csd|mfd) only|unchanged|for information only)\b|для справки/u;
const combined=/\b(?:purchasing\s*[/&]\s*planning|planning\s*[/&]\s*purchasing)\b/u;
const vendorText=/\b(?:vendor|supplier) (?:name|address|code|id|number|part|text|material|information|info|contact|price)\b/u;

function scan(row,verifiedRelease=false) {
  const found=new Map(),excluded=new Set();
  const type=normalize(row.ecnType);
  const effective=row.implementation || row.fields?.find(f=>normalize(f.title)==="effective when")?.value;
  function inspect(phrase,source,conditional) {
    const quote=String(phrase).replace(/(?:https?:\/\/|www\.)\S+|@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b|@[\p{L}\d_.-]+/giu,"[…]")
      .replace(/\s+/g," ").trim();
    if (!quote) return;
    const text=normalize(quote).replaceAll("’","'").replaceAll("n't"," not")
      .replace(/\bpurchase(?=\s+reviews?\b)/g,"purchasing");
    if (datedUpdate.test(text)) return;
    const has=id=>factors[id][2].test(text);
    // "Three lots accepted without defects" describes the result, not a
    // waiver of an incoming inspection update requested in the same clause.
    const negated=negate.test(text.replace(/\b(?:without|no) (?:any )?(?:defects?|issues?|problems?|failures?)\b/g,""));
    const tentative=conditional || uncertain.test(text);
    for (const [id,[ru,en,pattern]] of Object.entries(factors)) {
      if (!pattern) continue;
      if (source!=="description" && !["depletion","customerApproval"].includes(id)) continue;
      const match=pattern.exec(text);
      if (!match) continue;
      if (id==="specification" && has("packagingSpec") && !/\b(?:customer|product|material) specs?\b/.test(text)) continue;
      if (id==="vendor" && (has("poText") || vendorText.test(text)) && !/\b(?:alternate supplier|switch from|switch to)\b/.test(text)) continue;
      if (id==="drawing" && has("poText") && !/\b(?:create|revise|change|update) (?:the )?(?:drawing|csd|mfd)\b/.test(text)) continue;
      if (id==="qaBlock" && (has("inspection") || /\b(?:lot|lots|accepted)\b/.test(text)) && /without|received/.test(text)) continue;
      if (["purchasing","planning"].includes(id) && combined.test(text)) continue;
      if (["mro","cgs","newItem"].includes(id) && type!=="new" && !/\b(?:creat\w*|set ?up|new)\b|нов\p{L}*|созда/u.test(text)) continue;
      if (id==="newItem" && /\b(?:new (?:vendor|supplier|replacement|alternate|alternative|existing)|reactivat\w*)\b/.test(text)) continue;
      if (id==="discontinue" && /\b(?:obsolete|discontinue) (?:the )?(?:drawings?|prints?|specifications?|csd|mfd)\b/.test(text)) continue;
      if (negated && !tentative) { excluded.add(id); continue; }
      if (reference.test(text) && !edit.test(text)) continue;
      if (["drawing","packagingSpec","specification","artwork","routing"].includes(id) &&
          !edit.test(text) && !signature.test(text) && !/\b(?:drawing request|print request|needed|requested|routing correction)\b/.test(text)) continue;
      const start=Math.max(0,match.index-75);
      const item={id,label:t(ru,en),source,quote:quote.slice(start,start+220),
        conditional:tentative};
      const prior=found.get(id);
      // A later explicit operation is more informative than a bare mention
      // (e.g. three accepted lots, then a request to lift the inspection flag).
      if (!prior || (prior.conditional && !tentative) ||
          (prior.conditional===tentative && edit.test(text) && !edit.test(normalize(prior.quote))))
        found.set(id,item);
    }
  }
  const description=String(row.description??"").split(/^\s*(?:>|from:|от:|-{2,}\s*(?:original message|forwarded))/imu,1)[0];
  // "Does not require the flag" is an instruction to remove it in the
  // coordinator's narrow accepted-lots case. Keep that cohort separate.
  if (type==="change" && (verifiedRelease || classify({description,ecnType:type}).id==="inspection-release")) {
    const [ru,en]=factors.inspectionRelease;
    found.set("inspectionRelease",{id:"inspectionRelease",label:t(ru,en),source:"description",
      quote:description.trim().slice(0,220),conditional:false});
    inspect(effective,"Effective When",false);
    return {impacts:[...found.values()],excluded};
  }
  for (const sentence of description.split(/(?<=[.!?])\s+|[\n;]+/u)) {
    if (datedUpdate.test(normalize(sentence))) continue;
    const conditional=uncertain.test(normalize(sentence));
    for (const part of sentence.split(/\s+(?:but|however|whereas|но|однако)\s+|(?:,\s*|\s+(?:and|и)\s+)(?=(?:only )?(?:please |do not |without |no |if |add |create |change |replace |update |revise |modify |remove |(?:planning|purchasing) review (?:is )?(?:not |required|needed)|не |без |замен|измен|обнов|созда))/iu))
      inspect(part,"description",conditional);
  }
  inspect(effective,"Effective When",false);
  for (const id of excluded) if (found.has(id)) found.get(id).conditional=true;
  return {impacts:[...found.values()],excluded};
}

export const detectImpacts=(row,verifiedRelease)=>scan(row,verifiedRelease).impacts;

const labels={...actionLabels,...impactActionLabels};
const stages={
  review:new Set(["planning","purchasing","purchasingPlanning","pricing","drawingApproval","packagingSpecApproval","packagingSpecRelease","specApproval"]),
  notification:new Set(["customerImpact","customerNotificationDraft","customerNotificationApproval","customerNotification","customerSignoff"]),
  closure:new Set(["verifySap"]),
};
export const stageOf=id=>Object.keys(stages).find(stage=>stages[stage].has(id)) || "implementation";
const requires={
  component:["bom","whereUsed"],vendor:["pir","sourceList"],drawing:["drawings","drawingApproval"],
  packagingSpec:["packagingSpec","packagingSpecApproval","packagingSpecRelease"],
  packaging:["packagingSpec","packagingSpecApproval"],specification:["spec","specApproval"],
  inspection:["inspection"],qaBlock:["qaBlock"],poText:["poText"],price:["pricingUpdate","pricing"],whereUsed:["whereUsed"],
  routing:["routing"],rate:["productionRate"],
  customerNotification:["customerNotificationDraft","customerNotificationApproval","customerNotification"],
  customerApproval:["customerSignoff"],planning:["planning"],purchasing:["purchasing"],cost:["costRoll"],
};


// Suppression applies to inferred work only. Conflicting instructions for the
// same factor remain visible as checks, never as mandatory or completed work.
export function suppressedActions(row) {
  const {excluded,impacts}=scan(row);
  const ids=new Set(impacts.map(i=>i.id));
  const blocked=new Set([...excluded].flatMap(k=>requires[k] || []));
  for (const id of ids) {
    // A change to the packaging alone does not override "PGS not required".
    if (id==="packaging" && excluded.has("packagingSpec")) continue;
    for (const action of requires[id] || []) blocked.delete(action);
  }
  if (impacts.some(i=>i.id==="inHouse" && !i.conditional) &&
      !["purchased","vendor","purchasing"].some(k=>ids.has(k))) {
    for (const k of ["pir","sourceList","purchasing"]) blocked.add(k);
  }
  return blocked;
}

export function impactRules(impacts,row,sections=[]) {
  const result=[],blocked=suppressedActions(row);
  const handbook=new Set(sections.map(s=>s.id));
  for (const impact of impacts) {
    const {id:impactId,conditional,source}=impact;
    const text=normalize(impact.quote);
    const active=edit.test(text), signed=signature.test(text);
    function add(id,n,ru,en,departments=[],request=false,mandate=false) {
      if (blocked.has(id)) return;
      const ref="kb:handbook:"+n;
      const cited=n && handbook.has(ref);
      const required=!conditional && (request || (mandate && cited));
      result.push({id,label:t(...labels[id]),impactId,stage:stageOf(id),
        status:required ? "required" : "check",reason:t(ru,en),departments,source:cited ? ref : source});
    }
    const impactCheck=()=>add("customerImpact",48,
      "Уточни с PM затронутые изделия, клиентов, продажи и открытые заказы до решения о письме.",
      "Check affected products, customers, sales and open orders with PM before deciding on a letter.",["Product Management"]);
    const purchasing=()=>add("purchasing",30,"Проверь с Purchasing условия закупки и затронутые открытые PO.",
      "Ask Purchasing to verify buying terms and affected open POs.",["Purchasing"]);
    const planning=()=>add("planning",null,"Уточни у Planning дату перехода, остатки и влияние на открытые производственные заказы.",
      "Check the changeover date, inventory and open production orders with Planning.",["Planning"]);
    const cost=()=>add("costRoll",34,"Сверь влияние на стандартную себестоимость и необходимость перерасчёта.",
      "Check the effect on standard cost and whether a cost roll is needed.",["Finance"]);
    const pgs=()=>add("packagingSpec",39,"Сверь PGS с упаковочными компонентами, количеством, единицами и укладкой.",
      "Compare the PGS with packaging components, quantities, units and stacking.");
    const pir=(mandatory=false)=>add("pir",30,"Сверь в ME13 материал, поставщика, цену, единицу и срок действия PIR.",
      "Check the material, vendor, price, unit and PIR validity in ME13.",["Purchasing"],false,mandatory);
    switch (impactId) {
      case "inspectionRelease":
        add("inspection",43,"Сверь приёмку трёх партий с Quality и проверь снятие флага Incoming Inspection.",
          "Verify acceptance of all three lots with Quality and confirm removal of the incoming inspection flag.",["Quality"],true);
        break;
      case "qualityText":
        add("inspection",null,"Сверь точный текст с Quality. Уточни, затрагивает ли он входной контроль.",
          "Verify the wording with Quality. Check whether it affects incoming inspection.",["Quality"]);
        break;
      case "classification":
        add("verifySap",null,"Сверь классификацию, группу материала и иерархию в SAP.",
          "Check the material classification, group and hierarchy in SAP.");
        break;
      case "shelfLife":
        add("spec",null,"Сверь срок годности с действующей спецификацией и уточни изменения у Quality.",
          "Compare shelf life with the current specification and confirm changes with Quality.",["Quality"]);
        add("verifySap",null,"Сверь срок и единицу времени в SAP.","Verify the shelf life and time unit in SAP.");
        break;
      case "whereUsed":
        add("whereUsed",32,"Проверь, в каких изделиях и на каких площадках применяется материал.",
          "Check which products and plants use this material.",[],true);
        break;
      case "adhesive":
        add("whereUsed",32,"Определи все изделия, в которых применяется клей.",
          "Identify every product that uses this adhesive.");
        add("spec",null,"Уточни с Quality, есть ли требование к клею в спецификации.",
          "Check with Quality whether the specification defines the adhesive.",["Quality"]);
        add("drawings",null,"Уточни с Engineering, указан ли клей на чертеже.",
          "Ask Engineering whether the drawing specifies the adhesive.",["Engineering"]);
        purchasing(); impactCheck();
        break;
      case "component":
        add("whereUsed",32,"Определи сборки и заводы, где применяется исходный компонент.",
          "Identify assemblies and plants using the original component.",[],false,/\breplac\w*|замен/u.test(text));
        add("bom",32,"Сверь применимые BOM, количество, единицы и дату в CS03.",
          "Verify affected BOMs, quantities, units and effectivity in CS03.",[],active && /\bboms?\b/.test(text));
        add("drawings",47,"Уточни в Engineering, указан ли компонент на действующем чертеже.",
          "Ask Engineering if the current drawing identifies this component.",["Engineering"]);
        cost(); impactCheck();
        break;
      case "vendor":
        pir(true);
        add("sourceList",30,"Сверь завод, поставщика и периоды действия источников в ME03.",
          "Check the plant, supplier and source validity periods in ME03.",["Purchasing"],false,true);
        purchasing(); cost(); impactCheck();
        break;
      case "depletion":
        add("stock",44,"Определи остатки и открытые потребности до перехода.",
          "Check remaining stock and open requirements before changeover.",["Planning"]);
        planning();
        break;
      case "packaging":
        pgs();
        add("packagingSpecApproval",null,"Уточни, нужна ли новая ревизия PGS и кто её подпишет.",
          "Check whether the PGS needs revision and who signs it.");
        add("verifySap",38,"Сверь габариты, единицы измерения и этикетку с фактической упаковкой.",
          "Check dimensions, units and label against the actual packaging.");
        impactCheck();
        break;
      case "packagingSpec":
        if (active) add("packagingSpec",39,"Проверь новую ревизию PGS и соответствие упаковочному BOM.",
          "Check the revised PGS against the packaging BOM.",[],true);
        add("packagingSpecApproval",null,"Подтверди состав подписантов для данной ревизии PGS.",
          "Confirm who must sign this revision of the PGS.",[],signed);
        add("packagingSpecRelease",null,"После подписания проверь выпуск нужной ревизии PGS.",
          "After sign-off verify release of the correct PGS revision.");
        break;
      case "specification":
        if (active) add("spec",37,"Уточни вид спецификации и ревизию в Product Specifications.",
          "Check the specification type and revision in Product Specifications.",[],true);
        add("specApproval",37,"Для клиентской спецификации сверь ревизию в Vault и критерии Quality.",
          "For a customer specification, verify the revision in Vault and the Quality criteria.",["Engineering","Quality"],signed);
        break;
      case "artwork":
        add("verifySap",40,"Сверь этикетку с макетом, кодами и требованиями заказчика.",
          "Verify label artwork, codes and customer requirements.");
        break;
      case "drawing":
        if (active) add("drawings",36,"Подтверди тип чертежа, материал и ревизию с Engineering.",
          "Confirm the drawing type, material and revision with Engineering.",["Engineering"],true);
        add("drawingApproval",36,"Зафиксируй проверку нужной ревизии чертежа и уточни требования к подписям.",
          "Document review of the correct drawing revision and confirm signature requirements.",["Engineering"],signed);
        add("verifySap",36,"Сверь Document и Doc.vers. в MM03 с выпущенным чертежом.",
          "Compare Document and Doc.vers. in MM03 with the released drawing.");
        break;
      case "routing":
      case "rate":
        add("routing",33,"Проверь операции, рабочий центр и единицы времени в CA03.",
          "Verify operations, work center and time units in CA03.",["Production"]);
        if (impactId==="rate") add("productionRate",33,"Подтверди норму и единицу выпуска для операции.",
          "Confirm the production rate and output unit for the operation.",["Production"]);
        planning(); cost();
        break;
      case "cost": cost(); break;
      case "price":
        if (/\b(?:supplier|vendor|purchase)\b|закупочн/u.test(text)) {pir(); purchasing();}
        else {
          add("pricingUpdate",34,"Сверь вид цены, валюту, единицу и даты с Pricing.",
            "Verify price type, currency, unit and validity with Pricing.",["Pricing"],active);
          add("pricing",34,"Уточни необходимость отдельного Pricing Review.",
            "Confirm if a separate Pricing review is needed.",["Pricing"]);
        }
        break;
      case "formFitFunction": impactCheck();
      // falls through
      case "inspection":
      case "newItem":
        add("inspection",43,"Сверь с Quality применимость входного контроля, флаг и текст проверки.",
          "Confirm incoming inspection scope, flag and text with Quality.",["Quality"],impactId==="inspection" && active);
        break;
      case "qaBlock":
        add("qaBlock",42,"Сверь с Quality охват блокировки и основание для её изменения.",
          "Verify the scope of the block and authorization to change it with Quality.",["Quality"],active);
        break;
      case "poText":
        add("poText",30,"Уточни текст заказа и проверь, меняются ли требования к закупке.",
          "Verify the PO wording and whether purchasing requirements change.",["Purchasing"],active);
        purchasing(); break;
      case "reactivate":
      case "discontinue":
        add("stock",44,"Сверь остатки, заказы и потребности по применимым заводам в MD04.",
          "Check stock, orders and demand in MD04 for all affected plants.",[],false,impactId==="discontinue");
        planning(); purchasing(); impactCheck();
        add("pricingUpdate",45,"Уточни у Pricing срок действия цен при переходе.",
          "Check price validity at changeover with Pricing.",["Pricing"]);
        break;
      case "customerApproval":
        add("customerSignoff",49,"Проверь, получено ли необходимое письменное подтверждение клиента до перехода.",
          "Verify any required written customer consent before changeover.",[],source==="Effective When" || /\b(?:after|obtain|require\w*)\b|после|получить/u.test(text));
        break;
      case "customerNotification":
        impactCheck();
        add("customerNotificationDraft",48,"Если письмо требуется, PM определяет тип и готовит проект.",
          "When a letter is needed, PM selects its type and prepares the draft.",["Product Management"]);
        add("customerNotificationApproval",48,"Подтверди внутренние подписи до отправки уведомления.",
          "Confirm internal signatures before sending the customer letter.",
          handbook.has("kb:handbook:48") ? ["VP Marketing","VP Quality"] : []);
        add("customerNotification",48,"Сохрани подтверждение фактической отправки клиенту.",
          "Record evidence of actual delivery to the customer.");
        break;
      case "planning": planning(); break;
      case "purchasing": purchasing(); break;
      case "purchased": pir(); purchasing(); break;
      case "cgs":
        add("drawings",19,"Проверь с Engineering, нужен ли чертёж для согласования клиентом.",
          "Check with Engineering if a drawing needs customer approval.",["Engineering"]);
        add("customerSignoff",19,"Уточни у PM, требует ли заказ CGS подписи клиента.",
          "Ask PM whether this CGS order requires customer sign-off.",["Product Management"]);
      // falls through
      case "mro":
        add("purchasing",impactId==="cgs" ? 19 : 28,
          "В учебном примере закупаемую позицию направили на Purchasing Review. Сверь применимость.",
          "The handbook example used Purchasing review for a purchased item. Verify applicability.",["Purchasing"]);
        pir(); break;
      case "inHouse":
        add("routing",33,"Уточни, меняется ли производственный маршрут собственного изделия.",
          "Check whether in-house production routing changes.",["Production"]);
        break;
    }
  }
  return result;
}
