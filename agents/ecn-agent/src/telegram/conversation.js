import { t as tr } from "../i18n.js";
import { localDate, reminderTime } from "./commands.js";
import { channels } from "../communication/topics.js";

const statuses=()=>({QUEUED:tr("в очереди","queued"),ANALYZING:tr("идёт анализ","analysis in progress"),WAITING_FOR_USER:tr("ожидает решения","awaiting a decision"),
  COMPLETED:tr("разбор готов","analysis ready"),BLOCKED:tr("заблокирована","blocked"),FAILED:tr("ошибка","failed"),STALE:tr("устарела","outdated")});
const targetOf=t=>({taskId:t.id,sourceVersion:t.sourceVersion});
const button=(text,op,data={},expires)=>({text,binding:{...data,op},expires});
const say=(text,buttons=[])=>({text,buttons});
const outdated=()=>tr("Эта версия больше не актуальна. Открой текущую задачу через /tasks.","This version is out of date. Open the current task using /tasks.");
const help=()=>tr("Я могу показать очередь и источники, найти задачи на сегодня и отложить напоминание. Примеры: «Какие задачи на сегодня?», «Напомни #12 в пятницу», «Подготовь комментарий #12». Можно писать и по-английски.","I can show the queue and sources, find today’s tasks or snooze a reminder. Try “What needs my attention today?”, “Remind me about #12 on Friday” or “Draft a comment #12”. You can also write in Russian.");
const mutating=new Set(["confirm","reject","retry","dismiss","snooze","draft","followupDraft","confirmAnswer"]);
const actionLabel=a=>a.type==="comment.send" ? tr("комментарий","comment") : tr("список согласующих","list of approvers");
const outcomes=()=>({COMPLETED:tr("Запись подтверждена чтением Smartsheet.","The update was verified in Smartsheet."),CANCELLED:tr("Предложение отклонено.","Proposal rejected."),
  VERIFYING:tr("Нужна сверка результата в Command Center.","Verify the result in Command Center."),EXECUTING:tr("Отправка уже зарегистрирована.","This submission has already been recorded."),
  STALE:outdated(),FAILED:tr("Операция завершилась с ошибкой. Подробности в Command Center.","The action failed. See Command Center for details.")});

export function telegramConversation({jarvis,feed,ledger,config,now=Date.now}) {
  const zone=config.numberingTimeZone || "America/New_York";
  const url=t=>"http://127.0.0.1:"+config.port+"/jarvis?task="+t.id;
  const local=t=>tr("На компьютере с агентом\n","Open on the computer running the agent\n")+url(t);
  function current(ref) {
    const task=ref?.taskId && jarvis.getTask(ref.taskId);
    return task && task.status!=="STALE" && task.sourceVersion===ref.sourceVersion ? task : null;
  }
  function views(task){
    const t=targetOf(task);
    return [[button(tr("Подробнее","Details"),"details",t),button(tr("Источники","Sources"),"sources",t)],
      [button(tr("Напомнить завтра","Remind me tomorrow"),"snooze",{...t,days:1}),button(tr("Скрыть","Dismiss"),"dismiss",t)]];
  }
  function pending(task){return jarvis.actions.list(task.id).filter(a=>a.status==="WAITING_FOR_USER" && a.sourceVersion===task.sourceVersion && Date.parse(a.expiresAt)>now());}
  function actionView(task,a,rejectOnly=false) {
    const target={...targetOf(task),actionId:a.id,actionVersion:a.version}, expires=Date.parse(a.expiresAt);
    const decision=[button(tr("Отклонить","Reject"),"reject",target,expires)];
    if(!rejectOnly)decision.unshift(button(tr("Подтвердить","Confirm"),"confirm",target,expires));
    const view=say(tr("Задача #","Task #")+task.eventId+tr(" · к отправке "," · ready to send · ")+actionLabel(a)+tr(" · предложение "," · proposal ")+a.id.slice(0,8)+
      tr(". Сверь точный текст или адресатов в Command Center перед подтверждением.\n",". Check the exact text or recipients in Command Center before confirming.\n")+local(task)+"&action="+a.id,
      [decision,
       [button(tr("Изменить","Edit"),"edit",target,expires),button(tr("Напомнить завтра","Remind me tomorrow"),"snooze",{...targetOf(task),days:1})]]);
    return {...view,noticeKey:"action/"+a.id};
  }
  function details(task) {
    const buttons=views(task);
    const actions=pending(task);
    if(actions.length)buttons.unshift([button(tr("Предложения к отправке","Review proposals"),"actions",targetOf(task))]);
    if(["BLOCKED","FAILED","WAITING_FOR_USER"].includes(task.status))buttons.push([button(tr("Повторить разбор","Retry analysis"),"retry",{...targetOf(task),attempt:task.attempts})]);
    const analysis=task.result?.analysis;
    return say(tr("Задача #","Task #")+task.eventId+" · "+(statuses()[task.status] || tr("в работе","in progress"))+
      (analysis ? tr("\nОткрытых вопросов в разборе — ","\nOpen questions · ")+(analysis.questions?.length || 0)+tr(". Предложенных шагов — ",". Suggested steps · ")+(analysis.nextSteps?.length || 0)+"." : "")+
      (actions.length ? tr("\nОжидают подтверждения — ","\nAwaiting confirmation · ")+actions.length+"." : "")+
      (task.dueDate ? tr("\nСрок ","\nDue ")+task.dueDate : "")+"\n"+local(task),buttons);
  }
  function choices(tasks,intent,title,page=0) {
    if(!tasks.length)return say(tr("Подходящих задач сейчас нет.","No matching tasks right now."),[[button(tr("Вся очередь","All tasks"),"list")]]);
    const start=Math.max(0,Math.min(page,Math.ceil(tasks.length/6)-1))*6;
    const slice=tasks.slice(start,start+6);
    const rows=slice.map(t=>[button("#"+t.eventId+" · "+(statuses()[t.status] || tr("в работе","in progress")),intent.op,{...intent,...targetOf(t)})]);
    const nav=[];
    if(start)nav.push(button(tr("Назад","Back"),"page",{intent,page:start/6-1}));
    if(start+6<tasks.length)nav.push(button(tr("Ещё","More"),"page",{intent,page:start/6+1}));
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
    if(fact.kind==="monitor")return say(tr("У JARVIS возникла ошибка синхронизации или очереди. Проверь Command Center.","JARVIS encountered a sync or queue error. Check Command Center."),[[button(tr("Очередь","Queue"),"list")]]);
    const t=current(fact);
    if(!t)return null;
    if(config.jarvisCommunicationEnabled && ["followup","answered"].includes(fact.kind) && !feed.currentNotice(fact))return null;
    if(fact.kind==="action"){
      const a=pending(t).find(a=>a.id===fact.actionId && a.version===fact.actionVersion);
      return a && actionView(t,a);
    }
    if(fact.kind==="problem" && !["FAILED","BLOCKED"].includes(t.status))return null;
    if(["review","arrivalReady"].includes(fact.kind) && t.status!=="COMPLETED")return null;
    const names={arrival:tr("Появилась новая задача ECN","New ECN task"),arrivalReady:tr("Появилась новая задача ECN. Разбор готов","New ECN task. Analysis ready"),review:tr("Готов разбор ECN","ECN analysis ready"),
      approvers:tr("Подготовлены рекомендации по согласующим","Approver recommendations ready"),answered:tr("Сверка follow-up отметила ответ или закрытие вопроса","Follow-up review found a reply or marked a question as resolved"),
      discussion:tr("В обсуждении ECN появилось новое сообщение","New comment in the ECN discussion"),followup:tr("Готова рекомендация follow-up","Follow-up suggestion ready"),
      problem:tr("Для продолжения разбора требуется внимание","The analysis needs your attention"),reminder:tr("Запланированное напоминание","Scheduled reminder")};
    const buttons=views(t);
    if(fact.kind==="approvers")buttons.unshift([button(tr("Согласование","Approvals"),"editApproval",targetOf(t))]);
    if(fact.kind==="followup")buttons.unshift([button(tr("Подготовить follow-up","Draft a follow-up"),"followupDraft",targetOf(t))]);
    if(fact.kind==="followup" && config.jarvisCommunicationEnabled)buttons.unshift([button(tr("Ответ получен","Reply received"),"answerReceived",targetOf(t))]);
    if(fact.kind==="problem")buttons.unshift([button(tr("Повторить разбор","Retry analysis"),"retry",{...targetOf(t),attempt:t.attempts})]);
    return say(names[fact.kind]+" · #"+t.eventId+"\n"+local(t),buttons);
  }
  async function handle(input) {
    const {peer,request,at}=input;
    let intent=request.intent || {};
    if(request.button){
      intent=ledger.button(peer,request.button,request.messageId);
      if(!intent || intent.used)return {view:say(tr("Кнопка уже обработана или устарела. Открой /tasks.","This button has already been used or has expired. Open /tasks."))};
    }
    if(intent.op==="help")return {view:say(help(),[[button(tr("Задачи на сегодня","Today’s tasks"),"list",{filter:"today"}),button(tr("Вся очередь","All tasks"),"list")]])};
    if(intent.op==="clarify")return {view:say(tr("Выбери одну задачу или укажи один номер # из /tasks.","Select one task or provide a single task number from /tasks.")),target:null};
    if(intent.op==="page")return {view:choices(matching(intent.intent),intent.intent,tr("Выбери задачу","Select a task"),intent.page),target:null};
    if(intent.op==="list" || (intent.op==="followups" && !intent.alias && !intent.number && !intent.taskId)){
      const filter=intent.filter || (intent.op==="followups" ? "followups" : undefined);
      const titles={today:tr("Требуют внимания сегодня","Needs attention today"),followups:tr("Ожидают follow-up","Awaiting follow-up"),"followups-week":tr("Ожидают ответа больше семи дней","Waiting more than seven days for a reply")};
      return {view:choices(filtered(filter),{op:"details",filter},titles[filter] || tr("Активные задачи","Active tasks")),target:null};
    }
    if(request.button && intent.actionId && ["confirm","reject"].includes(intent.op)){
      const a=jarvis.actions.detail(intent.actionId);
      if(a.version!==intent.actionVersion || a.taskId!==intent.taskId || a.sourceVersion!==intent.sourceVersion)return {view:say(outdated())};
      const outcome=outcomes()[a.status];
      if(outcome)return {view:say(outcome),consume:request.button};
    }
    let t;
    if(intent.taskId)t=current(intent);
    else if(intent.alias || intent.number){
      const matches=matching(intent);
      if(matches.length>1)return {view:choices(matches,intent,tr("Найдено несколько задач. Выбери одну","Several tasks match. Select one")),target:null};
      t=matches[0];
    }
    else {
      const last=ledger.context(peer,request.replyTo);
      if(last && !last.ambiguous)t=current(last);
      else {
        const candidates=feed.tasks();
        if(candidates.length!==1 || request.replyTo || last?.ambiguous)return {view:choices(candidates,intent,tr("Уточни, к какой задаче относится запрос","Which task does this request refer to?")),target:null};
        t=candidates[0];
      }
    }
    if(t && !intent.taskId)t=current(targetOf(t));
    if(!t)return {view:say(outdated()),target:null};
    const target=targetOf(t), reply=view=>({view,target,consume:request.button && mutating.has(intent.op) ? request.button : null});
    const correspondence="http://127.0.0.1:"+config.port+"/followups?row="+encodeURIComponent(t.rowId);
    if (intent.op==="cancelPrompt" && intent.received && config.jarvisCommunicationEnabled) {
      const proposed=pending(t).filter(a=>!intent.type || a.type===intent.type);
      if (proposed.every(a=>a.payload?.followup) && feed.rowFollowups(t.rowId).requests?.some(q=>!q.ambiguous))
        intent={...intent,op:"answerReceived"};
    }
    if(["answerReceived","confirmAnswer"].includes(intent.op)){
      if(!config.jarvisCommunicationEnabled)return reply(say(tr("Учёт ответов вне Smartsheet выключен.","Tracking replies outside Smartsheet is disabled.")));
      if(intent.op==="confirmAnswer"){
        if(!request.button)return reply(say(outdated()));
        try {await feed.answer({rowId:t.rowId,key:intent.key,basis:intent.basis,channel:intent.channel,note:""});}
        catch(e){if(e.status===409)return reply(say(outdated()));throw e;}
        return reply(say(tr("Ответ по вопросу задачи #","Reply recorded for task #")+t.eventId+tr(" отмечен. Очередь напоминаний обновлена.",". The reminder queue has been updated.")));
      }
      const topics=feed.rowFollowups(t.rowId).requests || [];
      const entry=intent.key ? topics.find(q=>q.key===intent.key && q.basis===intent.basis && !q.ambiguous) :
        topics.length===1 && !topics[0].ambiguous ? topics[0] : null;
      if(!entry){
        if(intent.key)return reply(say(outdated()));
        if(!topics.some(q=>!q.ambiguous))return reply(say(tr("Нет вопросов, по которым можно отметить ответ.\n","There are no questions eligible for reply tracking.\n")+correspondence));
        const start=Math.min(intent.start || 0,Math.floor((topics.length-1)/6)*6);
        const choices=topics.slice(start,start+6).flatMap((q,i)=>q.ambiguous ? [] : [[button(tr("Вопрос ","Question ")+(start+i+1),"answerReceived",
          {...target,key:q.key,basis:q.basis,channel:intent.channel})]]);
        if(start)choices.push([button(tr("Назад","Back"),"answerReceived",{...target,channel:intent.channel,start:start-6})]);
        if(start+6<topics.length)choices.push([button(tr("Ещё","More"),"answerReceived",{...target,channel:intent.channel,start:start+6})]);
        return reply(say(tr("Выбери вопрос задачи #","Select a question for task #")+t.eventId+tr(". Номера вопросов и текст видны на компьютере.\n",". View the question numbers and text on your computer.\n")+correspondence,choices));
      }
      const ref={...target,key:entry.key,basis:entry.basis};
      if(!Object.hasOwn(channels,intent.channel))return reply(say(tr("Где получен ответ?","Where did you receive the reply?"),Object.entries(channels).map(([id,label])=>[button(label,"answerReceived",{...ref,channel:id})])));
      const number=topics.indexOf(entry)+1;
      return reply(say(tr("Отметить ответ на вопрос ","Record a reply to question ")+number+tr(" задачи #"," for task #")+t.eventId+tr("? Канал — ","? Channel · ")+channels[intent.channel]+".\n"+correspondence,
        [[button(tr("Отметить ответ","Record reply"),"confirmAnswer",{...ref,channel:intent.channel})]]));
    }
    if(intent.op==="details")return reply(details(t));
    if(intent.op==="sources")return reply(say(tr("Задача #","Task #")+t.eventId+tr(". Источников в сохранённом разборе: ",". Sources in the saved analysis · ")+(t.result?.sources?.length || 0)+
      tr(". Основания по отделам и материалы доступны в Command Center.\n",". Check Command Center for department rationale and supporting materials.\n")+local(t)+"&sources=1"));
    if(intent.op==="followups")return reply(say(tr("Очередь follow-up на компьютере с агентом\n","Open the follow-up queue on the computer running the agent\n")+correspondence));
    if(intent.op==="when")return reply(say(tr("Когда напомнить? Можно написать «через три дня» вместе с «напомни».","When should I remind you? Try “Remind me in three days”."),
      [[button(tr("Завтра в 09:00","Tomorrow at 09:00"),"snooze",{...target,days:1}),button(tr("Через три дня","In three days"),"snooze",{...target,days:3})]]));
    if(intent.op==="snooze" || intent.op==="dismiss"){
      const reference=Math.min(request.sentAt || at,at);
      const until=intent.op==="dismiss" ? null : reminderTime(reference,intent,zone);
      const text=until===null ? tr("Уведомления этой версии скрыты.","Notifications for this version have been dismissed.") : tr("Напомню ","I’ll remind you on ")+localDate(until,zone)+tr(" в 09:00 ("," at 09:00 (")+zone+").";
      return {...reply(say(tr("Задача #","Task #")+t.eventId+". "+text)),quiet:{...target,until}};
    }
    if(intent.op==="retry"){
      if(!request.button || intent.attempt!==t.attempts)return reply(say(outdated()));
      jarvis.retry(t.id,t.sourceVersion);
      return reply(say(tr("Задача #","Task #")+t.eventId+tr(" возвращена в очередь."," is back in the queue.")));
    }
    if(intent.op==="draft" || intent.op==="followupDraft"){
      let payload;
      if(intent.op==="followupDraft"){
        const items=feed.followups().items.filter(item=>item.rowId===t.rowId && !item.blocked);
        if(!items.length)return reply(say(tr("Для этой задачи пока нет готового follow-up.\n","No follow-up is ready for this task yet.\n")+local(t)));
        if(!intent.basis && items.length>1){
          const start=Math.min(intent.start || 0,Math.floor((items.length-1)/6)*6);
          const buttons=items.slice(start,start+6).map((item,i)=>[button(tr("Запрос ","Request ")+(start+i+1),"followupDraft",{...target,basis:item.basis})]);
          if(start+6<items.length)buttons.push([button(tr("Ещё","More"),"followupDraft",{...target,start:start+6})]);
          return reply(say(tr("Выбери запрос для #","Select a request for #")+t.eventId+tr(". Тексты доступны на компьютере.\nhttp://127.0.0.1:",". View the text on your computer.\nhttp://127.0.0.1:")+config.port+"/followups",buttons));
        }
        const item=intent.basis ? items.find(i=>i.basis===intent.basis) : items[0];
        if(!item)return reply(say(outdated()));
        payload={text:item.draft,discussionId:item.discussionId,followup:{basis:item.basis,operationId:item.operationId}};
      } else {
        const text=intent.text || t.result?.analysis?.draftComment;
        if(!text)return reply(say(tr("Черновик можно ввести в Command Center.\n","Write a draft in Command Center.\n")+local(t)));
        payload={text};
      }
      const requestKey=config.telegram.botId+"/"+input.update_id;
      const a=jarvis.actions.propose({taskId:t.id,sourceVersion:t.sourceVersion,type:"comment.send",payload},requestKey);
      return reply(a.status==="WAITING_FOR_USER" ? actionView(t,a) : say(tr("Предложение уже обработано.\n","The proposal has already been processed.\n")+local(t)));
    }
    if(intent.actionId){
      const a=pending(t).find(a=>a.id===intent.actionId && a.version===intent.actionVersion);
      if(!a)return reply(say(outdated()));
      if(intent.op==="edit")return reply(say(tr("Открой эту версию черновика на компьютере, исправь и сохрани.\n","Open this draft version on your computer, edit it and save your changes.\n")+local(t)+"&edit="+a.id));
      if(intent.op==="inspect" || intent.op==="inspectCancel")return reply(actionView(t,a,intent.op==="inspectCancel"));
      if(request.button && ["confirm","reject"].includes(intent.op)){
        const receipt=await jarvis.actions[intent.op](a.id,{version:a.version});
        return reply(say(outcomes()[receipt.status] || tr("Проверь историю действия в Command Center.","Check the action history in Command Center.")));
      }
      return reply(say(outdated()));
    }
    if(intent.op==="editApproval"){
      const a=pending(t).find(a=>a.type==="approval.dispatch");
      const query=a ? "&edit="+a.id : "&prepare=approval";
      return reply(say(tr("Проверь подразделения и выбери сотрудников в редакторе на компьютере.\n","Review the departments and choose approvers in the editor on your computer.\n")+local(t)+query+
        (Number.isInteger(intent.only) ? "&only="+intent.only : "")));
    }
    if(["actions","edit","cancelPrompt"].includes(intent.op)){
      const actions=pending(t).filter(a=>!intent.type || a.type===intent.type);
      if(!actions.length)return reply(say(tr("Для #","Task #")+t.eventId+tr(" пока нет предложения к отправке. Редактор доступен на компьютере.\n"," has no proposal ready to send. Open the editor on your computer.\n")+local(t)));
      if(actions.length===1 && intent.op!=="edit")return reply(actionView(t,actions[0],intent.op==="cancelPrompt"));
      const op={edit:"edit",cancelPrompt:"inspectCancel",actions:"inspect"}[intent.op];
      return reply(say(tr("Выбери предложение для #","Choose a proposal for #")+t.eventId,actions.map(a=>[button(actionLabel(a),op,
        {...target,actionId:a.id,actionVersion:a.version},Date.parse(a.expiresAt))])));
    }
    return reply(say(help()));
  }
  return {handle,notification};
}
