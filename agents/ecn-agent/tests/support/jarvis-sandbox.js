import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { APPROVALS, FIELDS } from "../../src/smartsheet.js";
import { rawSheet } from "../fixtures.js";
import { digest } from "../../src/ai/knowledge.js";
import { costException, extension, generalCost, knowledge as sapKnowledge, rawSapSheet } from "./sap-fixture.js";
import { originalRequest, owner } from "./communication-fixture.js";
import { syntheticArchive } from "./archive-fixture.js";

export async function createJarvisSandbox({telegram=false,approvalRouting=false,approvalMemory=false,sapPlans=false,sapCase="bom",communication=false,archive=false}={}) {
  const listener=createServer();
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  const base="http://127.0.0.1:"+port;
  const directory=mkdtempSync(join(tmpdir(),"jarvis-server-test-"));
  const filename=join(directory,"synthetic-sheet.json");
  const inbox=join(directory,"telegram-input.json"),sent=join(directory,"telegram-sent.json");
  const hold=join(directory,"hold-write"),writing=join(directory,"write-started");
  const updates=[];
  let child;
  try {
    for (const name of ["src","public","package.json"]) {
      cpSync(new URL("../../"+name,import.meta.url),join(directory,name),{recursive:true});
    }
    const raw=sapPlans ? rawSapSheet(sapCase==="exception" ? {description:extension} : sapCase==="missing-plant" ? {site:""} : {}) : rawSheet();
    if (approvalRouting || sapPlans || archive) {
      const knowledge=sapPlans ? sapKnowledge(sapCase==="exception" ? [generalCost,costException] : undefined) : {format:1,documents:[],sections:[]};
      if (approvalRouting || archive) {
        knowledge.documents.push({id:"sample",kind:"procedure",title:"Synthetic matrix",revision:"X",file:"test.csv"});
        knowledge.sections.push({id:"kb:sample:1",document:"sample",heading:"DWKID-7206 · строка 4 · Test-only alteration",
          text:"Pre-Approval: Engineering\nImplementation Review: Quality\nCompletion Notification: Materials"});
      }
      const version=digest(knowledge), path=join(directory,"data","knowledge");
      mkdirSync(join(path,"versions"),{recursive:true});
      writeFileSync(join(path,"versions",version+".json"),JSON.stringify(knowledge));
      writeFileSync(join(path,"active.json"),JSON.stringify({version}));
    }
    raw.columns.find(c=>String(c.id)===FIELDS.status).options=["Initial Review","Sent for Approvals"];
    for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c=>String(c.id)===id), {
      type:"CONTACT_LIST",validation:true,contactOptions:[{name:"Synthetic Reviewer",email:"reviewer@example.test"}],
    });
    writeFileSync(filename,JSON.stringify({raw,threads:communication ? [originalRequest()] : [],analyses:0,writes:[],
      ...(archive ? {archive:syntheticArchive(),archiveCalls:[]} : {})}));
    if(telegram){writeFileSync(inbox,"[]");writeFileSync(sent,"[]");}
  } catch (error) {rmSync(directory,{recursive:true,force:true});throw error;}
  async function stop() {
    if (!child) return;
    if (child.exitCode===null && child.signalCode===null) {
      const closed=once(child,"close");
      child.kill();
      await closed;
    }
    child=null;
  }
  async function start({clock}={}) {
    await stop();
    child=spawn(process.execPath,["--import",new URL("./jarvis-mock-api.js",import.meta.url).href,"src/server.js"],{
      cwd:directory,windowsHide:true,stdio:["ignore","pipe","pipe"],
      env:{SystemRoot:process.env.SystemRoot || "",ECN_PORT:String(port),ECN_POLL_SECONDS:"3600",ECN_AUTO_NUMBER:"false",
        SMARTSHEET_API_TOKEN:"synthetic-sheet-token",OPENAI_API_KEY:"synthetic-ai-key",OPENAI_MODEL:"test",
        OPENAI_RESPONSES_URL:"https://provider.example.test/v1/responses",JARVIS_TEST_FIXTURE:filename,
        ...(clock ? {JARVIS_TEST_CLOCK:clock} : {}),
        JARVIS_ENABLED:"true",JARVIS_AUTO_ANALYZE:"true",JARVIS_ACTIONS_ENABLED:"true",
        ...(approvalRouting ? {JARVIS_APPROVAL_REVIEW_ENABLED:"true"} : {}),
        ...(approvalMemory ? {JARVIS_APPROVAL_MEMORY_ENABLED:"true"} : {}),
        ...(archive ? {JARVIS_ARCHIVE_ENABLED:"true"} : {}),
        ...(sapPlans ? {JARVIS_SAP_PLAN_ENABLED:"true",JARVIS_SAP_REVIEW_MODEL:"synthetic-verifier"} : {}),
        ...(communication ? {JARVIS_COMMUNICATION_ENABLED:"true",JARVIS_COMMUNICATION_MODEL:"synthetic-communication",ECN_FOLLOWUP_EMAIL:owner} : {}),
        ...(telegram ? {JARVIS_TELEGRAM_ENABLED:"true",JARVIS_TELEGRAM_BOT_TOKEN:"12345:synthetic-test-only-token",
          JARVIS_TELEGRAM_RECIPIENTS:"77:77",JARVIS_TEST_TELEGRAM_IN:inbox,JARVIS_TEST_TELEGRAM_OUT:sent,
          JARVIS_TEST_WRITE_HOLD:hold,JARVIS_TEST_WRITE_STARTED:writing} : {})},
    });
    let output="",issue;
    child.stdout.on("data",chunk=>{output+=chunk;});
    child.stderr.on("data",chunk=>{output+=chunk;});
    child.on("error",error=>{issue=error;});
    for (let tries=0;tries<150;tries++) {
      if (issue || child.exitCode!==null || child.signalCode!==null) throw issue || new Error("Synthetic server stopped: "+output);
      if (output.includes("ECN Agent — "+base)) return;
      await delay(40);
    }
    throw new Error("Synthetic server did not start: "+output);
  }
  return {base,start,stop,state:()=>JSON.parse(readFileSync(filename,"utf8")),
    addRowWhileStopped(){
      if(child)throw new Error("Stop the synthetic server before changing its input file");
      const state=JSON.parse(readFileSync(filename,"utf8"));
      state.raw.rows.push(rawSheet({offset:state.raw.rows.length}).rows[0]);
      state.raw.totalRowCount=state.raw.rows.length;state.raw.version++;
      writeFileSync(filename,JSON.stringify(state));
    },
    telegram:{
      update(data){
        updates.push({update_id:updates.length+1,...data});
        writeFileSync(inbox+".new",JSON.stringify(updates));renameSync(inbox+".new",inbox);
      },
      messages:()=>JSON.parse(readFileSync(sent,"utf8")),
      holdWrite:()=>writeFileSync(hold,"hold"),writeStarted:()=>existsSync(writing),
      resumeWrite:()=>rmSync(hold,{force:true}),
    },
    async close(){await stop();rmSync(directory,{recursive:true,force:true});}};
}
