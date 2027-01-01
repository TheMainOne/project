import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SmartsheetError } from "./smartsheet.js";
import { CommentRequestError, OPERATION_ID } from "./comment-service.js";
import { createReviewRequests } from "./review-request.js";
import { reviewDirectory } from "./review-contacts.js";
import { CHECKLIST_PREFIX } from "./implementation/checklist.js";
import { MAX_ATTACHMENT_BYTES } from "./smartsheet-write.js";

import { AiError } from "./ai/reviews.js";
import { OperationalError } from "./operations/model.js";
import { serveJarvisApi } from "./core/dashboard-api.js";
import { createChat } from "./chat/service.js";
import { createRuleCenter } from "./rules/service.js";
import { createImplementationService } from "./implementation/service.js";
import { createImplementationMonitor } from "./implementation/monitor.js";
import { createConversationIntelligence } from "./communication/intelligence.js";
import { policyMode } from "./core/policy-engine.js";
import { language, withLanguage, t } from "./i18n.js";
import { guidanceFor } from "./guidance/service.js";
import { createGuidanceQueue } from "./guidance/queue.js";
import { compatibleStudy } from "./guidance/study.js";
import { guidanceReport, reportCss } from "./guidance/report.js";
import { actionMatrixReport, actionMatrixCss } from "./guidance/action-report.js";
import { qualityReport, qualityCss } from "./guidance/quality-report.js";
import { localizePage, localizeResponse } from "./locales/presentation.js";

function smartsheetErrorStatus(error) {
  return ["http_401", "http_403", "http_404", "http_429"].includes(error.code) ? Number(error.code.slice(5)) : 502;
}

export function createPanelServer({ config, store, monitor, reader, comments, reviews, sap, followups, approvals, jarvis, telegram, archive, approvalMonitor, control, learning, proactive, followupAgent }) {
  const chat = jarvis && store?.chat && config.jarvisChatEnabled !== false
    ? createChat({config,store,monitor,jarvis,approvalMonitor,approvals,followups,sap,archive,learning}) : null;
  const chatAvailable=()=>chat && control?.value("chat")!=="disabled";
  const learningAvailable=()=>learning && config.jarvisLearningEnabled!==false;
  const guidanceQueue=config.jarvisEnabled && store?.readRows && store?.row
    ? createGuidanceQueue({config,store,followupIds:comments?.followupIds}) : null;
  const rules=jarvis && learning && config.knowledgeSource?.ruleSnapshot ? createRuleCenter({config,store}) : null;
  const implementation=jarvis && learning && config.knowledgeSource?.implementationSnapshot
    ? createImplementationService({config,store,followupIds:comments?.followupIds}) : null;
  const implementationAvailable=()=>implementation && learningAvailable() && config.jarvisArchiveEnabled;
  const conversationEnabled=()=>policyMode("conversation.analyze",config)==="AUTO";
  const readGuide=async fresh=>{
    const guide=implementationAvailable() ? await implementation.checklistRules(fresh) : undefined;
    return conversationEnabled() ? {...guide,conversationEnabled:true,ownEmail:config.followupEmail,followupIds:comments?.followupIds} : guide;
  };
  const conversations=jarvis && store?.checklists ? createConversationIntelligence({config,store,monitor,readGuide}) : null;
  const implementationMonitor=jarvis && store?.checklists ? createImplementationMonitor({config,store,monitor,readGuide}) : null;
  const activeMonitor=()=>policyMode("implementation.monitor",config)==="AUTO" ? implementationMonitor : null;
  const requests=config.jarvisEnabled && config.token && comments?.get && reader?.readActionContext
    ? createReviewRequests({config,store,comments,reader,monitor,async getContext(rowId,action,live) {
      const source=config.knowledgeSource;
      await source?.refresh?.();
      const guide=await guidanceFor(rowId,{config,store,approvals,followupIds:comments.followupIds});
      const row=store.row(rowId);
      if (!row || !guide) return null;
      const study=guide.report && source?.cachedGuidanceStudy?.();
      const record=store.getMeta(CHECKLIST_PREFIX+rowId);
      const owner=record?.number===row.ecnNumber ? record.assignments?.[action]?.owner : "";
      const contacts=reviewDirectory({row,action,owner,rows:store.readRows(),
        columns:live?.columns ?? store.getMeta("sheet")?.columns,
        cases:study && compatibleStudy(study,config,source.official().version) ? study.cases : []});
      return {row,plan:guide.executionPlan,...contacts};
    }}) : null;
  const proactiveAvailable=()=>proactive && config.jarvisProactiveEnabled!==false;
  let cachedPreview;
  async function preview(execution) {
    if (!proactiveAvailable()) return null;
    // Dashboard polling should not rescan every discussion on every request.
    // Detailed reviews and actions always inspect the current snapshot.
    try {
      execution ??= await activeMonitor()?.overview();
      const key=JSON.stringify([language(),store.getMeta("lastSyncAt"),store.getMeta("paused"),monitor.status().state,
        store.shared.revision("jarvisProactive/v1"),config.jarvisApprovalMonitorEnabled,config.jarvisApprovalRemindersEnabled]);
      if (!cachedPreview || cachedPreview.key!==key || cachedPreview.execution!==execution || Date.now()>=cachedPreview.expires) {
        cachedPreview={key,execution,expires:Date.now()+15000,data:proactive.preview(execution?.items)};
      }
      return cachedPreview.data;
    } catch {return {unavailable:true};}
  }
  function withGuidance(id,data) {
    if (!data || !learningAvailable()) return data;
    const row=store.row(id);
    return row?.ecnNumber ? {...data,learningGuide:learning.guidance(row)} : data;
  }
  const files = new Map([
    ["/i18n.js", ["i18n.js", "text/javascript; charset=utf-8"]],
    ["/learning-links.js", ["learning-links.js", "text/javascript; charset=utf-8"]],
    ["/attention.js", ["attention.js", "text/javascript; charset=utf-8"]],
    ["/attention.css", ["attention.css", "text/css; charset=utf-8"]],
    ["/i18n.css", ["i18n.css", "text/css; charset=utf-8"]],
    ["/", ["work.html", "text/html; charset=utf-8"]],
    ["/sheet", ["index.html", "text/html; charset=utf-8"]],
    ...["work","work-icons","work-feed","work-card","work-layout","work-approvals","work-discussion","work-chat","work-review","work-notifications"].map(name=>
      ["/"+name+".js",[name+".js","text/javascript; charset=utf-8"]]),
    ...["work","work-approvals","work-discussion","work-chat","work-notifications"].map(name=>["/"+name+".css",[name+".css","text/css; charset=utf-8"]]),
    ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
    ["/guidance.js", ["guidance.js", "text/javascript; charset=utf-8"]],
    ["/guidance.css", ["guidance.css", "text/css; charset=utf-8"]],
    ["/followups", ["followups.html", "text/html; charset=utf-8"]],
    ["/followups.js", ["followups.js", "text/javascript; charset=utf-8"]],
    ["/communication.js", ["communication.js", "text/javascript; charset=utf-8"]],
    ["/review.js", ["review.js", "text/javascript; charset=utf-8"]],
    ["/sap-plan.js", ["sap-plan.js", "text/javascript; charset=utf-8"]],
    ["/approvals", ["approvals.html", "text/html; charset=utf-8"]],
    ["/approvals.js", ["approvals.js", "text/javascript; charset=utf-8"]],
    ["/approval-form.js", ["approval-form.js", "text/javascript; charset=utf-8"]],
    ["/approval-memory.js", ["approval-memory.js", "text/javascript; charset=utf-8"]],
    ["/approval-routing.js", ["approval-routing.js", "text/javascript; charset=utf-8"]],
    ["/approval-routing.css", ["approval-routing.css", "text/css; charset=utf-8"]],
    ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
    ["/sheet-icon.svg", ["sheet-icon.svg", "image/svg+xml"]],
    ["/sheet-shell.css", ["sheet-shell.css", "text/css; charset=utf-8"]],
    ["/grid.css", ["grid.css", "text/css; charset=utf-8"]],
    ["/row-dialog.css", ["row-dialog.css", "text/css; charset=utf-8"]],
  ]);
  if (jarvis) {
    if (jarvis.workflow) {
      files.set("/jarvis/orchestrator",["orchestrator.html","text/html; charset=utf-8"]);
      files.set("/orchestrator.js",["orchestrator.js","text/javascript; charset=utf-8"]);
      files.set("/orchestrator.css",["orchestrator.css","text/css; charset=utf-8"]);
    }
    for (const [name,service] of [["control",control],["learning",learning],["rules",rules],["shadow",approvals?.shadow],["proactive",proactive],["implementation",implementation],["implementation-monitor",implementationMonitor],["conversations",conversations],["followup-agent",followupAgent]]) {
      if (!service) continue;
      files.set("/jarvis/"+name,[name+".html","text/html; charset=utf-8"]);
      files.set("/"+name+".js",[name+".js","text/javascript; charset=utf-8"]);
      files.set("/"+name+".css",[name+".css","text/css; charset=utf-8"]);
    }
    if (chat) {
      files.set("/jarvis/chat", ["chat.html", "text/html; charset=utf-8"]);
      files.set("/chat.js", ["chat.js", "text/javascript; charset=utf-8"]);
      files.set("/chat.css", ["chat.css", "text/css; charset=utf-8"]);
    }
    files.set("/jarvis", ["jarvis.html", "text/html; charset=utf-8"]);
    files.set("/jarvis.js", ["jarvis.js", "text/javascript; charset=utf-8"]);
    files.set("/checklist.js", ["checklist.js", "text/javascript; charset=utf-8"]);
    files.set("/jarvis.css", ["jarvis.css", "text/css; charset=utf-8"]);
    if (approvalMonitor) {
      files.set("/jarvis/approval-monitor", ["approval-monitor.html", "text/html; charset=utf-8"]);
      files.set("/approval-monitor.js", ["approval-monitor.js", "text/javascript; charset=utf-8"]);
      files.set("/approval-monitor.css", ["approval-monitor.css", "text/css; charset=utf-8"]);
    }
    if (archive) {
      files.set("/jarvis/archive", ["archive.html", "text/html; charset=utf-8"]);
      files.set("/archive.js", ["archive.js", "text/javascript; charset=utf-8"]);
      files.set("/archive.css", ["archive.css", "text/css; charset=utf-8"]);
    }
  }
  const assets = new Map([...files].map(([url, [file, type]]) => [
    url, { type, body: readFileSync(join(config.publicDirectory, file)) },
  ]));

  const selectedLanguage=()=>(store?.getMeta?.("language") || config.language)==="en" ? "en" : "ru";
  function sendJson(res, status, body) {
    const lang=res.getHeader("Content-Language") || selectedLanguage();
    const data=JSON.stringify(localizeResponse(body,lang));
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Language":lang });
    res.end(data);
  }

  function attachmentError(res, status, message) {
    const escaped = localizeResponse({error:message},language()).error.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
    const page='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Вложение ECN</title><h1>Не удалось открыть вложение</h1><p>{error}</p><p><a href="/">Вернуться к панели ECN</a></p></html>';
    res.end(localizePage(page,language()).replace("{error}",()=>escaped));
  }

  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      const port = req.socket.localPort;
      const allowedHosts = new Set(["127.0.0.1:" + port, "localhost:" + port]);
      if (!allowedHosts.has(req.headers.host)) {
        return sendJson(res, 403, { error: "Открой панель по локальному адресу." });
      }
      const origin = "http://" + req.headers.host;
      if (
        (req.headers.origin && req.headers.origin !== origin) ||
        req.headers["sec-fetch-site"] === "cross-site"
      ) {
        return sendJson(res, 403, { error: "Запрос разрешён только из локальной панели." });
      }
      const url = new URL(req.url, origin);
      if (config.operations && url.pathname.startsWith("/api/")) await config.operations.refresh();
      else if (config.operations && assets.get(url.pathname)?.type.startsWith("text/html")) {
        // The dashboard must still open to report an outage. Use the local
        // projection for its language until the next successful API refresh.
        try { await config.operations.refresh(); } catch (error) { if (!(error instanceof OperationalError)) throw error; }
      }
      return await withLanguage(selectedLanguage(),()=>serve(req,res,url,origin));
    } catch (error) {
      if (error instanceof CommentRequestError || error instanceof AiError || error instanceof OperationalError) return sendJson(res, error.status, { error: error.message });
      if (error instanceof SmartsheetError) return sendJson(res, smartsheetErrorStatus(error), { error: error.message });
      return sendJson(res, 500, { error: "Не удалось выполнить операцию в локальной панели." });
    }
  });

  async function serve(req,res,url,origin) {
      res.setHeader("Content-Language",language());
      if (followupAgent && url.pathname==="/api/followup-agent") {
        if (req.method==="GET") return sendJson(res,200,followupAgent.overview(url.searchParams.get("summary")==="1"));
        if (req.method!=="POST") return sendJson(res,405,{error:"Method not allowed"});
        if (req.headers.origin!==origin || req.headers["x-ecn-ui"]!=="1") return sendJson(res,403,{error:"Используй локальную панель."});
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return sendJson(res,415,{error:"Ожидается JSON."});
        const chunks=[];
        let size=0;
        for await (const chunk of req) {
          size+=chunk.length;
          if (size>4096) return sendJson(res,413,{error:"Слишком большой запрос."});
          chunks.push(chunk);
        }
        let input;
        try { input=JSON.parse(Buffer.concat(chunks).toString()); }
        catch { return sendJson(res,400,{error:"Некорректный JSON."}); }
        return sendJson(res,200,await followupAgent.act(input));
      }
      if (proactive && req.method==="POST" && url.pathname.startsWith("/api/"))
        res.once("finish",()=>{cachedPreview=undefined;});
      if (url.pathname==="/api/language" && req.method==="POST") {
        if (req.headers.origin!==origin || req.headers["x-ecn-ui"]!=="1") return sendJson(res,403,{error:"Используй локальную панель."});
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return sendJson(res,415,{error:"Ожидается JSON."});
        let value="";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          value+=chunk;
          if (value.length>128) return sendJson(res,413,{error:"Слишком большой запрос."});
        }
        let input;
        try {input=JSON.parse(value);} catch {return sendJson(res,400,{error:"Некорректный JSON."});}
        if (!input || !["en","ru"].includes(input.language) || Object.keys(input).length!==1)
          return sendJson(res,400,{error:"Укажи язык en или ru."});
        store.setLanguage(input.language);
        res.setHeader("Content-Language",input.language);
        return sendJson(res,200,{language:input.language});
      }
      if (jarvis && url.pathname.startsWith("/api/jarvis/")) {
        if (learningAvailable() && url.pathname.startsWith("/api/jarvis/learning")) await config.knowledgeSource?.refresh();
        return await serveJarvisApi({req,res,url,origin,sendJson,jarvis,telegram,control,learning,withGuidance,
          rules:learningAvailable() && config.jarvisArchiveEnabled ? rules : null,
          implementation:implementationAvailable() ? implementation : null,
          checklists:store?.checklists,implementationMonitor:activeMonitor(),readGuide,
          conversations:conversationEnabled() ? conversations : null,
          shadow:approvals?.shadow,
          proactive,proactiveEnabled:Boolean(proactiveAvailable()),preview,
          learningEnabled:Boolean(learningAvailable()),
          archive:config.jarvisArchiveEnabled===false ? null : archive,
          approvalMonitor:config.jarvisApprovalMonitorEnabled===false ? null : approvalMonitor,
          chat:chatAvailable() ? chat : null,actionsEnabled:config.jarvisActionsEnabled});
      }
      if (req.method === "GET" && assets.has(url.pathname)) {
        // Keep the full grid, AI and SAP editors and existing deep links available.
        const tools=url.pathname==="/" && ["ai","sap"].includes(url.searchParams.get("tab"));
        const modern=(url.pathname==="/approvals" && !url.searchParams.has("classic")) ||
          (url.pathname==="/jarvis" && !url.search);
        const asset = assets.get(tools ? "/sheet" : modern ? "/" : url.pathname);
        res.writeHead(200, { "Content-Type": asset.type });
        if (!asset.type.startsWith("text/html")) return res.end(asset.body);
        const html = localizePage(asset.body.toString("utf8"),language());
        return res.end(config.automationAllowed?.() === false ? html.replace("<html ", "<html data-ecn-manual ") : html);
      }
      if (req.method==="GET" && url.pathname==="/api/guidance-queue" && guidanceQueue) {
        return sendJson(res,200,await guidanceQueue.overview());
      }
      if (req.method === "GET" && url.pathname === "/api/state") {
        const status = monitor.status();
        return sendJson(res, 200, {
          sheetId: config.sheetId,
          operationsStorage: config.operations ? "mongo" : "local",
          tokenConfigured: Boolean(config.token),
          pollSeconds: config.pollSeconds,
          mode: status.numbering?.enabled ? "auto_number" : "observe",
          numbering: status.numbering || { enabled: false },
          commentsWritable: Boolean(config.token && comments),
          reviewRequestsEnabled: Boolean(requests),
          guidanceQueueEnabled: Boolean(guidanceQueue),
          guidanceQueueStamp: guidanceQueue?.stamp(),
          displayName: config.displayName || "",
          approvalMonitorEnabled: Boolean(approvalMonitor && config.jarvisApprovalMonitorEnabled!==false),
          implementationMonitorEnabled: Boolean(activeMonitor()),
          archiveEnabled: Boolean(archive && config.jarvisArchiveEnabled!==false),
          rulesEnabled: Boolean(rules && learningAvailable() && config.jarvisArchiveEnabled),
          shadowEnabled: Boolean(approvals?.shadow),
          approvalsEnabled: Boolean(approvals),
          followupsEnabled: Boolean(followups),
          followupAgentMode:followupAgent ? config.followupAgent.mode : "disabled",
          jarvisEnabled: Boolean(jarvis),
          workflowEnabled: Boolean(jarvis?.workflow && policyMode("workflow.preview",config)!=="DISABLED"),
          chatEnabled: Boolean(chatAvailable()),
          ...(implementationAvailable() ? {implementationEnabled:true} : {}),
          ...(conversations && conversationEnabled() ? {conversationIntelligenceEnabled:true} : {}),
          controlEnabled: Boolean(control),
          ...(proactive ? {proactive:await preview()} : {}),
          learningEnabled: Boolean(learningAvailable()),
          learningStamp: learningAvailable() ? learning.stamp() : null,
          sapPlanEnabled: Boolean(sap),
          ...store.state(followups),
          monitor: status,
        });
      }
      if (req.method==="GET" && ["/guidance-report.css","/action-matrix.css","/quality.css"].includes(url.pathname)) {
        res.writeHead(200,{"Content-Type":"text/css; charset=utf-8"});
        return res.end(url.pathname==="/quality.css" ? qualityCss : url.pathname==="/action-matrix.css" ? actionMatrixCss : reportCss);
      }
      if (req.method==="GET" && ["/jarvis/guidance","/jarvis/action-matrix","/jarvis/backtest"].includes(url.pathname) && implementationAvailable()) {
        const source=config.knowledgeSource;
        await source.refresh();
        const study=await source.guidanceStudy?.(), kb=source.official();
        const quality=url.pathname==="/jarvis/backtest";
        if (!compatibleStudy(study,config,kb.version) || (quality && (study.backtest?.format!==1 ||
            study.backtest.cases?.length!==study.cases.length))) {
          res.writeHead(303,{Location:"/jarvis/implementation"});
          return res.end();
        }
        const lang=url.searchParams.get("lang");
        const locale=["en","ru"].includes(lang) ? lang : language();
        const html=withLanguage(locale,()=>quality ? qualityReport(study,url.searchParams) : url.pathname==="/jarvis/action-matrix"
          ? actionMatrixReport(study,url.searchParams) : guidanceReport(study,kb.sections));
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Content-Language":locale,
          "Content-Security-Policy":"default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
        return res.end(html);
      }
      const reviewRoute=/^\/api\/rows\/([1-9]\d{0,15})\/review-requests\/(purchasing|planning)\/(prepare|confirm|verify)$/.exec(url.pathname);
      if (reviewRoute && req.method==="POST") {
        if (req.headers.origin!==origin || req.headers["x-ecn-ui"]!=="1") return sendJson(res,403,{error:"Используй локальную панель."});
        if (!requests) return sendJson(res,403,{error:"Отправка комментариев отключена."});
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return sendJson(res,415,{error:"Ожидается JSON."});
        const chunks=[];
        let size=0;
        for await (const chunk of req) {
          size+=chunk.length;
          if (size>49152) return sendJson(res,413,{error:"Слишком большой запрос."});
          chunks.push(chunk);
        }
        const [,rowId,action,method]=reviewRoute;
        let input;
        try {input=JSON.parse(Buffer.concat(chunks).toString());} catch {return sendJson(res,400,{error:"Некорректный JSON."});}
        const allowed={prepare:[],confirm:["basis","email","text","confirmed","needConfirmed"],verify:["operationId"]};
        if (!input || typeof input!=="object" || Array.isArray(input) || Object.keys(input).some(k=>!allowed[method].includes(k)))
          return sendJson(res,400,{error:"Некорректный запрос."});
        const result=method==="prepare" ? await requests.prepare(rowId,action) : await requests[method]({...input,rowId,action});
        return sendJson(res,200,result);
      }
      const guidanceRoute=/^\/api\/guidance\/([1-9]\d{0,15})(?:\/(decision|answers))?$/.exec(url.pathname);
      if (guidanceRoute && req.method===(guidanceRoute[2] ? "POST" : "GET")) {
        const lang=url.searchParams.get("lang");
        const locale=["en","ru"].includes(lang) ? lang : language();
        res.setHeader("Content-Language",locale);
        let input;
        if (guidanceRoute[2]) {
          if (req.headers.origin!==origin || req.headers["x-ecn-ui"]!=="1") return sendJson(res,403,{error:"Используй локальную панель."});
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return sendJson(res,415,{error:"Ожидается JSON."});
          const chunks=[];
          let size=0;
          for await (const chunk of req) {
            size+=chunk.length;
            if (size>8192) return sendJson(res,413,{error:"Слишком большой запрос."});
            chunks.push(chunk);
          }
          try {input=JSON.parse(Buffer.concat(chunks).toString());} catch {return sendJson(res,400,{error:"Некорректный JSON."});}
          if (!input || typeof input!=="object" || Array.isArray(input)) return sendJson(res,400,{error:"Некорректный запрос."});
          await config.knowledgeSource?.refresh?.();
          await config.operations?.refresh();
        }
        const data=await withLanguage(locale,()=>guidanceFor(guidanceRoute[1],
          {config,store,approvals,followupIds:comments?.followupIds},input,guidanceRoute[2]));
        return data ? sendJson(res,200,data) : sendJson(res,404,{error:"ECN unavailable"});
      }
      if (req.method === "GET" && /^\/api\/rows\/[1-9]\d*$/.test(url.pathname)) {
        const row = store.row(url.pathname.split("/").at(-1));
        const intake=row && store.intakeState?.(row.id);
        if (intake) row.numberedAI={...intake,enabled:Boolean(config.jarvisNumberedAnalysis || intake.requested),
          deferred:config.automationAllowed?.()===false && !intake.requested && intake.status==="QUEUED"};
        if (row && jarvis?.intakeVersion) {
          row.intakeVersion=jarvis.intakeVersion(row.id);
          if (row.intakeVersion) row.intakeBudget={...store.tasks.budgetUsage(),
            dailyLimit:config.jarvisDailyLimit,monthlyLimit:config.jarvisMonthlyLimit};
        }
        if (row && jarvis && store.checklists?.hasRow(row.id)) row.checklistActive=true;
        if (row?.ecnNumber && requests) row.reviewStatuses=requests.statuses(row);
        if (row?.checklistActive && activeMonitor()) {
          try {
            const execution=await activeMonitor().overview();
            row.reviewDeadlines=execution.items.filter(i=>i.rowId===row.id && ["purchasing","planning"].includes(i.action) &&
              (i.phase==="waiting" || i.phase==="review" && i.discussionId))
              .map(({action,phase,dueDate,overdue,owner,next})=>({action,phase,dueDate,overdue,owner,next}));
          } catch { /* The main ECN and its action plan remain available when tracking is offline. */ }
        }
        return sendJson(res, row ? 200 : 404, row ? withGuidance(row.id,row) : {error:"Строка отсутствует в последнем снимке ECF."});
      }
      if (followups && comments?.notificationHistory && req.method==="GET" && url.pathname==="/api/notifications") {
        // Receipts survive a completed request and the rolling 100-event log.
        // This view reads the existing snapshot only. It never starts an AI review or a delivery.
        const {weekly,waiting,items,running,lastSyncAt,error}=followups.overview(store.readRows());
        return sendJson(res,200,{
          history:comments.notificationHistory(),weekly,waiting,running,lastSyncAt,error,
          manual:items.map(({rowId,ecn,discussionId,operationId,sourceId,original,draft,due,topics,blocked,previousError})=>({
            rowId,ecn,discussionId,operationId,sourceId,original,draft,due,blocked,previousError,
            recipients:[...new Set(topics.flatMap(topic=>topic.recipients))],
          })),
        });
      }
      if (followups && req.method === "GET" && url.pathname === "/api/followups") {
        const rowId=url.searchParams.get("row");
        if (rowId!==null && !/^[1-9]\d{0,18}$/.test(rowId)) return sendJson(res,400,{error:"Некорректная строка."});
        const row=rowId && store.row(rowId);
        return sendJson(res,200,followups.overview(rowId ? (row ? [row] : []) : store.readRows()));
      }
      const followupRoute=/^\/api\/followups\/(confirm|dismiss|analyze|answer|reopen|email-draft|preferences|weekly|weekly-link|weekly-recipients)$/.exec(url.pathname);
      if (followups && req.method === "POST" && followupRoute) {
        if (req.headers.origin !== origin || req.headers["x-ecn-ui"] !== "1") return sendJson(res,403,{error:"Используй локальную панель."});
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return sendJson(res,415,{error:"Ожидается JSON."});
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 32768) return sendJson(res,413,{error:"Слишком большой запрос."});
          chunks.push(chunk);
        }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString()); } catch { return sendJson(res,400,{error:"Некорректный JSON."}); }
        if (url.pathname === "/api/followups/analyze") return sendJson(res,202,followups.start());
        if (followupRoute[1]==="preferences") return sendJson(res,200,followups.act("preferences",input));
        if (!input || typeof input.rowId !== "string" || !/^[1-9]\d*$/.test(input.rowId)) return sendJson(res,400,{error:"Некорректная строка."});
        return sendJson(res,200,await followups.act(followupRoute[1],input));
      }
      const reviewMatch = /^\/api\/rows\/([1-9]\d*)\/(ai-review|sap-plan)$/.exec(url.pathname);
      if (approvals && req.method === "GET" && url.pathname === "/api/approvals") {
        await config.knowledgeSource?.refresh();
        return sendJson(res,200,approvals.list());
      }
      const memoryRegister = url.pathname === "/api/approvals/memory";
      const approvalMatch = /^\/api\/approvals\/([1-9]\d{0,15})(?:\/(analyze|confirm|verify|reopen|memory))?$/.exec(url.pathname);
      if (approvals && (approvalMatch || memoryRegister)) {
        const [,id,action] = approvalMatch || [];
        if (req.method === "GET") await config.knowledgeSource?.refresh();
        if (memoryRegister && req.method === "GET") return sendJson(res,200,approvals.memoryRules());
        if (!memoryRegister && !action && req.method === "GET") return sendJson(res,200,withGuidance(id,await approvals.openDetail(id)));
        if ((action || memoryRegister) && req.method === "POST") {
          if (req.headers.origin !== origin || req.headers["x-ecn-ui"] !== "1") return sendJson(res,403,{error:"Используй локальную панель."});
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return sendJson(res,415,{error:"Ожидается JSON."});
          const chunks = []; let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 10000) return sendJson(res,413,{error:"Список слишком длинный."});
            chunks.push(chunk);
          }
          let input;
          try { input = JSON.parse(Buffer.concat(chunks)); } catch { return sendJson(res,400,{error:"Некорректный JSON."}); }
          if (memoryRegister) {
            if (input?.action !== "revoke" || typeof input?.key !== "string" || !/^[0-9a-f]{64}$/.test(input.key) || !Number.isSafeInteger(input.version))
              return sendJson(res,400,{error:"Проверь версию отзываемого правила."});
            return sendJson(res,200,await approvals.revokeRule(input));
          }
          if (action === "memory") return sendJson(res,200,withGuidance(id,await approvals.editMemory(id,input)));
          if (action === "confirm") return sendJson(res,200,await approvals.confirm(id,input));
          if (action === "verify") return sendJson(res,200,await approvals.verify(id));
          if (action === "reopen") return sendJson(res,200,await approvals.reopen(id));
          await config.knowledgeSource?.refresh();
          await approvals.generate(id,true,{input});
          return sendJson(res,200,withGuidance(id,await approvals.openDetail(id)));
        }
      }
      const analysisService=reviewMatch?.[2]==="sap-plan" ? sap : reviews;
      if (reviewMatch && analysisService) {
        const rowId = reviewMatch[1];
        if (req.method === "GET") {
          await config.knowledgeSource?.refresh();
          return sendJson(res, 200, withGuidance(rowId,analysisService.status(rowId)));
        }
        if (req.method === "POST") {
          if (req.headers.origin !== origin || req.headers["x-ecn-ui"] !== "1") return sendJson(res, 403, { error: "Используй локальную панель." });
          if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return sendJson(res, 415, { error: "Ожидается JSON." });
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 2048) return sendJson(res, 413, { error: "Список вложений слишком длинный." });
            chunks.push(chunk);
          }
          let input;
          try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
          catch { return sendJson(res, 400, { error: "Некорректный JSON." }); }
          await config.knowledgeSource?.refresh();
          return sendJson(res, 200, withGuidance(rowId,await analysisService.analyze(rowId, input)));
        }
      }
      const operationMatch = /^\/api\/rows\/([1-9]\d*)\/comment-operations\/([^/]+)(\/verify)?$/.exec(url.pathname);
      if (operationMatch && req.method === (operationMatch[3] ? "POST" : "GET")) {
        const [, rowId, operationId, verify] = operationMatch;
        if (!OPERATION_ID.test(operationId)) return sendJson(res, 400, { error: "Некорректный идентификатор отправки." });
        if (verify && (req.headers.origin !== origin || req.headers["x-ecn-ui"] !== "1")) {
          return sendJson(res, 403, { error: "Используй локальную панель." });
        }
        const operation = verify ? await comments?.verify(rowId, operationId) : comments?.get(rowId, operationId);
        return sendJson(res, operation ? 200 : 404, operation ? { ok: operation.status === "sent", operation } : { error: "Отправка не найдена." });
      }
      const commentMatch = /^\/api\/rows\/([1-9]\d*)\/comments$/.exec(url.pathname);
      if (req.method === "POST" && commentMatch && comments) {
        if (req.headers.origin !== origin || req.headers["x-ecn-ui"] !== "1") return sendJson(res, 403, { error: "Используй локальную панель." });
        if (!config.token) return sendJson(res, 409, { error: "Для отправки нужен SMARTSHEET_API_TOKEN. Перезапусти агент после настройки." });
        const contentType = String(req.headers["content-type"] || "");
        if (!/^multipart\/form-data;/i.test(contentType)) return sendJson(res, 415, { error: "Ожидается комментарий с файлом в формате FormData." });
        const limit = MAX_ATTACHMENT_BYTES + 65536;
        if (Number(req.headers["content-length"]) > limit) return sendJson(res, 413, { error: "Максимальный размер файла — 30 МБ." });
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > limit) return sendJson(res, 413, { error: "Максимальный размер файла — 30 МБ." });
          chunks.push(chunk);
        }
        let form;
        try {
          form = await new Request(origin, { method: "POST", headers: { "Content-Type": contentType }, body: Buffer.concat(chunks) }).formData();
        } catch { return sendJson(res, 400, { error: "Не удалось прочитать комментарий или файл." }); }
        const allowed = new Set(["text", "file", "operationId", "discussionId"]);
        for (const key of form.keys()) {
          if (!allowed.has(key) || form.getAll(key).length !== 1) return sendJson(res, 400, { error: "Некорректные поля отправки. Разрешён один файл на комментарий." });
        }
        const upload = form.get("file");
        if (upload !== null && typeof upload === "string") return sendJson(res, 400, { error: "Не удалось прочитать файл." });
        const text = form.get("text");
        const operationId = form.get("operationId");
        const discussionId = form.get("discussionId");
        if (typeof text !== "string" || typeof operationId !== "string" || (discussionId !== null && typeof discussionId !== "string")) return sendJson(res, 400, { error: "Некорректные поля комментария." });
        const operation = await comments.submit({ rowId: commentMatch[1], operationId, text, discussionId,
          file: upload ? { name: upload.name, mimeType: upload.type || "application/octet-stream", bytes: Buffer.from(await upload.arrayBuffer()) } : null });
        return sendJson(res, operation.status === "sent" ? 200 : operation.status === "pending" ? 202 : 409, {
          ok: operation.status === "sent", operation, ...(operation.error ? { error: operation.error } : {}), refreshPending: operation.status === "sent",
        });
      }
      const attachmentMatch = /^\/api\/rows\/([1-9]\d*)\/attachments\/([1-9]\d*)\/open$/.exec(url.pathname);
      if (req.method === "GET" && attachmentMatch) {
        const [, rowId, attachmentId] = attachmentMatch;
        const findAttachment = () => store.row(rowId)?.attachments?.find(item => item.id === attachmentId);
        if (!findAttachment()) return attachmentError(res, 404, "Вложения нет в последнем снимке этого ECN. Обнови панель.");
        if (!config.token || !reader) return attachmentError(res, 409, "Для открытия вложений нужен токен Smartsheet. Проверь настройки агента.");
        try {
          const attachment = await reader.getAttachment(attachmentId);
          // Recheck membership after the API call: a sync can replace the snapshot while it is in flight.
          const saved = findAttachment();
          if (!saved || attachment.id !== attachmentId || attachment.parentId !== saved.parentId || attachment.parentType !== saved.parentType) {
            return attachmentError(res, 409, "Вложение изменило привязку или больше не доступно в этом ECN. Обнови панель.");
          }
          const target = new URL(attachment.url);
          if (!["https:", "http:"].includes(target.protocol) || target.username || target.password || (attachment.attachmentType === "FILE" && target.protocol !== "https:")) {
            return attachmentError(res, 502, "Smartsheet вернул неподдерживаемую ссылку на вложение.");
          }
          res.writeHead(302, { Location: target.href });
          res.end();
          return;
        } catch (error) {
          if (error instanceof SmartsheetError) return attachmentError(res, smartsheetErrorStatus(error), error.message);
          return attachmentError(res, 502, "Не удалось получить ссылку на вложение. Попробуй снова после проверки ECF.");
        }
      }
      if (req.method === "POST" && /^\/api\/rows\/[1-9]\d*\/comments\/seen$/.test(url.pathname)) {
        if (req.headers.origin !== origin || req.headers["x-ecn-ui"] !== "1") {
          return sendJson(res, 403, { error: "Используй локальную панель." });
        }
        if (!String(req.headers["content-type"] || "").startsWith("application/json")) {
          return sendJson(res, 415, { error: "Ожидается JSON." });
        }
        let body = "";
        for await (const chunk of req) {
          body += chunk.toString();
          if (Buffer.byteLength(body) > 1024) return sendJson(res, 413, { error: "Слишком большой запрос." });
        }
        let revision;
        try { revision = JSON.parse(body).revision; } catch { return sendJson(res, 400, { error: "Некорректный JSON." }); }
        if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) {
          return sendJson(res, 400, { error: "Некорректная версия комментариев." });
        }
        const result = store.markCommentsSeen(url.pathname.split("/")[3], revision);
        if (result === "missing") return sendJson(res, 404, { error: "Строка уже отсутствует в ECF." });
        if (result === "stale") return sendJson(res, 409, { error: "Появились изменения. Обнови комментарии." });
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "POST" && ["/api/sync", "/api/pause", "/api/resume"].includes(url.pathname)) {
        if (req.headers.origin !== origin || req.headers["x-ecn-ui"] !== "1") {
          return sendJson(res, 403, { error: "Используй кнопки локальной панели." });
        }
        if (!config.token) {
          return sendJson(res, 409, { error: "Заполни SMARTSHEET_API_TOKEN в .env и перезапусти приложение." });
        }
        if (url.pathname === "/api/sync") {
          if (url.searchParams.get("onOpen")==="1") {
            if (config.automationAllowed?.()===false) {
              void monitor.refreshOnOpen();
              await config.knowledgeSource?.refresh();
            }
          } else void monitor.sync({readOnly:url.searchParams.get("readOnly")==="1" || config.automationAllowed?.()===false});
        } else {
          if (config.automationAllowed?.()===false && !(url.pathname === "/api/resume" && store.getMeta("paused")))
            return sendJson(res,409,{error:t("Вне рабочих часов доступно ручное обновление.","Use manual refresh outside working hours.")});
          monitor.setPaused(url.pathname === "/api/pause");
        }
        return sendJson(res, 202, { ok: true });
      }
      return sendJson(res, 404, { error: "Маршрут не найден." });
  }
}
