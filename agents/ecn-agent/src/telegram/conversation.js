import { localDate, reminderTime } from "./commands.js";
import { channels } from "../communication/topics.js";

const statuses={QUEUED:"в очереди",ANALYZING:"идёт анализ",WAITING_FOR_USER:"ожидает решения",
  COMPLETED:"разбор готов",BLOCKED:"заблокирована",FAILED:"ошибка",STALE:"устарела"};
const targetOf=t=>({taskId:t.id,sourceVersion:t.sourceVersion});
const button=(text,op,data={},expires)=>({text,binding:{...data,op},expires});
const say=(text,buttons=[])=>({text,buttons});
const outdated="Эта версия больше не актуальна. Открой текущую задачу через /tasks.";
const help="Я могу показать очередь и источники, найти задачи на сегодня и отложить напоминание. Примеры: «Какие задачи на сегодня?», «Напомни #12 в пятницу», «Подготовь комментарий #12». Можно писать и по-английски.";
const mutating=new Set(["confirm","reject","retry","dismiss","snooze","draft","followupDraft","confirmAnswer"]);
const actionLabel=a=>a.type==="comment.send" ? "комментарий" : "список согласующих";
const outcomes={COMPLETED:"Запись подтверждена чтением Smartsheet.",CANCELLED:"Предложение отклонено.",
  VERIFYING:"Нужна сверка результата в Command Center.",EXECUTING:"Отправка уже зарегистрирована.",
  STALE:outdated,FAILED:"Операция завершилась с ошибкой. Подробности в Command Center."};

export function telegramConversation({jarvis,feed,ledger,config,now=Date.now}) {
  const zone=config.numberingTimeZone || "America/New_York";
  const url=t=>"http://127.0.0.1:"+config.port+"/jarvis?task="+t.id;
  const local=t=>"На компьютере с агентом\n"+url(t);
  function current(ref) {
    const task=ref?.taskId && jarvis.getTask(ref.taskId);
    return task && task.status!=="STALE" && task.sourceVersion===ref.sourceVersion ? task : null;
  }
  function views(task){
    const t=targetOf(task);
    return [[button("Подробнее","details",t),button("Источники","sources",t)],
      [button("Напомнить завтра","snooze",{...t,days:1}),button("Скрыть","dismiss",t)]];
  }
  function pending(task){return jarvis.actions.list(task.id).filter(a=>a.status==="WAITING_FOR_USER" && a.sourceVersion===task.sourceVersion && Date.parse(a.expiresAt)>now());}
  function actionView(task,a,rejectOnly=false) {
    const target={...targetOf(task),actionId:a.id,actionVersion:a.version}, expires=Date.parse(a.expiresAt);
    const decision=[button("Отклонить","reject",target,expires)];
    if(!rejectOnly)decision.unshift(button("Подтвердить","confirm",target,expires));
    const view=say("Задача #"+task.eventId+" · к отправке "+actionLabel(a)+" · предложение "+a.id.slice(0,8)+
      ". Сверь точный текст или адресатов в Command Center перед подтверждением.\n"+local(task)+"&action="+a.id,
      [decision,
       [button("Изменить","edit",target,expires),button("Напомнить завтра","snooze",{...targetOf(task),days:1})]]);
    return {...view,noticeKey:"action/"+a.id};
  }
  function details(task) {
    const buttons=views(task);
    const actions=pending(task);
    if(actions.length)buttons.unshift([button("Предложения к отправке","actions",targetOf(task))]);
    if(["BLOCKED","FAILED","WAITING_FOR_USER"].includes(task.status))buttons.push([button("Повторить разбор","retry",{...targetOf(task),attempt:task.attempts})]);
    const analysis=task.result?.analysis;
    return say("Задача #"+task.eventId+" · "+(statuses[task.status] || "в работе")+
      (analysis ? "\nОткрытых вопросов в разборе — "+(analysis.questions?.length || 0)+". Предложенных шагов — "+(analysis.nextSteps?.length || 0)+"." : "")+
      (actions.length ? "\nОжидают подтверждения — "+actions.length+"." : "")+
      (task.dueDate ? "\nСрок "+task.dueDate : "")+"\n"+local(task),buttons);
  }
  function choices(tasks,intent,title,page=0) {
    if(!tasks.length)return say("Подходящих задач сейчас нет.",[[button("Вся очередь","list")]]);
    const start=Math.max(0,Math.min(page,Math.ceil(tasks.length/6)-1))*6;
    const slice=tasks.slice(start,start+6);
    const rows=slice.map(t=>[button("#"+t.eventId+" · "+(statuses[t.status] || "в работе"),intent.op,{...intent,...targetOf(t)})]);
    const nav=[];
    if(start)nav.push(button("Назад","page",{intent,page:start/6-1}));
    if(start+6<tasks.length)nav.push(button("Ещё","page",{intent,page:start/6+1}));
    if(nav.length)rows.push(nav);
    return say(title+" · "+tasks.length,rows);
  }
  function filtered(filter) {
    const list=feed.tasks();
    if(filter==="today"){
      const today=localDate(now(),zone);
      return list.filter(t=>t.needsConfirmation || t.needsVerification || ["WAITING_FOR_USER","BLOCKED","FAILED"].includes(t.status) || (t.dueDate && t.dueDate<=today));
    }
    if(filter==="followups" || filter==="followups-week"){
      const report=feed.followups(filter==="followups-week" ? 7 : undefined);
      const ids=new Set(filter==="followups-week" ? report.awaitingRowIds : (report.requests || report.items).map(i=>i.rowId));
      return list.filter(t=>ids.has(t.rowId));
    }
    return list;
  }
  function matching(intent){
    const tasks=filtered(intent.filter);
    if(intent.alias)return tasks.filter(t=>String(t.eventId)===intent.alias);
    if(intent.number)return tasks.filter(t=>t.ecnNumber===intent.number);
    return tasks;
  }
  function notification(fact){
    if(fact.kind==="reply")return fact;
    if(fact.kind==="monitor")return say("У JARVIS возникла ошибка синхронизации или очереди. Проверь Command Center.",[[button("Очередь","list")]]);
    const t=current(fact);
    if(!t)return null;
    if(config.jarvisCommunicationEnabled && ["followup","answered"].includes(fact.kind) && !feed.currentNotice(fact))return null;
    if(fact.kind==="action"){
      const a=pending(t).find(a=>a.id===fact.actionId && a.version===fact.actionVersion);
      return a && actionView(t,a);
    }
    if(fact.kind==="problem" && !["FAILED","BLOCKED"].includes(t.status))return null;
    if(["review","arrivalReady"].includes(fact.kind) && t.status!=="COMPLETED")return null;
    const names={arrival:"Появилась новая задача ECN",arrivalReady:"Появилась новая задача ECN. Разбор готов",review:"Готов разбор ECN",
      approvers:"Подготовлены рекомендации по согласующим",answered:"Сверка follow-up отметила ответ или закрытие вопроса",
      discussion:"В обсуждении ECN появилось новое сообщение",followup:"Готова рекомендация follow-up",
      problem:"Для продолжения разбора требуется внимание",reminder:"Запланированное напоминание"};
    const buttons=views(t);
    if(fact.kind==="approvers")buttons.unshift([button("Согласование","editApproval",targetOf(t))]);
    if(fact.kind==="followup")buttons.unshift([button("Подготовить follow-up","followupDraft",targetOf(t))]);
    if(fact.kind==="followup" && config.jarvisCommunicationEnabled)buttons.unshift([button("Ответ получен","answerReceived",targetOf(t))]);
    if(fact.kind==="problem")buttons.unshift([button("Повторить разбор","retry",{...targetOf(t),attempt:t.attempts})]);
    return say(names[fact.kind]+" · #"+t.eventId+"\n"+local(t),buttons);
  }
  async function handle(input) {
    const {peer,request,at}=input;
    let intent=request.intent || {};
    if(request.button){
      intent=ledger.button(peer,request.button,request.messageId);
      if(!intent || intent.used)return {view:say("Кнопка уже обработана или устарела. Открой /tasks.")};
    }
    if(intent.op==="help")return {view:say(help,[[button("Задачи на сегодня","list",{filter:"today"}),button("Вся очередь","list")]])};
    if(intent.op==="clarify")return {view:say("Выбери одну задачу или укажи один номер # из /tasks."),target:null};
    if(intent.op==="page")return {view:choices(matching(intent.intent),intent.intent,"Выбери задачу",intent.page),target:null};
    if(intent.op==="list" || (intent.op==="followups" && !intent.alias && !intent.number && !intent.taskId)){
      const filter=intent.filter || (intent.op==="followups" ? "followups" : undefined);
      const titles={today:"Требуют внимания сегодня",followups:"Ожидают follow-up","followups-week":"Ожидают ответа больше семи дней"};
      return {view:choices(filtered(filter),{op:"details",filter},titles[filter] || "Активные задачи"),target:null};
    }
    if(request.button && intent.actionId && ["confirm","reject"].includes(intent.op)){
      const a=jarvis.actions.detail(intent.actionId);
      if(a.version!==intent.actionVersion || a.taskId!==intent.taskId || a.sourceVersion!==intent.sourceVersion)return {view:say(outdated)};
      if(outcomes[a.status])return {view:say(outcomes[a.status]),consume:request.button};
    }
    let t;
    if(intent.taskId)t=current(intent);
    else if(intent.alias || intent.number){
      const matches=matching(intent);
      if(matches.length>1)return {view:choices(matches,intent,"Найдено несколько задач. Выбери одну"),target:null};
      t=matches[0];
    }
    else {
      const last=ledger.context(peer,request.replyTo);
      if(last && !last.ambiguous)t=current(last);
      else {
        const candidates=feed.tasks();
        if(candidates.length!==1 || request.replyTo || last?.ambiguous)return {view:choices(candidates,intent,"Уточни, к какой задаче относится запрос"),target:null};
        t=candidates[0];
      }
    }
    if(t && !intent.taskId)t=current(targetOf(t));
    if(!t)return {view:say(outdated),target:null};
    const target=targetOf(t), reply=view=>({view,target,consume:request.button && mutating.has(intent.op) ? request.button : null});
    const correspondence="http://127.0.0.1:"+config.port+"/followups?row="+encodeURIComponent(t.rowId);
    if (intent.op==="cancelPrompt" && intent.received && config.jarvisCommunicationEnabled) {
      const proposed=pending(t).filter(a=>!intent.type || a.type===intent.type);
      if (proposed.every(a=>a.payload?.followup) && feed.rowFollowups(t.rowId).requests?.some(q=>!q.ambiguous))
        intent={...intent,op:"answerReceived"};
    }
    if(["answerReceived","confirmAnswer"].includes(intent.op)){
      if(!config.jarvisCommunicationEnabled)return reply(say("Учёт ответов вне Smartsheet выключен."));
      if(intent.op==="confirmAnswer"){
        if(!request.button)return reply(say(outdated));
        try {await feed.answer({rowId:t.rowId,key:intent.key,basis:intent.basis,channel:intent.channel,note:""});}
        catch(e){if(e.status===409)return reply(say(outdated));throw e;}
        return reply(say("Ответ по вопросу задачи #"+t.eventId+" отмечен. Очередь напоминаний обновлена."));
      }
      const topics=feed.rowFollowups(t.rowId).requests || [];
      const entry=intent.key ? topics.find(q=>q.key===intent.key && q.basis===intent.basis && !q.ambiguous) :
        topics.length===1 && !topics[0].ambiguous ? topics[0] : null;
      if(!entry){
        if(intent.key)return reply(say(outdated));
        if(!topics.some(q=>!q.ambiguous))return reply(say("Нет вопросов, по которым можно отметить ответ.\n"+correspondence));
        const start=Math.min(intent.start || 0,Math.floor((topics.length-1)/6)*6);
        const choices=topics.slice(start,start+6).flatMap((q,i)=>q.ambiguous ? [] : [[button("Вопрос "+(start+i+1),"answerReceived",
          {...target,key:q.key,basis:q.basis,channel:intent.channel})]]);
        if(start)choices.push([button("Назад","answerReceived",{...target,channel:intent.channel,start:start-6})]);
        if(start+6<topics.length)choices.push([button("Ещё","answerReceived",{...target,channel:intent.channel,start:start+6})]);
        return reply(say("Выбери вопрос задачи #"+t.eventId+". Номера вопросов и текст видны на компьютере.\n"+correspondence,choices));
      }
      const ref={...target,key:entry.key,basis:entry.basis};
      if(!Object.hasOwn(channels,intent.channel))return reply(say("Где получен ответ?",Object.entries(channels).map(([id,label])=>[button(label,"answerReceived",{...ref,channel:id})])));
      const number=topics.indexOf(entry)+1;
      return reply(say("Отметить ответ на вопрос "+number+" задачи #"+t.eventId+"? Канал — "+channels[intent.channel]+".\n"+correspondence,
        [[button("Отметить ответ","confirmAnswer",{...ref,channel:intent.channel})]]));
    }
    if(intent.op==="details")return reply(details(t));
    if(intent.op==="sources")return reply(say("Задача #"+t.eventId+". Источников в сохранённом разборе: "+(t.result?.sources?.length || 0)+
      ". Основания по отделам и материалы доступны в Command Center.\n"+local(t)+"&sources=1"));
    if(intent.op==="followups")return reply(say("Очередь follow-up на компьютере с агентом\n"+correspondence));
    if(intent.op==="when")return reply(say("Когда напомнить? Можно написать «через три дня» вместе с «напомни».",
      [[button("Завтра в 09:00","snooze",{...target,days:1}),button("Через три дня","snooze",{...target,days:3})]]));
    if(intent.op==="snooze" || intent.op==="dismiss"){
      const reference=Math.min(request.sentAt || at,at);
      const until=intent.op==="dismiss" ? null : reminderTime(reference,intent,zone);
      const text=until===null ? "Уведомления этой версии скрыты." : "Напомню "+localDate(until,zone)+" в 09:00 ("+zone+").";
      return {...reply(say("Задача #"+t.eventId+". "+text)),quiet:{...target,until}};
    }
    if(intent.op==="retry"){
      if(!request.button || intent.attempt!==t.attempts)return reply(say(outdated));
      jarvis.retry(t.id,t.sourceVersion);
      return reply(say("Задача #"+t.eventId+" возвращена в очередь."));
    }
    if(intent.op==="draft" || intent.op==="followupDraft"){
      let payload;
      if(intent.op==="followupDraft"){
        const items=feed.followups().items.filter(item=>item.rowId===t.rowId && !item.blocked);
        if(!items.length)return reply(say("Для этой задачи пока нет готового follow-up.\n"+local(t)));
        if(!intent.basis && items.length>1){
          const start=Math.min(intent.start || 0,Math.floor((items.length-1)/6)*6);
          const buttons=items.slice(start,start+6).map((item,i)=>[button("Запрос "+(start+i+1),"followupDraft",{...target,basis:item.basis})]);
          if(start+6<items.length)buttons.push([button("Ещё","followupDraft",{...target,start:start+6})]);
          return reply(say("Выбери запрос для #"+t.eventId+". Тексты доступны на компьютере.\nhttp://127.0.0.1:"+config.port+"/followups",buttons));
        }
        const item=intent.basis ? items.find(i=>i.basis===intent.basis) : items[0];
        if(!item)return reply(say(outdated));
        payload={text:item.draft,discussionId:item.discussionId,followup:{basis:item.basis,operationId:item.operationId}};
      } else {
        const text=intent.text || t.result?.analysis?.draftComment;
        if(!text)return reply(say("Черновик можно ввести в Command Center.\n"+local(t)));
        payload={text};
      }
      const requestKey=config.telegram.botId+"/"+input.update_id;
      const a=jarvis.actions.propose({taskId:t.id,sourceVersion:t.sourceVersion,type:"comment.send",payload},requestKey);
      return reply(a.status==="WAITING_FOR_USER" ? actionView(t,a) : say("Предложение уже обработано.\n"+local(t)));
    }
    if(intent.actionId){
      const a=pending(t).find(a=>a.id===intent.actionId && a.version===intent.actionVersion);
      if(!a)return reply(say(outdated));
      if(intent.op==="edit")return reply(say("Открой эту версию черновика на компьютере, исправь и сохрани.\n"+local(t)+"&edit="+a.id));
      if(intent.op==="inspect" || intent.op==="inspectCancel")return reply(actionView(t,a,intent.op==="inspectCancel"));
      if(request.button && ["confirm","reject"].includes(intent.op)){
        const receipt=await jarvis.actions[intent.op](a.id,{version:a.version});
        return reply(say(outcomes[receipt.status] || "Проверь историю действия в Command Center."));
      }
      return reply(say(outdated));
    }
    if(intent.op==="editApproval"){
      const a=pending(t).find(a=>a.type==="approval.dispatch");
      const query=a ? "&edit="+a.id : "&prepare=approval";
      return reply(say("Проверь подразделения и выбери сотрудников в редакторе на компьютере.\n"+local(t)+query+
        (Number.isInteger(intent.only) ? "&only="+intent.only : "")));
    }
    if(["actions","edit","cancelPrompt"].includes(intent.op)){
      const actions=pending(t).filter(a=>!intent.type || a.type===intent.type);
      if(!actions.length)return reply(say("Для #"+t.eventId+" пока нет предложения к отправке. Редактор доступен на компьютере.\n"+local(t)));
      if(actions.length===1 && intent.op!=="edit")return reply(actionView(t,actions[0],intent.op==="cancelPrompt"));
      const op={edit:"edit",cancelPrompt:"inspectCancel",actions:"inspect"}[intent.op];
      return reply(say("Выбери предложение для #"+t.eventId,actions.map(a=>[button(actionLabel(a),op,
        {...target,actionId:a.id,actionVersion:a.version},Date.parse(a.expiresAt))])));
    }
    return reply(say(help));
  }
  return {handle,notification};
}
