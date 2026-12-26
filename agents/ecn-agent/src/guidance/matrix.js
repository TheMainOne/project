import { t } from "../i18n.js";
import { parseMatrixSection } from "../routing/evidence.js";
import { classify } from "../rules/topics.js";
import { APPROVALS } from "../smartsheet.js";

const clean = value => String(value ?? "").normalize("NFKC").replace(/\s+/gu," ").trim();
const key = value => clean(value).toLowerCase().replace(/[.!]+$/u,"");
const names = new Map([
  ...APPROVALS.map(([name])=>[name,name]),
  ["Marketing-Product Mgrs","Marketing & Project Management"],
  ["Project Management","Marketing & Project Management"],
  ["Materials - Supply Chain","Materials"],
  ["Pricing Admin.","Pricing"],
  ["Production/Operations","Production/Operations"],
]);

export const matrixDepartment=role=>names.get(role);

// Only the published procedure supplies departments. Preserve all three lists
// verbatim so that a review or internal notification can never become approval.
export function matrixCatalog(sections=[]) {
  const byLine = new Map();
  for (const section of sections) {
    if (section?.document!=="matrix" || typeof section.text!=="string" || !section.id) continue;
    const parsed = parseMatrixSection(section);
    if (!parsed) continue;
    const line = Number(section.heading.match(/строка (\d+)/u)[1]);
    const [pre,implementation,completion] = parsed.departments;
    byLine.set(line,byLine.has(line) ? null : {line,title:parsed.type,id:section.id,pre,implementation,completion});
  }
  return [...byLine.values()].filter(Boolean).sort((a,b)=>a.line-b.line);
}

// The Rev. 5 line numbers are worksheet coordinates. Verify their meaning too
// before matching by pattern in case a new edition inserts or reorders rows.
const meanings = new Map([
  [18,/form.*fit.*function/i],[20,/source change/i],[22,/secondary process/i],
  [24,/quality improvement/i],[25,/manufacturing process/i],[26,/new .*product introduction/i],
  [28,/discontinu.*reactiv/i],[29,/branding/i],[30,/packaging change/i],
  [32,/cost of item/i],[34,/minor document/i],[35,/routing changes/i],
  [37,/routing production rate/i],[39,/qa block/i],[40,/incoming inspection/i],
  [41,/po text.*quality/i],[42,/po text.*vendor/i],
]);
// Catalog line, custom line. Product introductions are in the opposite order.
const paired = new Map([[18,19],[20,21],[22,23],[27,26],[30,31],[32,33],[35,36],[37,38]]);
function compatible(record) {
  const pair = [...paired].find(lines=>lines.includes(record.line));
  if (!pair) return meanings.get(record.line)?.test(record.title);
  const custom = pair[1]===record.line;
  const correctVariant = custom ? /\bcustom\b/i.test(record.title) :
    record.line===35 ? !/\bcustom\b/i.test(record.title) : /\bcatalog\b/i.test(record.title);
  return correctVariant && meanings.get(Math.min(...pair)).test(record.title);
}

export function variant(row,text) {
  // A buyer's name, customer-dependent flag or a "customer drawing" is
  // insufficient to establish the product classification.
  const item = clean([row.productType,row.itemDescription,text].join(" "));
  const catalog = /\bcatalog(?:ue)?\b(?!\s*(?:#|number|no\.|listing|page))|каталожн/iu.test(item);
  const custom = /\bcustom\b(?!\s+(?:glass shop|letter|notification|logo))|заказн(?:ое|ый|ая|ого|ой)|по индивидуальному заказу/iu.test(item);
  return catalog===custom ? "" : custom ? "custom" : "catalog";
}

const packSpec = /\b(?:(?:packaging|package|packing|pack|pkg)\s*(?:spec(?:ification)?s?|drawings?)|pgs)\b|спецификаци[а-я]* упаковк/iu;
const poText = /\b(?:p\.?o\.?|purchase order)\s*[- ]?(?:tab )?text\b|текст[а-я]* заказ[а-я]* на закупк/iu;
const inspection = /\b(?:incoming inspection|inspection (?:flag|text)|post to insp\.? stock|flag(?:ged)? (?:for inspection|to inspect stock))\b|входн(?:ой|ого|ом|ый) контрол/iu;
const negation = /\b(?:do not|don['’]t|not required|no changes?|no impact|no effect|without (?:changing|updating)|cancel(?:led|ed)?|instead of|must not|no need to|does not (?:affect|change|impact)|unchanged|not (?:a |to |be )?(?:chang\w*|affect|discontinu\w*|re-?activat\w*|needed|necessary|updat\w*|modif\w*)|no (?:supplier|vendor|packaging|branding|routing|process|cost) changes?)\b|не (?:нуж|треб|измен|меня|обнов)|отмен/iu;
const adhesive = /\b(?:adhesives?|glue)\b|кле(?:я|й|ев)/iu;
const packaging = /\b(?:packag\w*|cartons?|boxes|box|labels?|case pack|trays?|pallets?)\b|упаковк/iu;

// These patterns extract candidate conditions, never observed outcomes.
// Restrict evidence to request data. In particular, archived discussions,
// result columns, status, site assignments and approvals are deliberately absent.
function candidates(row,text) {
  const hits = new Map();
  const add = (line,pattern,weak=false) => {
    const quote = text.match(pattern)?.[0];
    if (quote && (!hits.has(line) || !weak)) hits.set(line,{quote,weak});
  };
  const type = key(row.ecnType);
  const po = poText.test(text);
  const quality = /\b(?:quality|qa|inspection|samples?|certificates?|c[o ]?a|tailgate|pds)\b/i;
  const vendor = /\b(?:vendors?|suppliers?|manufacturers?|drawings?|packaging|part (?:no|number))\b/i;
  if (po) {
    const q = quality.test(text), v = vendor.test(text);
    const edited = /\b(?:change|revise|modify|correct|update|add|insert|amend|remove|delete)\b.{0,45}\b(?:p\.?o\.?|purchase order)\s*[- ]?(?:tab )?text|(?:po|purchase order) text (?:update|change|correction)/i.test(text);
    if (q || !v) add(41,poText,!q || v || !edited);
    if (v || !q) add(42,poText,!v || q || !edited);
  }
  if (!po || /\bincoming inspection\b/i.test(text)) add(40,inspection);
  if (!po) add(40,/\binspect (?:for )?(?:the )?(?:first |next )?(?:three|3) (?:manufacturing )?lots\b/i,true);
  if (!po && !hits.has(40)) add(40,/\b(?:quality|qa|qc) text\b/i,true);
  // "Can be received without the Q block" describes inspection release.
  if (!/without (?:a |the )?q[ -]?block/i.test(text)) {
    const qBlock = /\bq[ -]block\b/i;
    if (qBlock.test(text) && /\b(?:lots?|inspected|inspection)\b/i.test(text)) add(40,qBlock,true);
    else add(39,/\b(?:qa|quality|q)[ -]?(?:block(?:ed)?|hold)\b|блокировк[а-я]* (?:qa|качества)/iu);
  }
  const doc = /\b(?:drawings?|prints?|csd|mfd|documents?) (?:is |are |was |were )?(?:obsolete|discontinued)|(?:reinstate|reactivate|obsolete|delete|discontinue) (?:the )?(?:drawings?|prints?|csd|mfd|documents?)\b/i;
  if (!doc.test(text)) {
    add(28,/\b(?:discontinu\w*|re[- ]?(?:activat\w*|instat\w*)|unobsolete|obsolet\w*|phase[- ]?out|hard delet\w*|(?:dchain|status) (?:56|57))\b|снят[а-я]* с (?:производства|выпуска)|возобнов[а-я]* (?:производств|выпуск)/iu,true);
  }
  if (type!=="new") {
    add(28,/\b(?:discontinue|discontinuation of|re[- ]?(?:activate|activation of|instate)|unobsolete|phase[- ]?out|hard delete)\b(?! (?:the )?(?:drawings?|prints?|csd|mfd|documents?))|снят[а-я]* с (?:производства|выпуска)|возобнов[а-я]* (?:производств|выпуск)/iu,
      /\b(?:separate ecn|later date|later time|previously|was asked)\b/i.test(text));
  }
  if (type==="delete" && !hits.size && !doc.test(text)) add(28,/^.{1,75}/u,true);
  add(18,/\b(?:form[, /]+fit[, /]+(?:(?:or|and|&) )?function|(?:change|modify|alter) (?:the )?(?:form|fit|function) of (?:the )?(?:product|item))\b|измен[а-я]* (?:формы|функции) изделия/iu);
  add(18,/\b(?:change|modify|increase|decrease|reduce|revise) (?:the )?(?:product |item |part )?(?:diameter|wall thickness|tolerance|dimensions?|flange od|plug od)\b/i,true);
  add(20,/\b(?:(?:(?:change|switch|replace|add|changing|switching) (?:of )?(?:the |an? |our )?(?:product )?|(?:alternate|alternative|additional|new|second|secondary|different) )(?:vendor|supplier|source)(?!['’]s\b| (?:number|name|address|part|material|information|text|contact|code|details?|drawing|packaging|shipping|#))|(?:supplier|vendor|source|sourcing) change)\b|смен[а-я]* поставщик|замен[а-я]* поставщик/iu,po || type==="new");
  add(20,/\b(?:insourc\w+|outsourc\w+|primary source|set ?up (?:as )?(?:an? )?alternate|alternate material)\b/i,true);
  if (!po) {
    add(20,/\bupdate (?:the )?(?:supplier|vendor)(?: information)? (?:of .{1,30} )?from \S+ to\b/i,type==="new");
    add(20,/\b(?:update (?:the )?(?:supplier|vendor) information|set .{1,40} up as (?:the )?(?:supplier|vendor)|(?:shifted|switching) from .{1,30} to)\b/i,true);
  }
  add(22,/\bsecondary (?:process(?:ing)?|operation)s?\b|вторичн[а-я]* (?:процесс|обработк)/iu);
  add(24,/\b(?:quality improvements?|improv(?:e|ing) (?:the )?(?:product )?quality)\b|улучшени[а-я]* качества/iu);
  add(25,/\b(?:manufacturing process|production process)\b/i,true);
  add(25,/\b(?:(?:manufacturing|production) process change|(?:change|modify) (?:the )?(?:manufacturing|production) (?:method|process))\b|измен[а-я]* (?:техпроцесс|производственн[а-я]* процесс)/iu);
  add(25,/\b(?:new (?:mold|tooling)|relocat\w*|transfer (?:of )?production|mov(?:e|ing) production|change of manufactur\w* location|manufactured (?:out of|in) (?:the )?plant)\b/i,true);
  if (!hits.has(28)) {
    add(27,/\b(?:new (?:catalog(?:ue)? |custom |packager )?(?:products?|sku[s]?|finished goods?)|product introduction)\b|нов[а-я]* (?:каталожн[а-я]* |заказн[а-я]* )?(?:издели|продукт)/iu);
    if (type==="new" && !/\b(?:mro|stock ?room|store ?room|spare parts?|alternate|component|raw material)\b/i.test(text)) {
      add(27,/\b(?:set ?up|create|add|new)\b.{0,42}?\b(?:items?|parts?|materials?|catalog|custom|cgs|private labels?|packager)\b/i,true);
      add(27,/\bnew (?:catalog(?:ue)?|custom) (?:items?|parts?|materials?)\b/i);
    }
  }
  add(29,/\b(?:art ?work|branding|rebrand\w*|logos?|product paint)\b|макет[а-я]* (?:этикетки|упаковки)|ребрендинг/iu,
    !/\b(?:new|change|update|modify|revise|correct|replace|remove|add)\b.{0,38}\b(?:art ?work|branding|logos?|product paint)\b|\b(?:art ?work|branding|logos?) (?:change|update)|\brebrand|измен[а-я]* макет|ребрендинг/iu.test(text));
  if (!po) add(29,/\b(?:(?:update|revise|change|replace|modify|add|remove)\b.{0,32}\blabels?|labels? (?:needs? to be |to be )?(?:changes?|updated|revised)|(?:add|remove)\b.{0,30}\b(?:on|to|from) (?:the )?(?:\w+ )?label)\b/i,true);
  const minor = /\b(?:minor|typo|clerical|spelling|format(?:ting)? only|dwk (?:border|format|template))\b/i.test(text);
  if (!minor && !/\b(?:pgs|spec(?:ification)?s?) (?:attached |provided )?for reference\b/i.test(text))
    add(30,packSpec,!/\b(?:create|prepare|change|approve|revise|update|amend|modify|new)\b.{0,42}\b(?:pgs|(?:packaging|package|packing|pack|pkg)\s*spec)|\bspec(?:ification)?s? (?:needs? |requires? )?(?:to be )?(?:approv|updat|chang|revis)|обнов[а-я]* спецификаци/iu.test(text));
  if (adhesive.test(text) && packaging.test(text)) add(30,adhesive,true);
  add(30,/\b(?:(?:packaging|package|packing|box|carton|case pack|pack) (?:changes?|improvement|material\w*|configur\w*|component\w*|method|update)|(?:change|revise|update|new|replace) (?:the )?(?:packaging(?! (?:art ?work|label|logo|spec))|pack size|case pack|pallet pattern|carton|box)|repackag\w*|palletization)\b|измен[а-я]* (?:конфигураци[а-я]* )?упаковк/iu);
  add(32,/\b(?:cost (?:increase|decrease|change|reduction)|(?:increase|decrease|change|update|adjust|reduc\w+) (?:in |the )?(?:standard |material |unit )?cost)\b|измен[а-я]* себестоимост/iu,/\b(?:initiative|project|savings)\b/i.test(text));
  if (minor) add(34,packSpec);
  if (!po) add(34,/\b(?:autocad|inventor|minor document|dwk (?:borders?|format|template)|(?:update|revise|correct|modify|change|convert) (?:the )?(?:current |existing )?(?:drawings?|mfd|csd|dwg|print(?! operation)))\b|исправ[а-я]* чертеж/iu,!minor);
  add(37,/\b(?:(?:production|run|labor|routing|machine|throughput) rates?|rates? (?:of production|to (?:increase|decrease))|(?:pieces|units|pcs) per hour)\b|норм[а-я]* выработки/iu);
  if (!hits.has(37) || /\brouting (?:text|instructions?|operations?)\b/i.test(text)) {
    add(35,/\b(?:(?:change|revise|update|correct|modify|corrections? to|add (?:a )?line (?:to|on)) (?:the )?(?:current |existing )?(?:production )?routings?|routing (?:changes?|corrections?|text|instructions?))\b|измен[а-я]* маршрут[а-я]* (?:изготовлен|производств)/iu);
    add(35,/\b(?:routings? (?:needs? to be |to be )?(?:updated|corrected|changed|modified|revised)|(?:add|change|correct|update|remove) .{0,45} (?:in|to|from|on) (?:the )?(?:production )?routings?)\b/i);
    add(35,/\b(?:create|set ?up|add)\b.{0,25}\broutings?\b/i,true);
  }
  return hits;
}

export function matrixGuidance(row,sections) {
  const catalog = matrixCatalog(sections);
  const text = clean(String(row.description ?? "").split(/^\s*(?:>|from:|от:|on .+ wrote:|-{2,}\s*(?:original message|forwarded))/imu,1)[0]);
  const questions = [];
  const none = message => ({matches:[],departments:[],manual:true,questions:[message]});
  if (!catalog.length) return none(t("Проверь доступность DWKID-7206 в базе знаний.","Check that DWKID-7206 is available in the knowledge base."));
  if (!text || key(row.ecnType)==="system") return none(t("Уточни тип и содержание изменения.","Confirm the change type and scope."));
  const topic = classify({description:text,ecnType:row.ecnType,itemNumber:row.itemNumber});
  if (topic.id==="csd") return none(t("Для создания CSD проверь отдельное правило Engineering.","Check the Engineering rule for CSD creation."));
  const literal = catalog.filter(record=>key(record.title)===key(text));
  const scope = variant(row,text);
  const hits = literal.length ? new Map() : candidates(row,text);
  if (row.clarifiedPackaging===true && !hits.has(30)) hits.set(30,{quote:"",weak:false});
  if (row.clarifiedVendor===true && !hits.has(20)) hits.set(20,{quote:"",weak:false});
  if (row.clarifiedVendor===false && hits.get(20)?.weak) hits.delete(20);
  const selected = literal.map(record=>({...record,quote:text,confidence:"exact"}));
  const conditional = negation.test(text) || /[?？]/u.test(text);
  const exception = ["inspection-release","inspection-flag","inspection-check","cgs-new","cgs-check"].includes(topic.id);
  const missing = [];
  let ambiguous=false;
  for (const [line,{quote,weak}] of hits) {
    const pair = paired.has(line) && [line,paired.get(line)];
    const variants = !pair ? [line] : scope ? [pair[scope==="custom" ? 1 : 0]] : pair;
    if (variants.length>1) ambiguous=true;
    for (const num of variants) {
      const record=catalog.find(item=>item.line===num);
      if (!record || !compatible(record)) { missing.push(num); continue; }
      const possible = weak || conditional || exception || variants.length>1;
      selected.push({...record,quote,confidence:possible ? "possible" : "exact"});
    }
  }
  if (missing.length) questions.push(t("Проверь строки DWKID-7206 ","Check DWKID-7206 rows ")+missing.join(", ")+".");
  const clarifyAdhesive = row.clarifiedPackaging==null && adhesive.test(text) && !packaging.test(text) && !hits.has(18);
  if (clarifyAdhesive) questions.push(t(
    "Меняется клей в упаковке или в самом изделии? Проверь влияние на форму, посадку и функцию изделия.",
    "Is the adhesive used in the packaging or in the product itself? Check the effect on form, fit and function."));
  if (hits.get(29)?.weak && /\blabels?\b/i.test(text)) questions.push(t(
    "Меняется макет этикетки или только данные в SAP?",
    "Does this change the label artwork or only the SAP data?"));
  if (!selected.length && !questions.length) return none(t("Уточни применимую строку DWKID-7206.","Identify the applicable DWKID-7206 row."));
  if (ambiguous) questions.push(t("Изделие каталожное или заказное?","Is the product catalog or custom?"));
  if (conditional) questions.push(t("Уточни, какие действия запрошены и какие исключены.","Confirm the requested changes and any exclusions."));
  if (exception) questions.push(t("Сверь условия с отдельным решением координатора.","Verify the scope against the coordinator’s separate decision."));
  if (hits.size>1) questions.push(t("Проверь все виды работ и какие из них реально запрошены.","Confirm which of the changes are actually requested."));
  if (hits.has(41) && hits.has(42)) questions.push(t("Текст PO касается качества, поставщика или обоих?","Does the PO text concern quality, the vendor, or both?"));
  const pre = selected.map(match=>match.pre.map(matrixDepartment));
  const unknown = pre.some(list=>list.includes(undefined) || !list.length);
  if (unknown) questions.push(t("Уточни соответствие отделов в Smartsheet.","Check the department mapping in Smartsheet."));
  const common = [...new Set(pre[0])].filter(d=>pre.every(list=>list.includes(d)));
  const departments = unknown || conditional || exception || clarifyAdhesive || missing.length ? [] : common;
  if (departments.includes("Production/Operations")) questions.push(t("Уточни ответственных в Production/Operations для этой площадки.","Confirm the Production/Operations contacts for this site."));
  if (selected.some(match=>match.pre.includes("Project Management"))) questions.push(t("Проверь обе роли в общей колонке Marketing & Project Management.","Confirm both roles in the shared Marketing & Project Management column."));
  if (selected.some(match=>match.confidence==="possible") && !questions.length) questions.push(t("Подтверди применимость строки матрицы.","Confirm that the matrix row applies."));
  return {matches:selected.sort((a,b)=>a.line-b.line),departments,questions,manual:!!questions.length || selected.length!==1};
}
