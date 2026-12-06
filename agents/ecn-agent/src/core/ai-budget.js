// Numbered-row preparation can share the same reservations even when the
// Command Center task queue is disabled.
export function createAiBudget(db,transaction,now=Date.now) {
  db.exec("CREATE TABLE IF NOT EXISTS jarvis_analysis_reservations (token TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES jarvis_tasks(id), at INTEGER NOT NULL); "+
    "CREATE INDEX IF NOT EXISTS jarvis_analysis_at ON jarvis_analysis_reservations(at); "+
    "CREATE TABLE IF NOT EXISTS jarvis_approval_reservations (id INTEGER PRIMARY KEY, row_id TEXT NOT NULL, basis TEXT NOT NULL, at INTEGER NOT NULL); "+
    "CREATE INDEX IF NOT EXISTS jarvis_approval_at ON jarvis_approval_reservations(at); "+
    "CREATE INDEX IF NOT EXISTS jarvis_approval_basis ON jarvis_approval_reservations(row_id,basis,at); "+
    "CREATE TABLE IF NOT EXISTS jarvis_sap_reservations (id INTEGER PRIMARY KEY,row_id TEXT NOT NULL,basis TEXT NOT NULL,at INTEGER NOT NULL); "+
    "CREATE INDEX IF NOT EXISTS jarvis_sap_at ON jarvis_sap_reservations(at); "+
    "CREATE INDEX IF NOT EXISTS jarvis_sap_basis ON jarvis_sap_reservations(row_id,basis,at); "+
    "CREATE TABLE IF NOT EXISTS jarvis_communication_reservations (id INTEGER PRIMARY KEY,row_id TEXT NOT NULL,basis TEXT NOT NULL,at INTEGER NOT NULL); "+
    "CREATE INDEX IF NOT EXISTS jarvis_communication_at ON jarvis_communication_reservations(at); "+
    "CREATE INDEX IF NOT EXISTS jarvis_communication_basis ON jarvis_communication_reservations(row_id,basis,at)");
  function budgetUsage() {
    const time=new Date(now()),year=time.getUTCFullYear(),month=time.getUTCMonth();
    const dayStart=Date.UTC(year,month,time.getUTCDate()),monthStart=Date.UTC(year,month,1);
    return {...db.prepare("SELECT COUNT(*) AS monthly, COUNT(CASE WHEN at>=? THEN 1 END) AS daily FROM ("+
      "SELECT at FROM jarvis_analysis_reservations WHERE at>=? UNION ALL SELECT at FROM jarvis_approval_reservations WHERE at>=? "+
      "UNION ALL SELECT at FROM jarvis_sap_reservations WHERE at>=? UNION ALL SELECT at FROM jarvis_communication_reservations WHERE at>=?)")
      .get(dayStart,monthStart,monthStart,monthStart,monthStart)};
  }
  function hasBudget({dailyLimit,monthlyLimit}) {
    if (![dailyLimit,monthlyLimit].every(n=>Number.isSafeInteger(n) && n>=0)) throw new Error("Invalid analysis budget.");
    const usage=budgetUsage();
    return usage.daily<dailyLimit && usage.monthly<monthlyLimit;
  }
  function reserve(table,rowId,basis,limits,eligible=()=>true) {
    return transaction(()=>{
      if (!eligible() || !hasBudget(limits)) return false;
      const at=now();
      if (db.prepare("SELECT 1 FROM "+table+" WHERE row_id=? AND basis=? AND at>?").get(rowId,basis,at-4*60000)) return false;
      db.prepare("INSERT INTO "+table+"(row_id,basis,at) VALUES (?,?,?)").run(rowId,basis,at);
      return true;
    });
  }
  return {budgetUsage,hasBudget,reserveApproval:(...args)=>reserve("jarvis_approval_reservations",...args),
    reserveSap:(...args)=>reserve("jarvis_sap_reservations",...args),
    reserveCommunication:(...args)=>reserve("jarvis_communication_reservations",...args)};
}
