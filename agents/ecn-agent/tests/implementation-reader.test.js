import test from "node:test";
import assert from "node:assert/strict";
import { createImplementationReader } from "../src/implementation/reader.js";
import { ECN_ARCHIVE_NUMBER_COLUMN_ID, ECN_ARCHIVE_SHEET_ID } from "../src/config.js";
import { archiveResponse, syntheticArchive } from "./support/archive-fixture.js";

const config={token:"test-only",archiveSheetId:ECN_ARCHIVE_SHEET_ID,archiveNumberColumnId:ECN_ARCHIVE_NUMBER_COLUMN_ID};
function thread(id,parentId=8101) {
  return {id,parentId,parentType:"ROW",commentCount:1,
    comments:[{id:id*10,text:"Sent for purchasing review.",createdAt:"2026-01-09T14:30:00Z"}]};
}

function fixture(pages,transform=()=>{}) {
  const sheet=syntheticArchive(),calls=[];
  const reader=createImplementationReader(config,async (url,options)=>{
    assert.equal(options.method,"GET");
    assert.equal(options.headers.Authorization,"Bearer test-only");
    assert.equal(url.origin,"https://api.smartsheet.com");
    if (!url.pathname.endsWith("/discussions")) return archiveResponse(sheet,url,options.method);
    assert.equal(url.pathname,"/2.0/sheets/"+sheet.id+"/discussions");
    assert.equal(url.searchParams.get("include"),"comments");
    const page=Number(url.searchParams.get("page"));
    calls.push(page);
    const response={pageNumber:page,totalPages:pages.length,totalCount:pages.flat().length,data:structuredClone(pages[page-1])};
    return await transform(response,calls.length,sheet,options.signal) || Response.json(response);
  });
  return {reader,calls};
}

test("one list covers closed archive rows, replies, and sheet discussions without row-level requests",async()=>{
  const lead=thread(1);
  lead.comments.push({id:11,text:"Purchasing review completed.",discussionId:1,createdAt:"2026-01-10T14:30:00Z"});
  lead.commentCount++;
  const {reader,calls}=fixture([
    [lead,thread(2,8103)],
    [{...thread(3,ECN_ARCHIVE_SHEET_ID),parentType:"SHEET"},thread(4,8102)],
    [thread(5),thread(6,8106)],
  ]);
  const progress=[];
  const {rows,counts}=await reader.snapshot(await reader.version(),undefined,p=>progress.push(p));
  assert.deepEqual(calls,[1,2,3,1]);
  assert.deepEqual(counts,{threads:3,comments:4,rowsWithComments:2,totalThreads:6,totalComments:7});
  assert.deepEqual(rows.get("8101").discussions.map(d=>d.id),["1","5"]);
  assert.equal(rows.get("8101").discussions[0].comments[1].text,"Purchasing review completed.");
  assert.equal(rows.get("8102").discussions[0].id,"4");
  assert.deepEqual(rows.get("8103").discussions,[]);
  assert.deepEqual(rows.get("8106").discussions,[]);
  assert.equal(rows.get("8101").decisions.find(d=>d.department==="Purchasing").decision,"Reviewed");
  assert.deepEqual(progress.filter(p=>p.phase==="discussions").map(p=>p.current),[2,4,6]);
  assert.equal(progress.at(-1).total,6);
});

test("an empty discussion list is distinct from an incomplete response",async()=>{
  const {reader,calls}=fixture([[]],response=>{response.totalPages=response.pageNumber=0;});
  const {rows,counts}=await reader.snapshot(7);
  assert.deepEqual(calls,[1]);
  assert.deepEqual(rows.get("8101").discussions,[]);
  assert.equal(counts.totalThreads,0);
});

test("a transport timeout retries only the affected page once, without duplicating comments",async()=>{
  const {reader,calls}=fixture([[thread(1)],[thread(2)]],(_,n)=>{
    if (n===2) throw new DOMException("Read timed out","TimeoutError");
  });
  const {counts}=await reader.snapshot(7);
  assert.deepEqual(calls,[1,2,2,1]);
  assert.equal(counts.comments,2);
  const failed=fixture([[thread(1)]],()=>{throw new Error("Disconnected",{cause:{code:"ECONNRESET"}});});
  await assert.rejects(failed.reader.snapshot(7),{status:502});
  assert.equal(failed.calls.length,2);
});

test("incomplete pages, duplicates, wrong parents, changed replies or version cannot yield a partial study",async()=>{
  for (const edit of [
    r=>{r.totalCount++;},
    r=>{r.totalPages++;},
    r=>{r.pageNumber=1;},
    r=>{r.data[0].id=1;},
    r=>{r.data[0].comments[0].id=10;},
    r=>{r.data[0].comments[0].discussionId=999;},
    r=>{r.data[0].commentCount++;},
    r=>{delete r.data[0].comments;},
    r=>{r.data[0].parentId=999;},
    r=>{r.data[0].parentType="SHEET";},
    (r,_,sheet)=>{sheet.version++;},
  ]) {
    const {reader}=fixture([[thread(1)],[thread(2)]],(r,...rest)=>{if(r.pageNumber===2) edit(r,...rest);});
    await assert.rejects(reader.snapshot(7),{status:409});
  }
  const {reader}=fixture([[thread(1)],[thread(2)]],(r,count)=>{
    if (count===3) r.data[0].comments[0].text="Updated while reading.";
  });
  await assert.rejects(reader.snapshot(7),{status:409});
});

test("archive reader honours cancellation and rejects access errors without using private API messages",async()=>{
  const controller=new AbortController();
  const {reader,calls}=fixture([[thread(1)],[thread(2)]],()=>{controller.abort();});
  await assert.rejects(reader.snapshot(7,controller.signal),{name:"AbortError"});
  assert.deepEqual(calls,[1]);
  for (const status of [401,403,404,429]) {
    const f=fixture([[thread(1)]],()=>Response.json({message:"private"},{status,headers:{"retry-after":"99"}}));
    await assert.rejects(f.reader.snapshot(7),error=>error.status===status && !error.message.includes("private"));
  }
});
