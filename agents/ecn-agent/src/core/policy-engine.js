// Only registered, implemented JARVIS operations can be executed.
export function policyMode(type, config) {
  if (!config.jarvisEnabled) return "DISABLED";
  switch (type) {
    case "smartsheet.read":
      return "AUTO";
    case "ecn.analyze":
      return config.jarvisAutoAnalyze ? "AUTO" : "DISABLED";
    case "approval.prepare":
      return config.jarvisAutoApprovals ? "AUTO" : "DISABLED";
    case "comment.send":
    case "approval.dispatch":
      return config.jarvisActionsEnabled ? "CONFIRM" : "DISABLED";
    default:
      return "DISABLED";
  }
}
