import {t} from "../i18n.js";
import {requestsInspectionRelease} from "../routing/coordinator.js";
import {clean} from "../rules/topics.js";

// Only explicit process rules belong here. The archive is supporting
// evidence, not a record that anyone was contacted for this particular ECN.
// Keep this independent of the model, approval recipients and sheet status.
export function requiredReviews(row) {
  const reviews=[];
  if (requestsInspectionRelease(row)) {
    reviews.push({id:"purchasing",rule:"inspection-release",
      source:t("Правило координатора · снятие Incoming Inspection","Coordinator rule · removal of Incoming Inspection"),
      reason:t("При снятии Incoming Inspection обязателен Purchasing Review. Направь заявку в Purchasing и проверь ответ.",
        "Removing Incoming Inspection requires Purchasing Review. Route the request to Purchasing and verify the response.")});
  }
  const text=clean(row.description);
  if (clean(row.ecnType)==="new" && /\bclean[ -]?pack\b/.test(text) && /\bwv(?:\d+)?\b/.test(text) &&
      /\b(?:create|set ?up|new|add)\b|созда|завести|нов[а-я]+/u.test(text) &&
      !/\?|\b(?:if|unless|not|no|without|example|reference|previous|cancel|instead)\b|(?:^| )(?:не |если |отмен)/u.test(text)) {
    for (const id of ["purchasing","planning"]) {
      const name=id==="purchasing" ? "Purchasing" : "Planning";
      reviews.push({id,rule:"cleanpack-wv",source:t("Руководство §16 · CleanPack","Handbook §16 · CleanPack"),
        reason:t("Для нового WV материала CleanPack направь заявку на ","For a new CleanPack WV item, send the request for ")+name+" Review."});
    }
  }
  return reviews;
}
