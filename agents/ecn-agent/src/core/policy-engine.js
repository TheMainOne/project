// Only registered, implemented JARVIS operations can be executed.
export function policyMode(type, config) {
  if (!config.jarvisEnabled) return "DISABLED";
  switch (type) {
    case "workflow.preview":
      return config.jarvisWorkflowMode==="manual" ? "MANUAL" : config.jarvisWorkflowMode==="shadow" ? "AUTO" : "DISABLED";
    case "approval.monitor":
      return config.jarvisApprovalMonitorEnabled ? "AUTO" : "DISABLED";
    case "implementation.monitor":
      return config.jarvisImplementationMonitorEnabled!==false ? "AUTO" : "DISABLED";
    case "conversation.analyze":
      return config.jarvisConversationIntelligenceEnabled!==false ? "AUTO" : "DISABLED";
    case "approval.remind":
      return config.jarvisApprovalMonitorEnabled && config.jarvisApprovalRemindersEnabled ? "CONFIRM" : "DISABLED";
    case "archive.analyze":
      return config.jarvisArchiveEnabled ? "MANUAL" : "DISABLED";
    case "archive.publish":
      return config.jarvisArchiveEnabled ? "CONFIRM" : "DISABLED";
    case "smartsheet.read":
      return "AUTO";
    case "ecn.analyze":
      return config.jarvisAutoAnalyze ? "AUTO" : "DISABLED";
    case "approval.prepare":
      return config.jarvisAutoApprovals ? "AUTO" : "DISABLED";
    case "sap.plan":
      return config.jarvisSapPlanEnabled && config.jarvisAutoSapPlans ? "AUTO" : "DISABLED";
    case "communication.review":
      return config.jarvisCommunicationEnabled && config.followupAiAuto ? "AUTO" : "DISABLED";
    case "followup.send":
      if (!config.jarvisCommunicationEnabled || !config.jarvisActionsEnabled) return "DISABLED";
      if (config.jarvisFollowupSendMode==="auto") return "AUTO";
      return (config.jarvisFollowupSendMode || "confirm")==="confirm" ? "CONFIRM" : "DISABLED";
    case "comment.send":
    case "approval.dispatch":
      return config.jarvisActionsEnabled ? "CONFIRM" : "DISABLED";
    default:
      return "DISABLED";
  }
}
