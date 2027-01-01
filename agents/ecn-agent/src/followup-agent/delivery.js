import { localDay } from "../approval-monitor/clock.js";
import { CommentRequestError } from "../comment-service.js";
import { normalizeDiscussions } from "../smartsheet.js";
import { hash } from "../ai/followup-analysis.js";
import { t } from "../i18n.js";
import { evidence, logFields, logPlan } from "./ledger.js";
import { reviewCandidate } from "./reviewer.js";

const changed=()=>new CommentRequestError(409,t("Данные или разрешения изменились. Обнови очередь.",
  "Evidence or permissions changed. Refresh the queue."));
const match=(row,snapshot)=>snapshot?.status==="ok" && row?.id===snapshot.rowId &&
  row.ecnNumber===snapshot.number && row.status===snapshot.rowStatus;

export function createDelivery({config,store,reader,comments,cell,now,planner,allowed,log,canAutoSend}) {
  async function verifyOwner() {
    if (await reader.currentUserEmail()!==config.followupEmail) {
      throw new CommentRequestError(403,t("Не совпадает учётная запись отправителя Smartsheet.",
        "The Smartsheet sender account does not match the coordinator."));
    }
  }

  // The verified discussion receipt is durable before the separate date write.
  // Failure here must never trigger another POST.
  async function record(item,day,before) {
    if (!allowed()) return false;
    const live=await cell.read(item.rowId);
    if (!match(store.row(item.rowId),live) || live.number!==item.ecn ||
        live.columnId!==before.columnId || live.rowStatus!==before.rowStatus) return false;
    const plan=logPlan(item,live.value,day);
    if (plan.status==="already") return true;
    if (plan.status!=="append" || live.value!==before.value) return false;
    const result=await cell.update(live,plan.value,async()=>{
      await config.operations?.refresh();
      await config.operations?.assertOwner();
      return allowed() && match(store.row(item.rowId),live);
    });
    return result.status==="saved";
  }

  async function deliver(item,text,manual) {
    const {rowId,discussionId,operationId,sourceId}=item;
    if (!allowed() || !item.canSend || (!manual && item.status!=="ready")) throw changed();
    const day=localDay(now());
    function check(row,ownPending=false) {
      if (!allowed() || day!==localDay(now()) || !row || evidence(row)!==item.basis) throw changed();
      const ctx=planner.context(ownPending ? operationId : undefined);
      const current=planner.forRow(row,ctx).find(i=>i.id===item.id);
      if (!current?.canSend || current.version!==item.version || current.operationId!==operationId ||
          current.status!==item.status || current.draft!==item.draft || !canAutoSend({...current,draft:text})) throw changed();
      const verdict=reviewCandidate(row,{...current,draft:text},{
        ...ctx.options,manual,proof:current.proof,reminderIds:comments.followupIds(row,config.followupEmail)
      });
      if (verdict.decision!=="approve") throw new CommentRequestError(409,verdict.reason);
    }
    check(store.row(rowId));
    await verifyOwner();
    const before=await cell.read(rowId);
    const row=store.row(rowId);
    if (!match(row,before) || before.modifiedAt!==row.modifiedAt ||
        before.value!==logFields(row)[0]?.value || logPlan(item,before.value,day).status!=="append") throw changed();
    check(row);
    const result=await comments.submit({rowId,discussionId,text,operationId},async(raw,discussion)=>{
      // Runs inside the common write queue. The writer has not submitted anything yet.
      if (String(raw.id)!==rowId || raw.modifiedAt!==row.modifiedAt || !allowed()) throw changed();
      const live=await reader.readActionRow(rowId);
      const thread=live.discussions.find(d=>d.id===discussionId);
      if (!live.commentsLoaded || !live.attachmentsLoaded || !thread ||
          hash(normalizeDiscussions([discussion])[0].comments)!==hash(thread.comments)) throw changed();
      await config.operations?.refresh();
      check(live,true);
      await config.operations?.assertOwner();
      check(store.row(rowId),true);
    },{followup:true,automatic:true,weeklyDay:day,agent:true,sourceId,linked:item.linked,templates:[item.topic],
      confirmedRecipients:item.proof?.outcome==="open" ? [item.recipient] : undefined});
    let message;
    if (result.status==="sent") {
      let saved=false;
      try {
        saved=await record(item,day,before);
        await comments.recordWeeklyDate(rowId,operationId,saved);
      } catch { /* The receipt remains authoritative, even if the date is unconfirmed. */ }
      message=saved ? t("Отправка и дата в Comment/Updates подтверждены.","Delivery and date verified.") :
        t("Сообщение доставлено. Проверь дату в Comment/Updates. Повтора не будет.",
          "Delivered. Verify the date in Comment/Updates. The message will not be resent.");
    } else {
      message=result.status==="rejected" ? t("Отправка отклонена. Нужен свежий снимок.","Delivery refused. Refresh the snapshot.") :
        t("Доставка не подтверждена. Повтор заблокирован.","Unconfirmed delivery. Resend blocked.");
    }
    log(item,result.status,message);
    return {status:result.status,message};
  }
  return deliver;
}
