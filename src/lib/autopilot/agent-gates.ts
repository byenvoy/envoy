import type { AgentAnalysis } from "@/lib/agent/types";
import type {
  AutopilotOutcome,
  AutopilotTopicRow,
  RetrievalJudgmentResult,
  ValidationResult,
} from "./types";

export interface AgentGateResult {
  /** Gates not reached are null, matching the classic pipeline. */
  gate1Passed: boolean;
  gate2: RetrievalJudgmentResult | null;
  gate3Passed: boolean | null;
  gate4: ValidationResult | null;
  allPassed: boolean;
  outcome: AutopilotOutcome;
  failureGate: number | null;
}

/**
 * Decide whether an agent-written draft may be sent automatically.
 *
 * The agent's own verdict covers escalation (gate 3) and topic match (gate 1).
 * Retrieval (gate 2) and the finished draft (gate 4) are judged by separate
 * calls, because the agent never sees the draft and shouldn't grade itself.
 * Those calls only run for tickets that could otherwise be sent. Shadow topics
 * run them too, so shadow results predict what auto mode would do.
 */
export async function evaluateAgentGates({
  analysis,
  matchedTopic,
  hasDraft,
  allowAutoSend,
  checkRetrieval,
  checkDraft,
  now = new Date(),
}: {
  analysis: Pick<AgentAnalysis, "autopilotConfidence" | "escalationFlag">;
  matchedTopic: AutopilotTopicRow | null;
  hasDraft: boolean;
  /** False when a person must review the draft, even if every gate passes. */
  allowAutoSend: boolean;
  checkRetrieval: () => Promise<RetrievalJudgmentResult>;
  checkDraft: () => Promise<ValidationResult>;
  now?: Date;
}): Promise<AgentGateResult> {
  const result: AgentGateResult = {
    gate1Passed: false,
    gate2: null,
    gate3Passed: null,
    gate4: null,
    allPassed: false,
    outcome: "human_queue",
    failureGate: null,
  };

  // Escalation always wins, regardless of topic match
  if (analysis.escalationFlag) {
    return { ...result, gate3Passed: false, failureGate: 3 };
  }

  const confident =
    matchedTopic !== null &&
    (analysis.autopilotConfidence ?? 0) >= Number(matchedTopic.confidenceThreshold);
  if (!confident) return { ...result, failureGate: 1 };
  result.gate1Passed = true;
  if (!hasDraft) return { ...result, failureGate: 4 };

  result.gate2 = await checkRetrieval();
  if (!result.gate2.passed) return { ...result, failureGate: 2 };
  result.gate3Passed = true;

  result.gate4 = await checkDraft();
  if (!result.gate4.passed) return { ...result, failureGate: 4 };

  const canSend =
    allowAutoSend &&
    matchedTopic.mode === "auto" &&
    sendsToday(matchedTopic, now) < matchedTopic.dailySendLimit;
  return { ...result, allPassed: true, outcome: canSend ? "auto_sent" : "shadow_tagged" };
}

/** The stored counter belongs to an earlier day until it is reset. */
function sendsToday(topic: AutopilotTopicRow, now: Date): number {
  return needsDailyReset(topic, now) ? 0 : topic.dailySendsToday;
}

export function needsDailyReset(topic: AutopilotTopicRow, now = new Date()): boolean {
  return new Date(topic.dailySendsResetAt) < startOfDay(now);
}

export function startOfDay(now: Date): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}
