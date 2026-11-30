import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { APPROVALS, FIELDS } from "../../src/smartsheet.js";
import { rawSheet } from "../fixtures.js";

export async function createJarvisSandbox() {
  const listener=createServer();
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  const base="http://127.0.0.1:"+port;
  const directory=mkdtempSync(join(tmpdir(),"jarvis-server-test-"));
  const filename=join(directory,"synthetic-sheet.json");
  let child;
  try {
    for (const name of ["src","public","package.json"]) {
      cpSync(new URL("../../"+name,import.meta.url),join(directory,name),{recursive:true});
    }
    const raw=rawSheet();
    raw.columns.find(c=>String(c.id)===FIELDS.status).options=["Initial Review","Sent for Approvals"];
    for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c=>String(c.id)===id), {
      type:"CONTACT_LIST",validation:true,contactOptions:[{name:"Synthetic Reviewer",email:"reviewer@example.test"}],
    });
    writeFileSync(filename,JSON.stringify({raw,threads:[],analyses:0,writes:[]}));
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
  async function start() {
    await stop();
    child=spawn(process.execPath,["--import",new URL("./jarvis-mock-api.js",import.meta.url).href,"src/server.js"],{
      cwd:directory,windowsHide:true,stdio:["ignore","pipe","pipe"],
      env:{SystemRoot:process.env.SystemRoot || "",ECN_PORT:String(port),ECN_POLL_SECONDS:"3600",ECN_AUTO_NUMBER:"false",
        SMARTSHEET_API_TOKEN:"synthetic-sheet-token",OPENAI_API_KEY:"synthetic-ai-key",OPENAI_MODEL:"test",
        OPENAI_RESPONSES_URL:"https://provider.example.test/v1/responses",JARVIS_TEST_FIXTURE:filename,
        JARVIS_ENABLED:"true",JARVIS_AUTO_ANALYZE:"true",JARVIS_ACTIONS_ENABLED:"true"},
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
    async close(){await stop();rmSync(directory,{recursive:true,force:true});}};
}
