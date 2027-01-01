import { hostname } from "node:os";
import { createHash } from "node:crypto";
import { t } from "../i18n.js";
import { sessionTokenUsage } from "../ai/openai.js";

const controlKey="jarvisControl/v1";
const defaults=()=>({version:0,overrides:{},history:[]});
const fail=status=>{throw Object.assign(new Error("Control panel request failed"),{status});};
const has=(obj,key)=>Object.hasOwn(obj,key);
const isObject=value=>value!==null && typeof value==="object" && !Array.isArray(value);
const text=(ru,en)=>()=>t(ru,en);

// A shared preference may narrow this installation's write permissions. It
// cannot install credentials, activate a missing service or grant new writes.
function catalog(base) {
  const hasAi=Boolean(base.openaiKey);
  const missingAi=text("Для ИИ нужен OPENAI_API_KEY.","Set OPENAI_API_KEY to use AI.");
  const installed=name=>text("На этом компьютере требуется "+name+".","This device requires "+name+".");
  const autoModes=["manual","auto"];
  const permissions=["disabled","confirm"];
  const disabled=["disabled"];
  const availableNumbering=Boolean(base.token && base.autoNumber);
  const learning=base.jarvisLearningEnabled!==false;
  const proactive=base.jarvisProactiveEnabled!==false;
  const implementation=base.jarvisImplementationMonitorEnabled!==false;
  const conversations=base.jarvisConversationIntelligenceEnabled!==false;
  const workflow=base.jarvisWorkflowMode || "disabled";
  const workflowAi=workflow!=="disabled" && hasAi && base.jarvisWorkflowAiAllowed!==false;
  const chat=base.jarvisChatEnabled!==false;
  const chatAi=hasAi && base.jarvisChatAiEnabled!==false;
  const followup=Boolean(base.jarvisCommunicationEnabled && base.jarvisActionsEnabled && base.followupEmail);
  const agent=["shadow","auto"].includes(base.followupAgent?.mode);
  const weeklyFollowups=Boolean(!agent && base.weeklyFollowups===true && base.token && base.followupEmail);
  const dispatch=base.jarvisFollowupSendMode || "confirm";
  const reminder=Boolean(base.jarvisApprovalMonitorEnabled && base.jarvisApprovalRemindersEnabled);
  return {
    numbering:{
      label:text("Автонумерация ECN","ECN numbering"),
      description:text("Только Initial Review без номера. Дата создания, затем порядковый номер.","Initial Review with a blank number only. Uses creation date and daily sequence."),
      options:availableNumbering ? ["disabled","auto"] : disabled,initial:availableNumbering ? "auto" : "disabled",
      locked:!availableNumbering && installed("ECN_AUTO_NUMBER=true + SMARTSHEET_API_TOKEN"),risk:true,
    },
    workflow:{
      label:text("Оркестратор 2.0","Orchestrator 2.0"),
      description:text("Разбор и проверка маршрута Initial Review без отправки. Можно запускать вручную или автоматически.",
        "Analyze and check Initial Review routes without dispatch. Run manually or automatically."),
      options:workflow==="disabled" ? disabled : ["disabled","manual","shadow"],initial:workflow,
      locked:workflow==="disabled" && installed("JARVIS_WORKFLOW_MODE=shadow"),
    },
    workflowAi:{
      label:text("ИИ-проверка маршрута в оркестраторе","Orchestrator AI routing"),
      description:text("Если нет точного правила, отправлять данные заявки и выдержки из процедур модели для подбора и независимой проверки. Расходует общий лимит ИИ.",
        "When no exact rule applies, send ECN details and procedure excerpts to the model for routing and independent review. Uses the shared AI budget."),
      options:workflowAi ? ["disabled","auto"] : disabled,initial:workflowAi && base.jarvisWorkflowAiEnabled ? "auto" : "disabled",
      locked:!workflowAi && (!hasAi ? missingAi : installed(workflow==="disabled" ? "JARVIS_WORKFLOW_MODE=shadow" : "JARVIS_WORKFLOW_AI_ENABLED=true")),
      note:base.jarvisWorkflowFilesEnabled ? text("Включена также передача поддерживаемых обязательных файлов модели.",
        "Required supported files will also be submitted to the model.") :
        text("Автоматическая передача файлов выключена.","Automatic file submission is off."),
      risk:true,
    },
    numberedAnalysis:{
      label:text("ИИ для новых ECN с номером","AI for newly numbered ECNs"),
      description:text("Initial Review после присвоения номера. В OpenAI передаются поля, комментарии, поддерживаемые файлы и опубликованная база знаний. Отправка на согласование требует подтверждения.",
        "Initial Review after numbering. Sends fields, comments, supported attachments and published knowledge to OpenAI. Dispatch requires confirmation."),
      options:base.jarvisNumberedAnalysis ? ["disabled","auto"] : disabled,
      initial:base.jarvisNumberedAnalysis ? "auto" : "disabled",
      locked:!base.jarvisNumberedAnalysis && installed("JARVIS_NUMBERED_ANALYSIS=true"),note:!hasAi && missingAi,risk:true,
    },
    analysis:{
      label:text("Общий разбор всех активных ECN","General analysis of all active ECNs"),
      description:text("Автоматический режим охватывает также накопленную очередь. Для новых ECN с номером есть отдельный режим выше.","Automatic mode includes the existing backlog. Newly numbered ECNs have a separate setting above."),
      options:autoModes,initial:base.jarvisAutoAnalyze ? "auto" : "manual",note:!hasAi && missingAi,
    },
    routing:{
      label:text("Подбор согласующих","Approval routing"),
      description:text("Только по запросу, после автонумерации или для всех Initial Review. Отправка отдельно.","On demand, after automatic numbering or for all Initial Review rows. Dispatch is separate."),
      options:availableNumbering ? ["manual","numbered","auto"] : autoModes,
      initial:base.jarvisAutoApprovals ? "auto" : availableNumbering ? "numbered" : "manual",
    },
    monitoring:{
      label:text("Контроль согласований","Approval monitoring"),
      description:text("Показывать задержки и отказы. Снимок и журнал сроков сохраняются.","Show delays and declines. The snapshot and timing history are retained."),
      options:base.jarvisApprovalMonitorEnabled ? ["disabled","auto"] : disabled,
      initial:base.jarvisApprovalMonitorEnabled ? "auto" : "disabled",
      locked:!base.jarvisApprovalMonitorEnabled && installed("JARVIS_APPROVAL_MONITOR_ENABLED=true"),
    },
    implementationMonitoring:{
      label:text("Контроль исполнения","Implementation Monitor"),
      description:text("Отслеживать сроки и ответственных после согласования. Чек-листы сохраняются. Отправки сообщений нет.",
        "Track due dates and owners after approval. Checklists are retained. No messages are sent."),
      options:implementation ? ["disabled","auto"] : disabled,initial:implementation ? "auto" : "disabled",
      locked:!implementation && installed("JARVIS_IMPLEMENTATION_MONITOR_ENABLED=true"),
    },
    conversationIntelligence:{
      label:text("Разбор диалогов","Conversation Intelligence"),
      description:text("Сопоставлять запросы и ответы в обсуждениях ECN, учитывать результат в сопровождении и напоминаниях.",
        "Match requests and replies in ECN discussions and use the outcome in checklists and follow-ups."),
      options:conversations ? ["disabled","auto"] : disabled,initial:conversations ? "auto" : "disabled",
      locked:!conversations && installed("JARVIS_CONVERSATION_INTELLIGENCE_ENABLED=true"),
    },
    sap:{
      label:text("Планы SAP","SAP plans"),
      description:text("Подготовка инструкций с проверкой источников. Запись в SAP отсутствует.","Prepare instructions with evidence checks. SAP is read-only."),
      options:base.jarvisSapPlanEnabled ? autoModes : disabled,initial:!base.jarvisSapPlanEnabled ? "disabled" : base.jarvisAutoSapPlans ? "auto" : "manual",
      locked:!base.jarvisSapPlanEnabled && installed("JARVIS_SAP_PLAN_ENABLED=true"),note:!hasAi && missingAi,
    },
    communication:{
      label:text("Разбор переписки","Conversation review"),
      description:agent && base.followupAgent.ai ? text("Follow-up Agent сверяет все ветки ECN через OpenAI. Ручной режим останавливает автоматическую сверку и отправку.",
        "Follow-up Agent reviews all ECN discussions using OpenAI. Manual mode pauses AI review and delivery.") :
        text("Проверять, получены ли ответы на просьбы в комментариях.","Check whether requests in comments have received a reply."),
      options:base.followupEmail ? autoModes : disabled,initial:!base.followupEmail ? "disabled" : base.followupAiAuto ? "auto" : "manual",
      locked:!base.followupEmail && installed("ECN_FOLLOWUP_EMAIL"),note:!hasAi && missingAi,
    },
    archive:{
      label:text("Архив ECN","ECN archive"),
      description:text("Ручной разбор архива. Ранее опубликованные источники остаются доступны.","Manual archive review. Previously published sources remain available."),
      options:base.jarvisArchiveEnabled ? ["disabled","manual"] : disabled,initial:base.jarvisArchiveEnabled ? "manual" : "disabled",
      locked:!base.jarvisArchiveEnabled && installed("JARVIS_ARCHIVE_ENABLED=true"),
    },
    proactive:{
      label:text("Проактивный помощник","Proactive Assistant"),
      description:text("Выделять срочные задачи, ответы и задержки. Сообщения можно проверить и отправить отдельно.","Highlight urgent work, replies and delays. Review and send messages separately."),
      options:proactive ? ["disabled","advisory"] : disabled,initial:proactive ? "advisory" : "disabled",
      locked:!proactive && installed("JARVIS_PROACTIVE_ENABLED=true"),
    },
    learning:{
      label:text("Обучение 2.0","Intelligent Learning 2.0"),
      description:text("Сравнивать предложения с подтверждёнными маршрутами, находить похожие изменения и предлагать правила. Публикация требует подтверждения.","Compare recommendations with verified routes, detect similar changes and propose rules for review."),
      options:learning ? ["disabled","advisory"] : disabled,initial:learning ? "advisory" : "disabled",
      locked:!learning && installed("JARVIS_LEARNING_ENABLED=true"),
    },
    chat:{
      label:()=>"JARVIS Chat",
      description:text("Локальный поиск или поиск с обращением к ИИ для сложных вопросов.","Local search or optional AI assistance for complex questions."),
      options:!chat ? disabled : chatAi ? ["disabled","local","ai"] : ["disabled","local"],
      initial:!chat ? "disabled" : chatAi ? "ai" : "local",locked:!chat && installed("JARVIS_CHAT_ENABLED=true"),
      note:!chatAi && installed("JARVIS_CHAT_AI_ENABLED=true + OPENAI_API_KEY"),
    },
    actions:{
      group:"actions",risk:true,label:text("Действия из задач","Task actions"),
      description:text("Комментарии и согласования из Command Center и бота. Прямые действия в листе управляются отдельно.","Comments and approvals from Command Center and the bot. Direct sheet actions are separate."),
      options:base.jarvisActionsEnabled ? permissions : disabled,initial:base.jarvisActionsEnabled ? "confirm" : "disabled",
      locked:!base.jarvisActionsEnabled && installed("JARVIS_ACTIONS_ENABLED=true"),
    },
    reminders:{
      group:"actions",risk:true,label:text("Напоминания согласующим","Approval reminders"),
      description:text("Проверка текста и отдельное подтверждение каждого напоминания. Требуется контроль согласований.","Review and confirm each reminder separately. Requires approval monitoring."),
      options:reminder ? permissions : disabled,initial:reminder ? "confirm" : "disabled",
      locked:!reminder && installed("JARVIS_APPROVAL_MONITOR_ENABLED=true + JARVIS_APPROVAL_REMINDERS_ENABLED=true"),
    },
    followup:{
      group:"actions",risk:true,label:text("Отправка Follow-up","Follow-up delivery"),
      description:agent ? text("Follow-up Agent отправляет сообщения только при разрешении «Авто» и серверном режиме auto. В режиме наблюдения отправок нет.",
        "Follow-up Agent requires Auto permission and auto mode on the server. Shadow mode never sends.") :
        text("Для Communication Agent. Требуются включённые действия из задач. Автоотправка доступна только с локальным разрешением.","Communication Agent requires task actions. Automatic delivery requires local permission."),
      options:!followup || dispatch==="disabled" ? disabled : dispatch==="auto" ? [...permissions,"auto"] : permissions,
      initial:followup ? dispatch : "disabled",
      locked:(!followup || dispatch==="disabled") && installed("JARVIS_COMMUNICATION_ENABLED + JARVIS_ACTIONS_ENABLED + ECN_FOLLOWUP_EMAIL + JARVIS_FOLLOWUP_SEND_MODE"),
    },
    weeklyFollowups:{
      group:"actions",risk:true,label:text("Еженедельные напоминания исполнителям","Weekly follow-ups"),
      description:text("По понедельникам с 09:00 по Нью-Йорку автоматически напоминать об открытых запросах координатора, включая уже существующие. Если с запроса или последнего напоминания прошло минимум 7 дней и в Comment/Updates найдена точная или подтверждённая вручную запись, отправить ответ в обсуждение и добавить дату к записи.",
        "On Mondays from 09:00 New York time, automatically follow up on open coordinator requests, including existing ones. Post a reply and add the date only if at least 7 days have passed since the request or last reminder and the entry in Comment/Updates is an exact or manually confirmed match."),
      options:weeklyFollowups ? ["disabled","auto"] : disabled,initial:weeklyFollowups ? "auto" : "disabled",
      locked:agent ? text("Расписанием управляет Follow-up Agent.","Follow-up Agent owns scheduling.") :
        !weeklyFollowups && installed("ECN_WEEKLY_FOLLOWUPS=true + SMARTSHEET_API_TOKEN + ECN_FOLLOWUP_EMAIL"),
    },
    dailyLimit:{
      group:"limits",label:text("Лимит на день","Daily limit"),description:text("Фоновые запросы JARVIS и разбор из карточки ECN с 00:00 UTC.","JARVIS background requests and ECN card analyses since 00:00 UTC."),
      min:0,max:1000,initial:base.jarvisDailyLimit ?? 5,
    },
    monthlyLimit:{
      group:"limits",label:text("Лимит на месяц","Monthly limit"),description:text("Общий лимит на календарный месяц по UTC.","Shared cap per calendar month in UTC."),
      min:0,max:10000,initial:base.jarvisMonthlyLimit ?? 50,
    },
  };
}

function valid(def,value) {
  return def.options ? def.options.includes(value) : Number.isInteger(value) && value>=def.min && value<=def.max;
}

export function createControl({config,store,monitor,jarvis,learning,telegram,now=Date.now,deviceName=hostname()}) {
  const defs=catalog(config);
  const deviceId=createHash("sha256").update(deviceName).digest("hex").slice(0,16);
  const read=()=>store.shared.get(controlKey) || defaults();
  function value(key,preferences=read().overrides) {
    const def=defs[key], selected=preferences[key];
    if (key==="reminders" && value("monitoring",preferences)==="disabled") return "disabled";
    if (key==="followup" && value("actions",preferences)==="disabled") return "disabled";
    if (selected==null || valid(def,selected)) return selected ?? def.initial;
    // An explicit override from a more capable laptop must never expand local permissions.
    return key==="routing" ? "manual" : key==="followup" && selected==="auto" ? def.initial :
      key==="chat" && def.options.includes("local") ? "local" : "disabled";
  }
  // Services hold the config object. Getters ensure the next authorization
  // reads the current operations projection, including remote updates.
  const bindings={
    jarvisNumberedAnalysis:["numberedAnalysis","auto"],
    jarvisWorkflowMode:["workflow"],
    jarvisWorkflowAiEnabled:["workflowAi","auto"],
    autoNumber:["numbering","auto"],jarvisAutoAnalyze:["analysis","auto"],jarvisAutoApprovals:["routing","auto"],
    jarvisPreparationMode:["routing"],jarvisAutoSapPlans:["sap","auto"],followupAiAuto:["communication","auto"],
    jarvisApprovalMonitorEnabled:["monitoring","auto"],jarvisApprovalRemindersEnabled:["reminders","confirm"],
    jarvisImplementationMonitorEnabled:["implementationMonitoring","auto"],
    jarvisConversationIntelligenceEnabled:["conversationIntelligence","auto"],
    jarvisArchiveEnabled:["archive","manual"],jarvisActionsEnabled:["actions","confirm"],jarvisFollowupSendMode:["followup"],
    weeklyFollowups:["weeklyFollowups","auto"],
    jarvisLearningEnabled:["learning","advisory"],jarvisProactiveEnabled:["proactive","advisory"],jarvisChatAiEnabled:["chat","ai"],
    jarvisDailyLimit:["dailyLimit"],jarvisMonthlyLimit:["monthlyLimit"],
  };
  for (const [field,[key,mode]] of Object.entries(bindings)) {
    Object.defineProperty(config,field,{configurable:true,enumerable:true,get:()=>mode ? value(key)===mode : value(key)});
  }

  function configure(input) {
    if (!isObject(input) || Object.keys(input).length!==3 || !Number.isSafeInteger(input.version) ||
        input.confirmed!==true || !isObject(input.changes) || !Object.keys(input.changes).length) fail(400);
    for (const [key,selected] of Object.entries(input.changes)) {
      if (!has(defs,key)) fail(400);
      if (selected!==null && defs[key].locked) fail(403);
      if (selected!==null && !valid(defs[key],selected)) fail(422);
    }
    store.shared.update(controlKey,previous=>{
      const current=previous || defaults();
      if (input.version!==current.version) fail(409);
      const overrides={...current.overrides},changes=[];
      for (const [key,to] of Object.entries(input.changes)) {
        const from=overrides[key] ?? null;
        if (from===to) continue;
        changes.push({key,from,to});
        if (to===null) delete overrides[key]; else overrides[key]=to;
      }
      if (!changes.length) fail(422);
      const version=current.version+1;
      const entry={at:new Date(now()).toISOString(),device:deviceName,version,changes};
      return {version,overrides,history:[entry,...current.history].slice(0,50)};
    });
  }

  const device=()=>({id:deviceId,name:deviceName,lastSeenAt:new Date(now()).toISOString(),
    monitorState:monitor.status().state,lastSyncAt:store.getMeta("lastSyncAt")});
  let timer,beat,missing=false;
  function pulse() {
    if (beat || !config.operations?.deviceStatus) return beat;
    beat=config.operations.deviceStatus(device()).then(()=>{missing=false;},()=>{missing=true;}).finally(()=>{beat=null;});
    return beat;
  }
  async function overview() {
    let devices=[];
    try { devices=await config.operations?.deviceStatus?.() || []; }
    catch { missing=true; }
    const state=read(),status=jarvis.getStatus(),local=device();
    const errors=store.recentErrors?.() || [];
    for (const message of [monitor.status().error,status.lastError,telegram?.status?.().error,
      missing && t("Не удалось проверить активность устройств.","Could not check device activity.")]) {
      if (message && !errors.some(e=>e.message===message)) errors.unshift({at:null,message});
    }
    const settings=Object.entries(defs).map(([key,def])=>{
      const override=state.overrides[key] ?? null;
      const v=value(key,state.overrides);
      const restricted=(override ?? def.initial)!==v;
      return {key,group:def.group || "agents",label:def.label(),description:def.description(),options:def.options,min:def.min,max:def.max,
        value:v,defaultValue:def.initial,override,risk:Boolean(def.risk),locked:def.locked ? def.locked() : "",
        note:restricted ? t("Действует ограничение этого устройства или связанного режима.","A device permission or dependent mode limits this setting.") :
          def.note ? def.note() : ""};
    });
    return {
      version:state.version,storage:config.operations ? "mongo" : "local",monitorState:local.monitorState,
      paused:store.getMeta("paused")===true,lastSyncAt:local.lastSyncAt,manualOnly:Boolean(monitor.status().manualOnly),
      aiConfigured:Boolean(config.openaiKey),model:config.openaiModel,usage:status.usage || {daily:0,monthly:0},settings,
      sessionTokens:sessionTokenUsage(),
      devices:[local,...devices.filter(d=>d.id!==deviceId)].map(d=>({...d,current:d.id===deviceId,
        online:d.id===deviceId || (now()-Date.parse(d.lastSeenAt)<180000 && d.monitorState!=="stopped")})),
      errors,history:state.history.map(entry=>({...entry,changes:entry.changes.map(c=>({...c,label:defs[c.key]?.label() || c.key}))})),
      learning:config.jarvisLearningEnabled ? learning?.summary() : null,
      learningEnabled:config.jarvisLearningEnabled,proactiveEnabled:config.jarvisProactiveEnabled,chatEnabled:value("chat")!=="disabled",
    };
  }
  return {
    value,overview,configure,
    start() {
      if (!config.operations?.deviceStatus || timer) return;
      void pulse();
      timer=setInterval(pulse,60000);
      timer.unref();
    },
    async close() {
      if (!timer) return;
      clearInterval(timer);
      timer=null;
      await beat;
      await config.operations.deviceStatus({...device(),monitorState:"stopped"}).catch(()=>{});
    },
  };
}
