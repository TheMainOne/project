import { FIELDS } from "../../src/smartsheet.js";
import { rawSheet } from "../fixtures.js";

export const replacement="Replace the sample component using revision R2.";
export const material="SAMPLE-24",plant="0017";
export const bomRule="For the target plant check Component List in Sample BOM App.";
export const bomCheck="Verify the revision against the approved print.";
export const costRule="For each plant set Standard Lot to 40 in ZLABC.";
export const exceptionRule="For an existing sample extension to plant 0017, retain existing Standard Lot.";
export const extension="Existing sample extension to plant 0017.";
export const noActionRule="No SAP master data change is required for a drawing-only request.";
const book={id:"manual",kind:"procedure",title:"Synthetic work procedure",revision:"A",file:"sample.md"};
export const section=(id,heading,text)=>({id:"kb:manual:"+id,document:book.id,heading,text});
export const bom=section("bom","Component replacement",bomRule+" "+bomCheck);
export const generalCost=section("cost","Costing",costRule);
export const costException=section("except","Extension exception",exceptionRule);
export const drawing=section("drawing","Drawing-only requests",noActionRule);
export const knowledge=(sections=[bom],revision="A")=>({format:1,documents:[{...book,revision}],sections});
export function rawSapSheet(overrides={}) {
  const raw=rawSheet();
  for (const [key,value] of Object.entries({site:plant,itemNumber:material,description:replacement,...overrides}))
    raw.rows[0].cells.find(c=>String(c.columnId)===FIELDS[key]).value=value;
  return raw;
}
export const ref=(id,quote,location="")=>({id,quote,location});
export const fieldRef=(key,quote)=>ref("field:"+FIELDS[key],quote);
export const proposal=steps=>({decision:"steps",steps,noAction:null,exceptions:[],questions:[]});
export function bomPlan(description=replacement) {
  return proposal([{domain:"bom",operation:"check",scope:"plant",material:fieldRef("itemNumber",material),
    plant:fieldRef("site",plant),field:"Component List",value:"",tool:{type:"app",name:"Sample BOM App"},
    instruction:bomRule,fact:fieldRef("description",description),rule:ref(bom.id,bomRule),check:ref(bom.id,bomCheck)}]);
}
export function costPlan(description,retain) {
  const fact=fieldRef("description",description),rule=retain ? ref(costException.id,exceptionRule) : ref(generalCost.id,costRule);
  const step={domain:"costing",operation:retain ? "retain" : "change",scope:"plant",material:fieldRef("itemNumber",material),
    plant:fieldRef("site",plant),field:"Standard Lot",value:retain ? "" : "40",tool:retain ? null : {type:"transaction",name:"ZLABC"},
    instruction:rule.quote,fact,rule,check:null};
  const plan=proposal([step]);
  if (retain) plan.exceptions=[{rule,decision:"applies",fact,reason:"The request identifies the existing extension and target plant.",preserve:["Standard Lot"]}];
  return plan;
}
