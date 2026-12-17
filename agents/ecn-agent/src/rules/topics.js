import { isSimpleCsd } from "../csd-approvals.js";
import { coordinatorDecision } from "../routing/coordinator.js";
import { siteKey } from "../archive/analysis.js";

// Bump this revision when changing the meaning or scope of any matcher.
// A topic describes the work requested, never the route that was taken.
export const revision = 1;
export const clean = value => String(value ?? "").normalize("NFKC").trim().replace(/\s+/gu," ").toLowerCase();
const topics = new Map();
function define(id,type,ru,en,matrix=[],pattern,mode="review") {
  topics.set(id,{id,type,title:{ru,en},matrix,pattern,mode});
}
export const topicById = id => topics.get(id);
define("csd","Change","Создание CSD","Create a CSD",[],null,"existing");
define("inspection-release","Change","Снятие флага после трёх партий","Release after three accepted lots",[40],null,"existing");
define("inspection-flag","Change","Флаг или текст входного контроля","Incoming inspection flag or text",[40],null,"existing");
define("cgs-new","New","Новый номер по заказу CGS","New CGS part number",[26],null,"existing");
define("inspection-check","Change","Входной контроль с уточнениями","Incoming inspection requiring review",[40],null,"manual");
define("cgs-check","New","Другие запросы CGS","Other CGS work",[26],/\b(cgs|custom glass shop)\b/,"manual");

// Priority is explicit. Further matches are retained as mixed work, not
// silently treated as single-purpose examples for a new approval decision.
function change(id,ru,en,pattern,rows) { define(id,"Change",ru,en,rows,pattern); }
change("qa-block","Блокировка QA","QA block",/\b(?:qa|quality|q)[ -]?block\b/,[39]);
change("po-quality","Текст заказа по качеству","Quality PO text",/^(?=.*\b(?:po|purchase order) text\b).*\b(?:quality|inspection|samples?|certificates?|c[o ]?a|tailgate)\b/,[41]);
change("po-vendor","Текст заказа о поставщике","Vendor PO text",/^(?=.*\b(?:po|purchase order) text\b).*\b(?:vendor|supplier|manufacturer)\b/,[42]);
change("po-text","Другие изменения текста заказа","Other PO text changes",/\b(?:po|purchase order) text\b/,[41,42]);
change("quality-text","Текст Quality","Quality text",/\b(?:quality|qa|qc|inspection) text\b/,[40,41]);
change("reactivate","Возобновление выпуска","Reactivation",/\b(?:re[- ]?activat\w*|reinstate\w*|unobsolete)\b/,[28]);
change("rate","Норма выработки","Production rate",/\b(?:(?:production|run|labor|routing|machine|throughput) rates?|rates? (?:of production|change|increase|decrease)|(?:pieces|units) per hour)\b/,[37,38]);
change("artwork","Макет и брендинг","Artwork and branding",/\b(?:artwork|branding|rebrand\w*|logo|art work)\b/,[29]);
change("pack-spec","Спецификация упаковки","Packaging specification",/\b(?:packaging|package|pack|pkg|packing) spec(?:ification)?s?\b/,[30,31]);
change("pack","Материалы и конфигурация упаковки","Packaging materials and configuration",/\b(?:repackag\w*|(?:packaging|package|packing) (?:change|material\w*|configur\w*|component\w*|method|update|instructions?)|(?:change|revise|update|new) (?:the )?(?:packaging|pack size|case pack|pallet pattern)|palletization)\b/,[30,31]);
change("routing","Корректировка маршрута","Routing correction",/\broutings?\b/,[35,36]);
change("bom","Состав BOM","Bill of materials",/\b(?:boms?|bill of materials?)\b/);
change("where-used","Анализ применения материала","Where-used analysis",/\bwhere[- ]used\b/);
change("source","Смена поставщика или источника","Vendor or source change",/\b(?:(?:new|alternate|alternative|different|additional|second|secondary) (?:supplier|vendor|source)|(?:change|switch|replace|add|update|changing) (?:the |an? )?(?:vendor|supplier|source)|(?:supplier|vendor|source|sourcing) change)\b/,[20,21]);
change("alternate-change","Альтернативный материал","Alternate material",/\b(?:alternates?|substitut\w*)\b/);
change("cost","Изменение себестоимости","Item cost change",/\b(?:cost (?:increase|decrease|change|reduction)|(?:increase|decrease|change|update|adjust|reduc\w+) (?:in |the )?(?:standard |material |unit )?cost)\b/,[32,33]);
change("price","Цена и прайс-лист","Price and price list",/\b(?:(?:change|increase|decrease|update|adjust|new|correct) (?:the )?(?:list |sales? )?pric(?:e|ing)|price (?:list|increase|decrease|change))\b/);
change("description","Описание материала","Material description",/\b(?:(?:item|material|product|part|short|sales|sap) (?:description\w*|text)|(?:change|update|correct|revise|modify) (?:the )?descriptions?)\b/);
change("relocate","Перенос производства","Production transfer",/\b(?:relocat\w*|plant transfer|transfer of production|move production|moving production|transfer production)\b/,[25]);
change("extend","Расширение на завод или сбыт","Plant or sales extension",/\b(?:extend\w*|extension)\b.{0,65}\b(?:plant|sales|to|into|\d{4})\b/);
change("label","Этикетки и маркировка","Labels and marking",/\b(?:labell?ing|labels?|barcodes?|bar codes?)\b/,[29]);
change("shelf-life","Срок годности","Shelf life",/\b(?:shelf life|expiration dates?)\b/);
change("notification","Уведомление заказчика","Customer notification",/\b(?:customer notifications?|notify (?:the |our )?customers?)\b/);
change("csd-update","Правки и дополнения CSD","CSD changes and additional work",/\b(?:csds?|customer drawings?)\b/,[34]);
change("drawing-format","Перевод чертежа в формат DWK","DWK drawing conversion",/\b(?:dwk (?:format|border|template)|new borders?|convert (?:the )?drawing)\b/,[34]);
change("drawing","Чертежи и запросы на печать","Drawings and print requests",/\b(?:drawings?|print requests?|need print|autocad|vault|blueprints?|dwgs?|mfd|pgs)\b/,[34]);
change("production","Производственный процесс","Manufacturing process",/\b(?:tooling|molds?|moulds?|work centers?|production process|manufacturing process|production version|machine change)\b/,[25]);
change("class","Классификация материала","Material classification",/\b(?:classification|material (?:type|group|class)|product hierarchy|commodity code)\b/);
change("planning","Планирование и запасы","Planning and stock",/\b(?:mrp|lead ?time|lot size|safety stock|min[ /-]?max|reorder point)\b/);
change("discontinue-change","Снятие с выпуска в Change","Discontinuation in Change",/\b(?:discontinu\w*|obsolet\w*|phase out)\b/,[28]);
change("inspection-other","Другие проверки качества","Other quality checks",/\b(?:inspect(?:ion|ed|ions)?|test methods?|quality check|quality improvement|quality plan)\b/,[24]);
change("package-other","Другие упоминания упаковки","Other packaging references",/\b(?:packaging|package|cartons?|pallets?|trays?|case pack)\b/,[30,31]);

function setup(id,ru,en,pattern,rows) { define(id,"New",ru,en,rows,pattern); }
setup("mro","Материал MRO","MRO material",/\bmro\b/);
setup("alternate","Новый альтернативный материал","New alternate material",/\b(?:alternates?|alternative|substitute)\b/,[20,21]);
setup("private-label","Частная марка","Private label",/\bprivate labell?\w*\b/,[26]);
setup("stockroom","Позиция склада","Stockroom addition",/\b(?:stock ?room|min[ /-]?max|spare parts?)\b/);
setup("sample","Новый образец","New sample",/\bsamples?\b/);
setup("tubing","Трубки","Tubing",/\btubing\b/);
setup("vial-pack","Комплект флаконов","Vial pack",/\b(?:vial packs?|ez[- ]?fill)\b/);
setup("custom","Новое заказное изделие","New custom product",/\bcustom\b/,[26]);
setup("catalog","Новое каталожное изделие","New catalog product",/\bcatalog(?:ue)?\b/,[27]);
setup("new-pack","Упаковка в новых заявках","Packaging in new requests",/\b(?:packaging|cartons?|labels?|pallets?|trays?)\b/);
setup("new-purchase","Новая закупаемая позиция","New purchased item",/\b(?:purchased|vendor|supplier|quote|supplier part)\b/);
setup("new-item","Заведение номера материала","Item number setup",/\b(?:part (?:number\w*|no)|(?:new|attached) (?:items?|materials?|parts?|sku\w*)|set ?up|item numbers?|material numbers?)\b|part #/);
define("discontinue","Delete","Снятие с выпуска","Product discontinuation",[28],/\b(?:discontinu\w*|obsolet\w*|phase out)\b/);
define("delete","Delete","Удаление позиции","Item deletion",[],/\b(?:delete|remov\w*|inactiv\w*)\b/);
for (const type of ["New","Change","Delete","System","Unknown"])
  define("other-"+type.toLowerCase(),type,"Требуется разбор","Requires classification",[],null,"manual");

const coordinators = {rules:["inspection-release","inspection-flag","cgs-new"].map(id=>({id,departments:[]}))};
const familyPatterns = [
  ["Vial",/\bvials?\b/],["Flask",/\bflasks?\b/],["Bottle",/\bbottles?\b/],
  ["Tube",/\b(?:tubes?|tubing)\b/],["Pipette",/\bpipett?e?s?\b/],
  ["Closure",/\b(?:closures?|caps?|septa|septum|stoppers?)\b/],
  ["Packaging",/\b(?:cartons?|trays?|labels?|cases?|boxes|box|pallets?)\b/],
  ["Beaker",/\bbeakers?\b/],["Cylinder",/\bcylinders?\b/],["Adapter",/\badapt(?:er|or)s?\b/],
];
export const axes = ["site","customer","family","item"];
export function dimensions(row) {
  const customer=row.customer || row.fields?.find(f=>clean(f.title)==="customer")?.value;
  const material=clean(row.itemDescription);
  return {site:siteKey(row.site),customer:clean(customer),family:familyPatterns.find(([,pattern])=>pattern.test(material))?.[0] || "",
    item:clean(row.itemNumber)};
}
export function classify(row) {
  const description=clean(row.description);
  const type=["Change","New","Delete","System"].find(t=>clean(row.ecnType)===clean(t)) || "Unknown";
  const probe={description,ecnType:type,itemNumber:row.itemNumber,status:"Initial Review",ecnNumber:"archive"};
  if (isSimpleCsd(probe)) return {id:"csd",mixed:false};
  const decision=coordinatorDecision(probe,coordinators);
  if (decision) return {id:decision.manual ? (type==="New" ? "cgs-check" : "inspection-check") : decision.rule.id,mixed:decision.manual};
  const matches=[...topics.values()].filter(t=>t.type===type && t.pattern?.test(description));
  const id=matches[0]?.id || "other-"+type.toLowerCase();
  const secondary=type==="New" ? ["new-item","new-purchase",...(id==="mro" ? ["stockroom"] : [])] :
    ["po-text","package-other",...(["drawing-format","csd-update"].includes(id) ? ["drawing"] : [])];
  const mixed=matches.slice(1).some(t=>!secondary.includes(t.id)) ||
    /\b(?:also|in addition|as well as|except|do not|don't|instead|not required|cancel|without approval|defects?|non[- ]?conform\w*|complaint|scar|reject\w*)\b|(?:^|[^\p{L}])(?:кроме|также|дефект|отменить|не нужно)/u.test(description);
  return {id,mixed};
}
