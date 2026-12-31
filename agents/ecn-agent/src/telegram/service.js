import { t } from "../i18n.js";
import { setTimeout as delay } from "node:timers/promises";
import { createNotificationFeed } from "../notifications/feed.js";
import { telegramApi, TelegramError, telegramErrorMessage } from "./api.js";
import { decodeUpdate } from "./commands.js";
import { telegramConversation } from "./conversation.js";
import { openTelegramLedger } from "./ledger.js";

const wait=(ms,signal)=>delay(ms,undefined,{signal}).catch(()=>{});
const backoff=n=>Math.min(300000,1000*2**Math.min(n,9));

export function createTelegramService({config,store,jarvis,approvals,followups,fetchImpl,now=Date.now}) {
  const settings=config.telegram;
  if(!settings?.enabled)return {status:()=>({enabled:false,error:settings?.error || null}),start(){},async close(){}};
  const ledger=openTelegramLedger(config.databasePath,settings,now,config.operations);
  const feed=createNotificationFeed({jarvis,store,approvals,followups,config});
  const chat=telegramConversation({jarvis,feed,ledger,config,now});
  const api=telegramApi(settings.token,fetchImpl);
  const controller=new AbortController(), signal=controller.signal;
  const active=()=>!signal.aborted && config.automationAllowed?.()!==false;
  const idleMs=15000;
  let loops, pollError=null, workerError=null, lastPollAt=null, failures=0, nextScan=0;
  let pollJob,workJob,closed=false;
  let activeFacts=null, unavailableKinds=[], scanError=null;
  function scan() {
    if(!active())return;
    const snapshotReady=Boolean(store.getMeta("lastSyncAt"));
    nextScan=now()+(snapshotReady ? 15000 : 1000);
    if(snapshotReady)store.tasks.materialize();
    const unavailable=new Set();
    const facts=feed.collect(snapshotReady,kind=>unavailable.add(kind));
    ledger.observe(facts,snapshotReady);
    unavailableKinds=[...unavailable];
    scanError=unavailable.size ? ()=>t("Часть источников уведомлений временно недоступна.","Some notification sources are temporarily unavailable.") : null;
    activeFacts=new Set(facts.map(f=>f.key));
  }
  async function poll() {
    if(!active())return idleMs;
    await config.operations?.refresh();
    if(!active())return idleMs;
    if(!ledger.pollLease())return 1500;
    try {
      const updates=await api.updates(ledger.offset(),signal);
      // Leave the offset unchanged if the long poll crossed the cutoff.
      if(!active())return idleMs;
      if(config.operations)await config.operations.refresh();
      if(!active())return idleMs;
      const acks=ledger.ingest(updates,u=>decodeUpdate(u,settings));
      await Promise.allSettled(acks.map(id=>api.answer(id,signal)));
      failures=0;pollError=null;lastPollAt=new Date(now()).toISOString();
      return updates.length ? 0 : 200;
    } catch(error) {
      if(signal.aborted)return 0;
      pollError=error instanceof TelegramError ? ()=>telegramErrorMessage(error.status) : ()=>t("Не удалось сохранить обновления Telegram.","Could not save Telegram updates.");
      if(error instanceof TelegramError && error.status===409)pollError=()=>t("Telegram сообщает о другом получателе обновлений. Проверь отдельного бота и webhook.","Another client is receiving Telegram updates. Check the dedicated bot and its webhook.");
      return Math.max(error.retryAfter || 0,backoff(++failures));
    }
  }
  async function processInput(input) {
    let result;
    try {result=await chat.handle(input);}
    catch(error) {
      // Service errors can contain addresses or ECN data. External messages use a fixed vocabulary.
      const text=error.status===403 ? t("Действие отключено в настройках JARVIS.","This action is disabled in JARVIS settings.") :
        error.status===409 || error.status===410 ? t("Предложение изменилось или уже обработано. Проверь Command Center.","The proposal changed or has already been processed. Check Command Center.") :
        t("Операция не подтверждена. Проверь историю в Command Center.","The action was not confirmed. Check the history in Command Center.");
      result={view:{text}};
    }
    ledger.finishInput(input,result);
  }
  async function deliver(row) {
    let spec=row.spec;
    const arrival=spec.kind==="arrival" || spec.kind==="arrivalReady";
    if(arrival){
      const task=feed.tasks().find(t=>t.rowId===spec.rowId);
      if(!task){ledger.delivered(row.id,"skipped");return;}
      // A row can change while its first alert is waiting behind other deliveries.
      const ready=task.status==="COMPLETED";
      spec={kind:ready ? "arrivalReady" : "arrival",key:"arrival/"+spec.rowId,rowId:task.rowId,
        taskId:task.id,sourceVersion:task.sourceVersion,...(ready ? {noticeKey:"review/"+task.id} : {})};
    }
    if(ledger.isQuiet(row.peer,spec) || (!arrival && spec.key && !activeFacts?.has(spec.key))){
      ledger.delivered(row.id,"skipped");return;
    }
    const view=chat.notification(spec);
    if(!view){ledger.delivered(row.id,"skipped");return;}
    if(!active()){ledger.delivered(row.id,"ready");return;}
    const keyboard=ledger.keyboard(row,view.buttons);
    try {
      const id=await api.send(row.peer.split(":")[1],view.text,keyboard,signal);
      ledger.delivered(row.id,"sent",id,0,spec);
    } catch(error) {
      if(error.status===429 || error.beforeConnection) {
        ledger.delivered(row.id,"ready",null,now()+Math.max(error.retryAfter || 0,backoff(row.attempts+1)));
      } else if(error.status>=400 && error.status<500 && error.status!==408) ledger.delivered(row.id,"failed");
      else ledger.delivered(row.id,"unknown");
    }
  }
  async function work() {
    if(!active())return;
    if(now()>=nextScan){
      try {scan();}
      catch {activeFacts=null;nextScan=now()+5000;scanError=()=>t("Не удалось обновить список уведомлений.","Could not refresh notifications.");}
    }
    try {
      for(let n=0;n<12 && active();n++){
        const input=ledger.claimInput();if(!input)break;
        await processInput(input);
      }
      if(active()) {
        const row=ledger.claimOutput(activeFacts!==null,unavailableKinds);
        if(row)await deliver(row);
      }
      workerError=null;
    } catch {workerError=()=>t("Не удалось обработать очередь Telegram.","Could not process the Telegram queue.");}
  }
  function pollOnce(){return pollJob ||= poll().finally(()=>{pollJob=null;});}
  function runOnce(){
    if(!active())return Promise.resolve();
    return workJob ||= (config.operations ? config.operations.withLease("telegram",work) : work())
      .catch(()=>{workerError=()=>t("Не удалось прочитать очередь Telegram.","Could not read the Telegram queue.");}).finally(()=>{workJob=null;});
  }
  async function polling(){
    while(!signal.aborted){
      let ms;
      try{ms=await pollOnce();}catch{pollError=()=>t("Очередь Telegram недоступна.","The Telegram queue is unavailable.");ms=5000;}
      if(ms && !signal.aborted)await wait(ms,signal);
    }
  }
  async function working(){
    while(!signal.aborted){await runOnce();if(!signal.aborted)await wait(active()?500:idleMs,signal);}
  }
  return {pollOnce,runOnce,scan,
    snapshotSaved(){nextScan=0;if(!closed)void runOnce();},
    start(){
      if(loops || closed)return;
      loops=[working(),polling()];
    },
    status(){return {enabled:true,lastPollAt,error:(pollError || workerError || scanError)?.() ?? null,deliveries:ledger.counts()};},
    async close(){
      if(closed)return;
      closed=true;controller.abort();await Promise.allSettled([...(loops || []),pollJob,workJob]);ledger.close();
    }};
}
