// The notification manager projects current domain records. Transports receive references, never sheet content.
export function createNotificationFeed({jarvis,store,approvals,followups,config}) {
  function tasks(){return jarvis.listTasks().filter(t=>t.status!=="STALE");}
  function followupState(rows,minDays){
    if(!config.followupEmail || !followups)return {items:[],audit:[],awaitingRowIds:[]};
    return followups.overview(rows,true,minDays);
  }
  function collect(snapshotReady=true, unavailable=()=>{}) {
    const facts=[], current=snapshotReady ? tasks() : [];
    const byRow=new Map(current.map(t=>[t.rowId,t]));
    let rows;
    const snapshot=()=>rows ??= store.readRows();
    function add(kind,key,task,more={}) {
      facts.push({kind,key,...(task ? {taskId:task.id,sourceVersion:task.sourceVersion,rowId:task.rowId} : {}),...more});
    }
    for(const task of current){
      add("arrival","arrival/"+task.rowId,task);
      if(task.status==="COMPLETED")add("review","review/"+task.id,task);
      if(["BLOCKED","FAILED"].includes(task.status))add("problem","problem/"+task.id+"/"+task.attempts,task);
      if(task.needsConfirmation){
        for(const a of jarvis.actions.list(task.id).filter(a=>a.status==="WAITING_FOR_USER")){
          add("action","action/"+a.id,task,{actionId:a.id,actionVersion:a.version});
        }
      }
    }
    for(const event of snapshotReady ? store.latestCommentEvents() : []){
      const task=byRow.get(event.rowId);
      if(task)add("discussion","discussion/"+event.id,task);
    }
    if(snapshotReady && approvals){
      try {
        const plans=approvals.readyPlans(snapshot(),()=>unavailable("approvers"));
        for(const plan of plans){
          const task=byRow.get(plan.rowId);
          if(task)add("approvers","approvers/"+task.id+"/"+plan.basis,task);
        }
      } catch {unavailable("approvers");}
    }
    if(snapshotReady && config.followupEmail && followups){
      try {
        const report=followupState(snapshot().filter(r=>byRow.has(r.id)));
        for(const item of report.items)add("followup","followup/"+item.rowId+"/"+item.sourceId,byRow.get(item.rowId));
        for(const item of report.audit.filter(i=>i.status==="resolved")){
          add("answered","answered/"+item.rowId+"/"+item.sourceId,byRow.get(item.rowId));
        }
      } catch {
        unavailable("followup");unavailable("answered");
      }
    }
    const status=jarvis.getStatus();
    if(status.monitorState==="error" || status.lastError)add("monitor","monitor/"+(status.lastSyncAt || "initial"),null);
    return facts;
  }
  return {tasks,collect,followups:minDays=>followupState(store.readRows(),minDays)};
}
