// Count lot identities, not files. Keep leading zeros. A repeated row in the
// log or the same lot on a report and in the log is still just one acceptance.
const key=value=>String(value ?? "").normalize("NFKC").trim().toUpperCase();
const lotKey=value=>key(value).replace(/\s*[-/]\s*/g,"/");
const hasToken=(text,token)=>key(text).split(/[^A-Z0-9_./-]+/).some(s=>s.replace(/\.$/,"")===token);

// Older reviews stored only prose. Accept a narrowly delimited list with one
// explicit status in a log for this material. Never mine numbers out of the
// model's proposed route, the file name, PO numbers or the ECN description.
function legacyLog(file,material) {
  const rows=[];
  for (const sentence of file.text.split(/[.!?;\n]+/)) {
    if (!/(?:журнал|\b(?:inspection )?log\b)/iu.test(sentence) ||
        /(?:\b(?:no|not|example|sample data)\b|не содержит|нет данных|пример)/iu.test(sentence)) continue;
    const match=sentence.match(/(?:материала?|material|item)\s+([\w./-]+)\s+(?:со статусом|(?:with )?status)\s+accept\s*:\s*(?:партии|lots|batches)\s+(.+)$/iu) ||
      sentence.match(/(?:материала?|material|item)\s+([\w./-]+),?\s+(?:партии|lots|batches)\s+(.+?)\s+(?:имеют статус|have status)\s+accept$/iu);
    if (!match || key(match[1])!==material) continue;
    const ids=match[2].split(/\s*(?:,|\s+(?:и|and)\s+)\s*/iu).map(s=>s.replace(/^(?:повторно|again|duplicate)\s+/iu,"").trim());
    if (ids.every(s=>/^\d{1,6}[/-]\d{1,6}$/.test(s)))
      for (const lot of ids) rows.push({fileId:file.id,material,lot,status:"accepted"});
  }
  return rows;
}

// A report often documents the absence of defects. Limit negation to the
// coordinated noun phrase it governs. Skipping an entire sentence on "no"
// would suppress a real finding after "but", a semicolon or a second verb.
const findingRu=/(?:визуальн(?:ых|ые) )?(?:расхождени[йя]|несоответстви[йя]|дефект(?:ов|ы)|повреждени[йя]|отклонени[йя]|брака)(?: (?:груза|товара|материала|издели[яй]|упаковки|тары|продукции))?/.source;
const listRu=findingRu+"(?:(?:, | и | или | либо )"+findingRu+")*";
const observedRu=/(?:выявлен|отмечен|обнаружен|зафиксирован|установлен|найден|зарегистрирован)[оы]/.source;
const absentRu="(?:нет|отсутствуют|не (?:было )?"+observedRu+")";
const affirmativeRu=new RegExp("(?<!не |не было )"+observedRu+" "+findingRu+"|"+findingRu+" "+observedRu,"iu");
const negativeRu=new RegExp("(?<![а-яё])(?:"+listRu+" "+absentRu+"|"+absentRu+" "+listRu+")(?![а-яё])","giu");
const findingEn=/(?:(?:visual|shipping|cargo|freight|product|packaging) )?(?:defects?|damage|non[- ]?conformities|discrepancies|deviations?)/.source;
const listEn=findingEn+"(?:(?: and | or )"+findingEn+")*";
const negativeEn=new RegExp("\\b(?:(?:no|without) (?:any )?"+listEn+"|"+listEn+" (?:(?:was|were) )?not (?:noted|observed|found|detected|reported)|defect[- ]free)\\b","gi");

function contrary(text) {
  const normalized=text.normalize("NFKC").replace(/[ \t]+/g," ");
  if (affirmativeRu.test(normalized)) return true;
  const findings=normalized.replace(negativeRu," ").replace(negativeEn," ");
  return /\b(?:reject\w*|failed|hold|pending|quarantin\w*|defect\w*|damaged?|discrepanc\w*|deviation\w*|non[- ]?conform\w*|scar|not accept\w*|not approved|do not release)\b|брак|отклон|дефект|поврежд|несоответств|расхождени|карантин|не принят|на удержании/iu.test(findings);
}

export function inspectionAcceptance(row,result) {
  const {observations,inspectionEvidence:record,unread,scopeCheck}=result.intake;
  const pending={status:"pending"};
  const conflict={status:"conflict"};
  if (scopeCheck && (scopeCheck.scope!=="single" || scopeCheck.blockers.length)) return conflict;
  const material=key(row.itemNumber);
  if (record && (record.scope!=="release_only" || record.concerns.length ||
      record.lots.some(lot=>lot.status!=="accepted" || key(lot.material)!==material))) return conflict;
  if (!row.attachments?.length && !unread?.length && !record?.lots.length) return {status:"absent"};
  if (!material || !row.attachmentsLoaded || !row.commentsLoaded || unread?.length ||
      !observations?.length || observations.length!==row.attachments?.length) return pending;
  const files=new Map(observations.map(f=>[f.id,f]));
  if (row.attachments.some(f=>!files.get("file:"+f.id)?.readable)) return pending;
  if (observations.some(f=>contrary(f.text))) return conflict;
  if (observations.some(f=>/\b(?:please|also|request to|must) (?:revise|change|update|remove) (?:the )?(?:po text|packaging|supplier|drawing|inspection text)\b|(?:также|требуется|нужно) (?:изменить|обновить|удалить) (?:текст|упаковку|черт[её]ж)/iu.test(f.text))) return conflict;
  const lots=record ? record.lots : observations.flatMap(f=>legacyLog(f,material));
  const accepted=new Set(),sources=new Set();
  for (const lot of lots) {
    const file=files.get(lot.fileId);
    const id=lotKey(lot.lot);
    if (!file) return conflict;
    if (!/^(?=[A-Z0-9./_]{1,60}$)(?=.*\d)[A-Z0-9]+(?:[./_][A-Z0-9]+)*$/.test(id) ||
        !hasToken(file.text,material) || !hasToken(lotKey(file.text),id) ||
        !/\b(?:accept|accepted|approved)\b|принят/iu.test(file.text)) return pending;
    accepted.add(id);
    sources.add(file.id);
  }
  if (accepted.size!==3) return pending;
  return {status:"verified",lots:[...accepted],sources:[...sources]};
}
