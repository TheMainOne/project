import { digest, knowledgeVersion } from "../ai/knowledge.js";
import { modelIdentity, REVIEW_VERSION } from "../ai/openai.js";

const analystVersion = 1;

export function analysisContextVersion(config) {
  let knowledge;
  try { knowledge = knowledgeVersion(config.knowledgeSource || config.knowledgeDirectory); }
  catch {
    if (config.knowledgeSource) return null;
    knowledge = "unavailable";
  }
  return digest([analystVersion, REVIEW_VERSION, modelIdentity(config), knowledge]);
}

// Only these application-owned handlers can be selected by task type.
// The analyst has no write capability and receives no arbitrary tool definitions.
export function createAgentRegistry(reviews) {
  const analyst = {
    id: "ecn-analyst",
    taskType: "ecn.analysis",
    async run(task, beforeRequest, authorizeAnalysis, numbered=false) {
      if (numbered) {
        authorizeAnalysis();
        return reviews.analyzeIntake(task.rowId,beforeRequest);
      }
      const state = reviews.status(task.rowId);
      if (state.latest && !state.stale &&
          (state.latest.analystVersion === undefined || state.latest.analystVersion === analystVersion)) return state.latest;
      authorizeAnalysis();
      const review = await reviews.analyze(task.rowId, { basis: state.basis, attachmentIds: [] }, { beforeRequest, analystVersion });
      if (!review.latest || review.stale || review.latest.basis !== state.basis) {
        throw new Error("Missing current ECN review");
      }
      return review.latest;
    },
  };
  const handlers = new Map([[analyst.taskType, analyst]]);
  return {
    list: () => [...handlers.values()].map(({ id, taskType }) => ({ id, taskType })),
    forTask: type => handlers.get(type),
  };
}
