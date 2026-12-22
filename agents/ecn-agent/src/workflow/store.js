import { randomUUID } from "node:crypto";

// One independent, versioned checkpoint per row. The operational projection
// persists each meta key as a separate document in ecn_operations.
export const WORKFLOW_PREFIX="jarvisWorkflow/v1/";
export function createWorkflowStore({db,transaction,getMeta,putMeta}) {
  const records=db.prepare("SELECT value FROM meta WHERE key GLOB ?");
  const get=rowId=>getMeta(WORKFLOW_PREFIX+rowId);
  return {
    get,
    list:()=>records.all(WORKFLOW_PREFIX+"*").map(({value})=>JSON.parse(value)),
    save(record) {
      if (!/^\d+$/.test(record.rowId)) throw new TypeError("Invalid workflow row");
      return transaction(()=>{
        const current=get(record.rowId);
        if ((current?.version ?? null)!==(record.version ?? null))
          throw Object.assign(new Error("Workflow superseded"),{status:409});
        const next={...record,version:randomUUID()};
        putMeta(WORKFLOW_PREFIX+record.rowId,next);
        return next;
      });
    },
  };
}
