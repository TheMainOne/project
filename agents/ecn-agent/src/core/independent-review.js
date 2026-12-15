import { t } from "../i18n.js";

// The first reviewer call receives no prior opinion. Rechecks can compare to
// the blind result only after both specialists have examined the same inputs.
export async function independentReview({work,assess,compare,sources,allow,save,onStep,signal,simple,question}) {
  work.history ??= [];
  work.rounds ??= 0;
  async function run(role) {
    const step=role==="revision" ? role+"-"+(work.rounds+1) : role==="recheck" ? role+"-"+work.rounds : role;
    if (!allow(step)) return null;
    work.step=step;
    onStep?.(role);
    const feedback=role==="revision" ? {previous:work.draft,issues:work.history.at(-1).issues,independent:work.independent} :
      role==="recheck" ? {revised:work.draft,blind:work.blind,issues:work.history.at(-1).issues} : undefined;
    const result=await assess(role,feedback);
    signal.throwIfAborted();
    return result;
  }
  if (!work.draft) {
    const draft=await run("analyst");
    if (!draft) return {status:"PENDING"};
    work.draft=draft;save();
  }
  if (simple?.(work.draft)) return {status:"SOURCE_CHECKED",rounds:0,questions:work.draft.questions,history:[]};
  if (!work.independent) {
    const blind=await run("independent");
    if (!blind) return {status:"PENDING"};
    work.independent=blind;work.blind=blind;save();
  }
  for (;;) {
    if (work.recheck) {
      const checked=await run("recheck");
      if (!checked) return {status:"PENDING"};
      work.independent=checked;work.recheck=false;save();
    }
    const findings=compare(work.draft,work.independent);
    if (!findings.length && work.rounds && compare(work.draft,work.blind).length &&
        !compare(work.draft,work.history[work.rounds-1].draft).length) {
      findings.push({message:t("Спорный вариант остался прежним, а проверяющий изменил свой вывод.","The proposal did not change, but the reviewer changed their conclusion."),
        severity:t("существенная","major"),correction:t("Уточнить применимое правило у координатора.","Ask the coordinator which rule applies."),
        sources:[...new Set([...sources(work.draft),...sources(work.blind)])]});
    }
    const issues=findings.map(f=>f.message);
    const questions=[...new Set([...work.draft.questions,...work.independent.questions])];
    const status=questions.length ? "NEEDS_HUMAN_REVIEW" : !issues.length ? "PASS" :
      work.rounds>=2 ? "NEEDS_HUMAN_REVIEW" : "NEEDS_REVISION";
    if (work.history.at(-1)?.round!==work.rounds) {
      work.history.push({round:work.rounds,status,issues,findings,draft:work.draft,checked:work.independent});
      save();
    }
    if (status!=="NEEDS_REVISION") {
      if (issues.length && !questions.length && status==="NEEDS_HUMAN_REVIEW") questions.push(question);
      return {status,method:"independent",rounds:work.rounds,issues,questions,independent:work.independent,history:work.history};
    }
    const corrected=await run("revision");
    if (!corrected) return {status:"PENDING"};
    work.draft=corrected;work.rounds++;work.recheck=true;save();
  }
}
