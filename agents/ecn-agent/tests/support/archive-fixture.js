import assert from "node:assert/strict";
import { ECN_ARCHIVE_NUMBER_COLUMN_ID, ECN_ARCHIVE_SHEET_ID } from "../../src/config.js";

export const csdRequest = "Using the attached print please create a CSD of this item.";
const departments=["Marketing & Project Management","Engineering","Quality","Materials","Production Auto-Pack","Production","Operations","Customer Service","Pricing","Finance"];
export function syntheticArchive() {
  const number=Number(ECN_ARCHIVE_NUMBER_COLUMN_ID);
  const columns=[{id:number,title:"ECN#",type:"TEXT_NUMBER"}];
  function col(title,type="TEXT_NUMBER"){columns.push({id:20000+columns.length,title,type});}
  for(const title of ["Status","Site Location","ECN Type","Item Number","Item Description","Description of Change or New or Discontinued Item","Customer","Comments / Updates"])col(title);
  col("ECN COMPLETED DATE","DATE");
  for(const d of departments){
    col(d+(d==="Production Auto-Pack" ? " approval" : " Contact approval"),"PICKLIST");
    col(d+(["Finance","Materials"].includes(d) ? " Approval Contact" : " Contact"),"CONTACT_LIST");
    col(d+(d==="Pricing" ? "  Approval Date" : " Approval Date"),"DATE");
  }
  col("Purchasing has Reviewed","CHECKBOX");col("VP Quality - Customer Notification Approval","PICKLIST");
  col("Engineering - Packaging Spec Approvals","PICKLIST");
  function row(id,extra={}) {
    const data={"ECN#":"20260110-"+String(id-8100).padStart(2,"0"),Status:"Complete","ECN COMPLETED DATE":"2026-01-11",
      "Site Location":"0071","ECN Type":"Change","Item Number":"SYNTHETIC-ITEM","Item Description":"Sample flask",
      "Description of Change or New or Discontinued Item":csdRequest,...extra};
    return {id,permaLink:"https://app.smartsheet.com/sheets/synthetic?rowId="+id,cells:Object.entries(data).map(([title,value])=>{
      const c=columns.find(x=>x.title===title);assert.ok(c,title);return {columnId:c.id,value};
    })};
  }
  const rows=[
    row(8101,{Status:"Complete and Closed","Engineering Contact approval":"Approved","Engineering Contact":"former@example.test","Engineering Approval Date":"2026-01-10",
      "Purchasing has Reviewed":true,"VP Quality - Customer Notification Approval":"Approved"}),
    row(8102,{"Engineering Contact approval":"Submitted","Quality Contact approval":"Declined","Engineering - Packaging Spec Approvals":"Approved"}),
    row(8103,{Status:"In Progress","Engineering Contact approval":"Approved"}),
    row(8104,{"Site Location":"1501","Description of Change or New or Discontinued Item":"Test-only alteration","Quality Contact approval":"Approved"}),
    row(8105,{"ECN COMPLETED DATE":"","Site Location":"1501","Description of Change or New or Discontinued Item":"Update supplier tooling","Quality Contact":"pending@example.test"}),
    row(8106,{"ECN#":""}),
    row(8107,{Status:"Deleted/Canceled"}),
  ];
  return {id:Number(ECN_ARCHIVE_SHEET_ID),version:7,totalRowCount:rows.length,columns,rows};
}

export function updateArchiveCell(sheet,id,title,value) {
  const row=sheet.rows.find(r=>r.id===id),columnId=sheet.columns.find(c=>c.title===title).id;
  const cell=row.cells.find(c=>c.columnId===columnId);
  if(cell)cell.value=value;else row.cells.push({columnId,value});
  sheet.version++;
}
export function archiveResponse(sheet,url,method="GET") {
  assert.equal(method,"GET");
  assert.equal(url.origin,"https://api.smartsheet.com");
  const path="/2.0/sheets/"+sheet.id;
  if(url.pathname===path+"/version")return Response.json({version:sheet.version});
  if(url.pathname===path){
    assert.match(url.searchParams.get("include"),/rowPermalink/);
    const size=Number(url.searchParams.get("pageSize")),page=Number(url.searchParams.get("page"));
    return Response.json({...sheet,rows:sheet.rows.slice((page-1)*size,page*size)});
  }
  assert.ok(url.pathname.startsWith(path+"/rows/"));
  const row=sheet.rows.find(r=>String(r.id)===url.pathname.split("/").pop());
  return row ? Response.json({...row,columns:sheet.columns,sheetId:sheet.id}) : Response.json({errorCode:1006},{status:404});
}
