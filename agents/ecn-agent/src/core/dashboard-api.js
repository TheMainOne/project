import { AiError } from "../ai/attachments.js";
import { SmartsheetError } from "../smartsheet.js";
import { CommentRequestError } from "../comment-service.js";
import { t } from "../i18n.js";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const maxBody = 65536;
const messages = {
  400: "Некорректные параметры запроса.",
  403: "Операция запрещена. Проверь настройки JARVIS.",
  404: "Задача или действие больше не доступны.",
  409: "Состояние изменилось или операция сейчас недоступна. Обнови задачу и проверь историю.",
  410: "Срок подтверждения истёк. Обнови задачу.",
  413: "Запрос превышает допустимый размер.",
  415: "Требуется тело запроса в формате JSON.",
  422: "Проверь данные предложения.",
  429: "Достигнут лимит запросов.",
  503: "Сервис временно недоступен.",
};

function fail(status) { throw Object.assign(new Error(), { status }); }
function fields(obj, required, optional = []) {
  return obj && typeof obj === "object" && !Array.isArray(obj) &&
    required.every(key => Object.hasOwn(obj, key)) &&
    Object.keys(obj).every(key => required.includes(key) || optional.includes(key));
}
const validId = value => typeof value === "string" && uuid.test(value);

async function readInput(req, origin) {
  if (req.headers.origin !== origin || req.headers["x-ecn-ui"] !== "1") fail(403);
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) fail(415);
  if (Number(req.headers["content-length"]) > maxBody) fail(413);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBody) fail(413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { fail(400); }
}

function validateProposal(input) {
  if (!fields(input, ["sourceVersion", "type", "payload"],["replaces"]) || !validId(input.sourceVersion)) fail(400);
  if (Object.hasOwn(input,"replaces") && (!fields(input.replaces,["id","version"]) ||
      !validId(input.replaces.id) || !validId(input.replaces.version))) fail(400);
  const p = input.payload;
  if (input.type === "comment.send" && fields(p, ["text"], ["discussionId"]) &&
      typeof p.text === "string" && p.text.trim() && p.text.length <= 10000 &&
      (p.discussionId === undefined || (typeof p.discussionId === "string" && /^[1-9]\d{0,18}$/.test(p.discussionId)))) return;
  if (input.type === "approval.dispatch" && fields(p, ["basis", "contacts"]) &&
      typeof p.basis === "string" && /^[a-f0-9]{64}$/.test(p.basis) && Array.isArray(p.contacts) &&
      p.contacts.length && p.contacts.length <= 100 &&
      p.contacts.every(c => fields(c, ["department", "email"]) && typeof c.department === "string" &&
        c.department.trim() && c.department.length <= 200 && typeof c.email === "string" && c.email.length <= 254)) return;
  fail(400);
}

export async function serveJarvisApi({ req, res, url, origin, sendJson, jarvis, actionsEnabled, telegram, archive, approvalMonitor, chat, control, learning, learningEnabled, withGuidance, proactive, proactiveEnabled, preview, rules, shadow, implementation, checklists, implementationMonitor, conversations, readGuide=fresh=>implementation?.checklistRules(fresh) }) {
  const [, , , area, id, command, ...extra] = url.pathname.split("/");
  const canPropose = Boolean(actionsEnabled && jarvis.actions);
  try {
    if (area==="intake") {
      if (req.method!=="POST" || !jarvis.requestIntake || command!==undefined || !/^[1-9]\d{0,15}$/.test(id)) fail(404);
      const input=await readInput(req,origin);
      if (!fields(input,["version","confirmed"]) || !validId(input.version) || input.confirmed!==true) fail(400);
      return sendJson(res,202,await jarvis.requestIntake(id,input.version));
    }
    if (area==="orchestrator") {
      if (!jarvis.workflow || command!==undefined) fail(404);
      if (req.method==="GET" && id===undefined) return sendJson(res,200,jarvis.workflow.overview());
      if (req.method!=="POST" || id!=="run") fail(404);
      const input=await readInput(req,origin);
      if (!fields(input,["rowId","version"]) || typeof input.rowId!=="string" ||
          !/^[1-9]\d{0,18}$/.test(input.rowId) || typeof input.version!=="string" ||
          (!validId(input.version) && !/^[a-f0-9]{64}$/.test(input.version))) fail(400);
      return sendJson(res,200,jarvis.workflow.run(input));
    }
    if (area==="conversations") {
      if (!conversations || req.method!=="GET" || id!==undefined) fail(404);
      return sendJson(res,200,await conversations.overview());
    }
    if (area==="implementation-monitor") {
      if (!implementationMonitor || command!==undefined) fail(404);
      if (req.method==="GET" && id===undefined) return sendJson(res,200,await implementationMonitor.overview());
      if (req.method!=="POST" || id!=="assign") fail(404);
      const input=await readInput(req,origin);
      if (!fields(input,["id","version","action","owner","dueDate"]) || !validId(input.id) ||
          typeof input.version!=="string" || !/^[a-f0-9]{64}$/.test(input.version) ||
          typeof input.action!=="string" || !/^[a-zA-Z]{1,40}$/.test(input.action)) fail(400);
      return sendJson(res,200,await implementationMonitor.assign(input));
    }
    if (area==="implementation") {
      if (!implementation) fail(403);
      if (command!==undefined) fail(404);
      if (req.method==="GET" && id==="progress") return sendJson(res,200,implementation.progress());
      if (req.method==="GET" && id===undefined)
        return sendJson(res,200,await implementation.overview(url.searchParams.get("rowId")));
      if (req.method!=="POST" || !["inspect","scan","decide"].includes(id)) fail(404);
      return sendJson(res,200,await implementation[id](await readInput(req,origin)));
    }
    if (area==="shadow") {
      if (!shadow || req.method!=="GET" || id!==undefined) fail(404);
      return sendJson(res,200,shadow());
    }
    if (area==="rules") {
      if (!rules) fail(403);
      if (command!==undefined) fail(404);
      if (req.method==="GET" && id===undefined) return sendJson(res,200,await rules.list());
      if (req.method!=="POST" || !["inspect","simulate","scan","decide"].includes(id)) fail(404);
      return sendJson(res,200,await rules[id](await readInput(req,origin)));
    }
    if (area==="proactive") {
      if (!proactive || id!==undefined || !["GET","POST"].includes(req.method)) fail(404);
      if (!proactiveEnabled) fail(403);
      const input=req.method==="POST" ? await readInput(req,origin) : null;
      const steps=(await implementationMonitor?.overview())?.items;
      if (req.method==="POST") return sendJson(res,200,await proactive.act(input,steps));
      return sendJson(res,200,proactive.overview(steps));
    }
    if (area==="control") {
      if (!control || id!==undefined || !["GET","POST"].includes(req.method)) fail(404);
      if (req.method==="POST") control.configure(await readInput(req,origin));
      return sendJson(res,200,await control.overview());
    }
    if (area==="learning") {
      if (!learning || command!==undefined) fail(404);
      if (!learningEnabled) fail(403);
      if (req.method==="GET" && id===undefined) return sendJson(res,200,learning.overview(url.searchParams.get("rowId")));
      if (req.method!=="POST" || !["correct","withdraw","publish","reject","revoke"].includes(id)) fail(404);
      return sendJson(res,200,await learning[id](await readInput(req,origin)));
    }
    if (area === "chat") {
      if (!chat || extra.length || (id !== undefined && !validId(id))) fail(404);
      const validRow = value => typeof value === "string" && /^[1-9]\d{0,18}$/.test(value);
      if (req.method === "GET" && !id) {
        const rowId = url.searchParams.get("rowId");
        if (rowId !== null && !validRow(rowId)) fail(400);
        return sendJson(res,200,chat.overview(rowId));
      }
      if (req.method === "GET" && !command) {
        const thread = chat.get(id);
        if (!thread) fail(404);
        return sendJson(res,200,thread);
      }
      if (req.method !== "POST") fail(404);
      const input = await readInput(req,origin);
      if (id && command === "delete") {
        if (!fields(input,["previousRequestId"]) || !validId(input.previousRequestId)) fail(400);
        chat.remove(id,input.previousRequestId);
        return sendJson(res,200,{ok:true});
      }
      if (id) fail(404);
      if (!fields(input,["threadId","requestId","previousRequestId","question"],["rowId","useAi"]) ||
          !validId(input.threadId) || !validId(input.requestId) ||
          (input.previousRequestId !== null && !validId(input.previousRequestId)) ||
          (input.rowId !== undefined && (!validRow(input.rowId) || input.previousRequestId !== null)) ||
          (input.useAi !== undefined && typeof input.useAi !== "boolean") ||
          typeof input.question !== "string" || !input.question.trim() || input.question.length > 2000) fail(400);
      return sendJson(res,200,await chat.ask(input));
    }
    if (area === "approval-monitor") {
      if (!approvalMonitor || command!==undefined || extra.length) fail(404);
      if (req.method==="GET" && !id) return sendJson(res,200,await approvalMonitor.overview());
      if (req.method!=="POST" || !["confirm","verify"].includes(id)) fail(404);
      const input=await readInput(req,origin);
      const keys=id==="confirm" ? ["rowId","department","basis","text"] : ["rowId","department","operationId"];
      let verifyAttachments=false;
      if (id==="confirm" && input && typeof input==="object" && Object.hasOwn(input,"proactiveId")) {
        if (!fields(input,[...keys,"proactiveId","proactiveBasis"])) fail(400);
        if (!proactiveEnabled) fail(403);
        const item=proactive.overview().items.find(i=>i.id===input.proactiveId && i.basis===input.proactiveBasis);
        if (!item || item.state!=="active" || item.blocked || !item.draft || item.rowId!==input.rowId ||
            item.department!==input.department || item.reminderBasis!==input.basis) fail(409);
        verifyAttachments=item.verifyAttachments===true;
        delete input.proactiveId;
        delete input.proactiveBasis;
      }
      if (!fields(input,keys) || !keys.every(k=>typeof input[k]==="string" && input[k].trim()) ||
          !/^[1-9]\d{0,18}$/.test(input.rowId) || input.department.length>200 ||
          (id==="verify" ? !validId(input.operationId) : (!/^[a-f0-9]{64}$/.test(input.basis) || input.text.length>10000))) fail(400);
      return sendJson(res,200,await approvalMonitor[id](input,{verifyAttachments}));
    }
    if (area === "archive") {
      if (!archive || command !== undefined || extra.length) fail(404);
      if (req.method === "GET" && !id) return sendJson(res,200,await archive.list(url.searchParams));
      if (req.method === "GET" && /^[1-9]\d{0,15}$/.test(id)) return sendJson(res,200,await archive.detail(id));
      if (req.method !== "POST" || !["analyze","publish","edit","reject","revoke","restore"].includes(id)) fail(404);
      const input = await readInput(req,origin);
      if (id === "analyze") return sendJson(res,200,await archive.scan(input));
      if (id === "publish" && fields(input,["items"])) return sendJson(res,200,await archive.publish(input));
      const keys = id === "edit" ? ["id","revision","statement","referenceId"] : ["id","revision"];
      if (!fields(input,keys)) fail(400);
      return sendJson(res,200,await archive.decide(id,input));
    }
    if (extra.length || (id !== undefined && !validId(id))) fail(404);
    if (req.method === "GET") {
      if (area === "status" && !id) {
        const execution=await implementationMonitor?.overview();
        return sendJson(res, 200, { ...await jarvis.getStatus(), actionsEnabled:canPropose,
          ...(jarvis.workflow ? {workflowAvailable:true} : {}),
          ...(proactive ? {proactive:await preview(execution)} : {}),
          ...(execution ? {implementationMonitorEnabled:true,implementationSummary:execution.summary} : {}),
          ...(conversations ? {conversationIntelligenceEnabled:true} : {}),
          ...(rules ? {rulesEnabled:true} : {}),
          ...(implementation ? {implementationEnabled:true} : {}),
          ...(shadow ? {shadowEnabled:true} : {}),
          ...(control ? {controlEnabled:true,learningEnabled,learningStamp:learningEnabled ? learning.stamp() : null} : {}),
          ...(chat ? {chatEnabled:true} : {}),
          ...(approvalMonitor ? {approvalMonitorEnabled:true,approvalSummary:approvalMonitor.summary()} : {}),
          ...(telegram ? {telegram:telegram.status()} : {}) });
      }
      if (area === "tasks" && !id) {
        const tasks=await jarvis.listTasks();
        const follow=checklists?.any() ? checklists.list(await readGuide()) : [];
        return sendJson(res,200,[...tasks,...follow]);
      }
      if (area === "tasks" && id && (!command || command === "actions")) {
        if (checklists?.has(id)) return sendJson(res,200,command ? [] :
          checklists.get(id,await readGuide()));
        const task = await jarvis.getTask(id);
        if (!task) fail(404);
        if (command) return sendJson(res,200,await jarvis.actions?.list(id) || []);
        return sendJson(res,200,learningEnabled && task.status!=="STALE" ? withGuidance(task.rowId,task) : task);
      }
    }
    if (req.method !== "POST" || !id) fail(404);
    const input = await readInput(req, origin);
    if (area==="tasks" && command==="checklist") {
      if (!checklists?.has(id)) fail(404);
      if (!fields(input,["version","action","decision"]) || typeof input.version!=="string" ||
          !/^[a-f0-9]{64}$/.test(input.version) || typeof input.action!=="string" || typeof input.decision!=="string") fail(400);
      return sendJson(res,200,checklists.act(id,input,await readGuide(true)));
    }
    if (area==="tasks" && checklists?.has(id)) fail(409);
    if (area === "tasks" && command === "actions") {
      if (!canPropose) fail(403);
      validateProposal(input);
      return sendJson(res, 200, await jarvis.actions.propose({ taskId: id, ...input }));
    }
    if (area === "tasks" && command === "deadline") {
      if (!fields(input, ["version","previousDueDate","dueDate"]) || !validId(input.version) ||
          ![input.previousDueDate,input.dueDate].every(d=>d===null || (typeof d==="string" && /^\d{4}-\d{2}-\d{2}$/.test(d)))) fail(400);
      return sendJson(res,200,await jarvis.setDeadline(id,input));
    }
    if (!fields(input, ["version"]) || !validId(input.version)) fail(400);
    if (area === "tasks" && command === "retry") return sendJson(res, 200, await jarvis.retry(id, input.version));
    if (area === "actions" && ["confirm", "verify", "reject"].includes(command)) {
      if (!jarvis.actions || (command === "confirm" && !canPropose)) fail(403);
      return sendJson(res, 200, await jarvis.actions[command](id, { version: input.version }));
    }
    fail(404);
  } catch (error) {
    if (area==="intake" && error instanceof AiError) return sendJson(res,error.status,{error:error.message});
    if (area==="rules" && error.code==="RULES") return sendJson(res,error.status,{error:error.message});
    if (area==="proactive" && error.code==="PROACTIVE") return sendJson(res,error.status,{error:error.message});
    if (area==="learning" && error.code==="LEARNING") return sendJson(res,error.status,{error:error.message});
    if (area==="control" && error.status===409) return sendJson(res,409,{error:t(
      "Настройки изменились на другом устройстве. Обнови панель и проверь значения.",
      "Settings changed on another device. Refresh the panel and review the values.")});
    if (area==="chat") {
      if (error.status===409) return sendJson(res,409,{error:t("Диалог изменился. Открой его заново перед отправкой.","This conversation changed. Reopen it before sending.")});
      if (error.code==="CHAT_FULL") return sendJson(res,429,{error:t("В истории нет места. Удали старый диалог.","Chat history is full. Delete an older conversation.")});
      if (error.status===404) return sendJson(res,404,{error:t("Диалог или строка ECN недоступны.","Conversation or ECN row unavailable.")});
    }
    if (area==="approval-monitor" && error instanceof CommentRequestError)
      return sendJson(res,error.status,{error:error.message});
    if (["archive","rules","implementation"].includes(area) && (error instanceof AiError || error instanceof SmartsheetError))
      return sendJson(res,error instanceof AiError ? error.status : 502,{error:error.message});
    const status = Number.isInteger(error?.status) && Object.hasOwn(messages, error.status) ? error.status : 500;
    return sendJson(res, status, { error: messages[status] || "Внутренняя ошибка Command Center." });
  }
}
