import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { autopilotEvaluations, autopilotTopics, drafts } from "@/lib/db/schema";

/** What a topic must show while calibrating before it is safe to send unread. */
export const RULES = {
  minReviewed: 50,
  minPassRate: 0.8,
  minUnchangedRate: 0.7,
  maxDiscardedRate: 0.1,
};

/** Results since the topic started calibrating with its current wording and model. */
export interface CalibrationResults {
  /** Tickets that clearly matched the topic. */
  matched: number;
  /** Of those, drafts that passed every check and so would have been sent. */
  wouldSend: number;
  /** What people did with the drafts that would have been sent. */
  unchanged: number;
  edited: number;
  discarded: number;
  /** Average words changed in the edited ones. */
  avgWordsEdited: number;
}

export interface Readiness extends CalibrationResults {
  reviewed: number;
  ready: boolean;
  /** Which rules aren't met yet, in plain words. Empty when ready. */
  missing: string[];
}

export function judgeReadiness(results: CalibrationResults): Readiness {
  const { matched, wouldSend, unchanged, discarded } = results;
  const reviewed = unchanged + results.edited + discarded;
  const missing: string[] = [];

  if (reviewed < RULES.minReviewed) {
    missing.push(`${reviewed} of ${RULES.minReviewed} replies reviewed`);
  }
  if (matched > 0 && wouldSend / matched < RULES.minPassRate) {
    missing.push(
      `${percent(wouldSend / matched)} pass every check (needs ${percent(RULES.minPassRate)})`
    );
  }
  if (reviewed > 0 && unchanged / reviewed < RULES.minUnchangedRate) {
    missing.push(
      `${percent(unchanged / reviewed)} sent unchanged (needs ${percent(RULES.minUnchangedRate)})`
    );
  }
  if (reviewed > 0 && discarded / reviewed > RULES.maxDiscardedRate) {
    missing.push(
      `${percent(discarded / reviewed)} thrown away (${percent(RULES.maxDiscardedRate)} at most)`
    );
  }
  return { ...results, reviewed, ready: missing.length === 0, missing };
}

/** Rounds down, so a near miss never reads as if it met the rule. */
function percent(n: number): string {
  return `${Math.floor(n * 100 + 1e-9)}%`;
}

/** Readiness by topic ID, for every topic or one organization's. */
export async function getReadiness(orgId?: string): Promise<Map<string, Readiness>> {
  const count = (condition = sql`true`) =>
    sql<number>`count(${autopilotEvaluations.id}) filter (where ${condition})`.mapWith(Number);
  const sendable = sql`${autopilotEvaluations.allGatesPassed}`;
  const action = (name: string) =>
    count(sql`${sendable} and ${autopilotEvaluations.humanAction} = ${name}`);

  const rows = await db
    .select({
      topicId: autopilotTopics.id,
      matched: count(sql`${autopilotEvaluations.gate1Passed}`),
      wouldSend: count(sendable),
      unchanged: action("approved_no_edit"),
      edited: action("approved_with_edit"),
      discarded: action("discarded"),
      avgWordsEdited: sql<number>`coalesce(avg(${autopilotEvaluations.editDistance}) filter (
        where ${sendable} and ${autopilotEvaluations.humanAction} = 'approved_with_edit'), 0)`.mapWith(
        Number
      ),
    })
    .from(autopilotTopics)
    .leftJoin(
      autopilotEvaluations,
      and(
        eq(autopilotEvaluations.gate1TopicId, autopilotTopics.id),
        gte(autopilotEvaluations.createdAt, autopilotTopics.calibratingSince),
        // Regenerated drafts are never auto-sent, so they say nothing about it
        sql`not exists (select 1 from ${drafts} where ${drafts.id} = ${autopilotEvaluations.draftId} and ${drafts.isRegeneration})`
      )
    )
    .where(orgId ? eq(autopilotTopics.orgId, orgId) : undefined)
    .groupBy(autopilotTopics.id);

  return new Map(rows.map(({ topicId, ...results }) => [topicId, judgeReadiness(results)]));
}

/** Start sending a calibrating topic's replies unread. False if it isn't calibrating. */
export async function activateTopic(topicId: string): Promise<boolean> {
  const updated = await db
    .update(autopilotTopics)
    .set({ mode: "auto" })
    .where(and(eq(autopilotTopics.id, topicId), eq(autopilotTopics.mode, "shadow")))
    .returning({ id: autopilotTopics.id });
  return updated.length > 0;
}
