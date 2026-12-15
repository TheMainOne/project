import { t } from "../i18n.js";
import { independentReview } from "../core/independent-review.js";
import { emptyRoute, exactMatrixRoute, publishedPlan } from "./evidence.js";
import { assessRoute, compareRoutes, EvidenceError } from "./reviewer.js";

export function localMatrixPlan(ctx,catalog) {
  const route=exactMatrixRoute(ctx.row,catalog);
  return route && publishedPlan(route,{status:"RULE_APPLIED",method:"matrix"},ctx);
}

export function unresolved(ctx,status,note,questions=[]) {
  const route=emptyRoute();
  route.questions=questions;
  return {...publishedPlan(route,{status},ctx),note};
}

export async function reviewWorkflow({ctx,catalog,files,config,signal,fetchImpl,request,work,save,allow,onStep}) {
  try {
    const outcome=await independentReview({work,save,allow,onStep,signal,
      assess:(role,feedback)=>assessRoute({role,feedback,catalog,groups:ctx.groups,files,config,signal,fetchImpl,request}),
      compare:compareRoutes,sources:plan=>plan.rules.map(p=>p.rule.id),
      question:t("Какой маршрут подтвердить с учётом расхождений между аналитиком и проверяющим?","Which route should be approved given the differences between the analyst and reviewer?")});
    if (outcome.status==="PENDING") return unresolved(ctx,"PENDING",t("Разбор приостановлен перед следующим запросом. Сохранённые этапы можно продолжить.","Review paused before the next request. You can resume from the saved steps."));
    const {questions,...review}=outcome;
    return publishedPlan({...work.draft,questions},review,ctx);
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    return {...unresolved(ctx,"BLOCKED",error.message,[t("Какое действующее правило и какой фрагмент заявки подтверждают маршрут?","Which active rule and which part of the request support this route?")]),
      error:true,review:{status:"BLOCKED",step:work.step,rounds:work.rounds,history:work.history}};
  }
}
