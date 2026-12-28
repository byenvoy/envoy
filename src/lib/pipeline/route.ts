import type { CheckResult, TopicRow, Triage } from "./types";

const MIN_CHECK_CONFIDENCE = 0.85;

export type Outcome = "auto_sent" | "shadow_tagged" | "human_queue";

export interface Route {
  outcome: Outcome;
  /**
   * Which gate stopped the draft: 1 topic match, 2 enough information,
   * 3 escalation, 4 draft check. Null if it passed them all.
   */
  failureGate: 1 | 2 | 3 | 4 | null;
}

/** Whether the ticket is clearly about a topic the organization opted into. */
export function matchesTopic(triage: Triage): boolean {
  return (
    triage.escalationReason === null &&
    triage.topic !== null &&
    (triage.topicConfidence ?? 0) >= Number(triage.topic.confidenceThreshold)
  );
}

/**
 * Decide where a draft goes. A shadow topic takes the same path as an auto one
 * and only differs at the end, so shadow results predict what auto would do.
 */
export function routeDraft({
  triage,
  check,
  allowAutoSend,
  now = new Date(),
}: {
  triage: Triage;
  /** Null when the draft was never checked. */
  check: CheckResult | null;
  /** False when a person must review the draft, even if every gate passes. */
  allowAutoSend: boolean;
  now?: Date;
}): Route {
  const stopAt = (failureGate: Route["failureGate"]): Route => ({
    outcome: "human_queue",
    failureGate,
  });

  if (triage.escalationReason !== null) return stopAt(3);
  if (!matchesTopic(triage)) return stopAt(1);
  if (!check) return stopAt(4);
  if (!check.sufficient.pass) return stopAt(2);
  if (
    !Object.values(check.draft).every((c) => c.pass) ||
    check.confidence < MIN_CHECK_CONFIDENCE
  ) {
    return stopAt(4);
  }

  const topic = triage.topic!;
  const canSend =
    allowAutoSend &&
    topic.mode === "auto" &&
    sendsToday(topic, now) < topic.dailySendLimit;
  return { outcome: canSend ? "auto_sent" : "shadow_tagged", failureGate: null };
}

/** The stored counter belongs to an earlier day until it is reset. */
function sendsToday(topic: TopicRow, now: Date): number {
  return needsDailyReset(topic, now) ? 0 : topic.dailySendsToday;
}

export function needsDailyReset(topic: TopicRow, now = new Date()): boolean {
  return new Date(topic.dailySendsResetAt) < startOfDay(now);
}

export function startOfDay(now: Date): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}
