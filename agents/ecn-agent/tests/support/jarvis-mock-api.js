// Preloaded only in the isolated server tests. Every network request in the child ends here.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const filename = process.env.JARVIS_TEST_FIXTURE;
if (!filename) throw new Error("Missing synthetic sheet fixture");
const state = JSON.parse(readFileSync(filename,"utf8"));
const save = () => writeFileSync(filename,JSON.stringify(state));
const page = data => Response.json({pageNumber:1,totalPages:data.length ? 1 : 0,totalCount:data.length,data});
const sheetPath = "/2.0/sheets/" + state.raw.id;

globalThis.fetch = async (address,options={}) => {
  const url = new URL(address);
  if (url.href === "https://provider.example.test/v1/responses") {
    const body = JSON.parse(options.body);
    assert.equal(body.store,false);
    assert.equal(body.text.format.name,"ecn_review");
    const {sources} = JSON.parse(body.input[0].content[0].text);
    const result = {summary:{text:"Synthetic review result",sources:[sources[0].id]},changes:[],approvers:[],
      questions:[],nextSteps:[],draftComment:"Synthetic draft"};
    state.analyses++;save();
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(result)}]}]});
  }
  assert.equal(url.origin,"https://api.smartsheet.com");
  assert.equal(options.headers.Authorization,"Bearer synthetic-sheet-token");
  const path = url.pathname, row = state.raw.rows[0];
  if (options.method === "POST" && path === sheetPath+"/rows/"+row.id+"/discussions") {
    const {comment} = JSON.parse(options.body);
    const id = 6001 + state.threads.length;
    const thread = {id,parentType:"ROW",parentId:row.id,comments:[{id:id+1000,discussionId:id,text:comment.text}]};
    state.threads.push(thread);state.writes.push({type:"comment",text:comment.text});save();
    return Response.json({resultCode:0,message:"SUCCESS",result:thread});
  }
  if (options.method === "PUT" && path === sheetPath+"/rows") {
    const [update] = JSON.parse(options.body);
    assert.equal(update.id,row.id);
    for (const cell of update.cells) {
      const old = row.cells.find(c=>c.columnId===cell.columnId);
      if (old) Object.assign(old,cell); else row.cells.push(cell);
    }
    state.writes.push({type:"approval",cells:update.cells});save();
    return Response.json({resultCode:0});
  }
  assert.equal(options.method || "GET","GET");
  if (path === sheetPath) return Response.json(state.raw);
  if (path === sheetPath+"/rows/"+row.id) return Response.json({...row,sheetId:state.raw.id,columns:state.raw.columns});
  if (path === sheetPath+"/rows/"+row.id+"/discussions" || path === sheetPath+"/discussions") return page(state.threads);
  if (path === sheetPath+"/attachments") return page([]);
  throw new Error("Unexpected synthetic endpoint " + path);
};
