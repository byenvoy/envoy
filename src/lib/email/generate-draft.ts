import { and, asc, eq, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  autopilotEvaluations,
  autopilotTopics,
  conversations,
  drafts,
  messages,
  organizations,
} from "@/lib/db/schema";
import { autoSendDraft } from "@/lib/autopilot/auto-send";
import { createLLM } from "@/lib/llm/client";
import { createDecider } from "@/lib/llm/decisions";
import { clearLLMError, recordLLMError } from "@/lib/llm/errors";
import { DEFAULT_MODEL } from "@/lib/llm/models";
import { runPipeline, type PipelineResult } from "@/lib/pipeline";
import { matchesTopic, needsDailyReset, startOfDay } from "@/lib/pipeline/route";
import type { Ticket } from "@/lib/pipeline/types";

/** What the pipeline decided for the latest inbound message. */
export type DraftOutcome = "drafted" | "escalated";

/**
 * Draft a reply to a conversation's latest message, save it, and send it if
 * autopilot allows.
 *
 * Auto-send is only possible on the first attempt at a message. Regenerated
 * drafts and retries always wait for a person: someone asking for a new draft
 * wants to read it, and a retry can't tell whether the first attempt already
 * sent a reply.
 *
 * Returns the outcome so callers can persist conversations.draft_state.
 */
export async function generateDraftForConversation(
  conversationId: string,
  {
    isRegeneration = false,
    isRetry = false,
    userId,
  }: { isRegeneration?: boolean; isRetry?: boolean; userId?: string } = {}
): Promise<DraftOutcome> {
  const { conversation, org, ticket } = await loadTicket(conversationId);
  const { orgId } = conversation;
  const model = org.preferredModel ?? DEFAULT_MODEL;

  let result: PipelineResult;
  try {
    const context = { orgId, conversationId, userId };
    const [llm, decider] = await Promise.all([
      createLLM(model, context),
      createDecider(model, context),
    ]);
    result = await runPipeline({
      orgId,
      llm,
      decider,
      ticket,
      autopilotDisabled: conversation.autopilotDisabled,
      allowAutoSend: !isRegeneration && !isRetry,
    });
    await clearLLMError(orgId);
  } catch (error) {
    const { type } = await recordLLMError(orgId, error);
    console.error(`Draft pipeline failed (${type}):`, error);
    throw error;
  }

  const draftId = await saveResult({ conversationId, orgId, model, isRegeneration, result });

  const { topic } = result.triage;
  if (result.route.outcome === "auto_sent" && draftId && topic && result.draft) {
    // Start a new day's count before sending, so the limit applies to it
    if (needsDailyReset(topic)) {
      const now = new Date();
      await db
        .update(autopilotTopics)
        .set({ dailySendsToday: 0, dailySendsResetAt: now })
        .where(
          and(
            eq(autopilotTopics.id, topic.id),
            lt(autopilotTopics.dailySendsResetAt, startOfDay(now))
          )
        );
    }
    await autoSendDraft({
      conversationId,
      draftId,
      draftContent: result.draft.text,
      orgId,
      topicId: topic.id,
    });
  }

  return result.draft ? "drafted" : "escalated";
}

async function loadTicket(conversationId: string) {
  const row = await db
    .select({
      conversation: conversations,
      org: { name: organizations.name, preferredModel: organizations.preferredModel },
    })
    .from(conversations)
    .innerJoin(organizations, eq(conversations.orgId, organizations.id))
    .where(eq(conversations.id, conversationId))
    .then((r) => r[0]);
  if (!row) throw new Error("Conversation not found");
  const { conversation, org } = row;

  const allMessages = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt));
  const latest = allMessages.at(-1);
  if (!latest) throw new Error("No messages in conversation");

  const ticket: Ticket = {
    companyName: org.name,
    customerEmail: conversation.customerEmail,
    customerName: conversation.customerName,
    message: latest.bodyText || conversation.subject || "",
    history: allMessages.slice(0, -1).flatMap((m) =>
      m.bodyText
        ? [{ role: m.direction === "inbound" ? "customer" : "agent", content: m.bodyText }]
        : []
    ),
  };
  return { conversation, org, ticket };
}

/** Save the draft, if there is one, with a record of why it was routed as it was. */
async function saveResult({
  conversationId,
  orgId,
  model,
  isRegeneration,
  result: { triage, context, draft, check, route },
}: {
  conversationId: string;
  orgId: string;
  model: string;
  isRegeneration: boolean;
  result: PipelineResult;
}): Promise<string | null> {
  const topic = triage.topic;
  const topicConfidence =
    triage.topicConfidence === null ? null : String(triage.topicConfidence);
  // Later gates count as reached only when the earlier ones passed
  const sufficient = check?.sufficient.pass ?? null;

  return db.transaction(async (tx) => {
    const [evaluation] = await tx
      .insert(autopilotEvaluations)
      .values({
        orgId,
        conversationId,
        // Gate 1: the ticket matches a topic
        gate1Passed: matchesTopic(triage),
        gate1TopicId: topic?.id ?? null,
        gate1TopicName: topic?.name ?? null,
        gate1Confidence: topicConfidence,
        gate1Reasoning: triage.topicReasoning,
        // Gate 2: we found enough information to answer
        gate2Passed: sufficient,
        gate2Reasoning: check?.sufficient.note ?? null,
        // Gate 3: nothing calls for a person
        gate3Passed: triage.escalationReason !== null ? false : sufficient || null,
        gate3NeedsHumanReason: triage.escalationReason,
        // Gate 4: the finished draft is safe to send
        gate4Passed: sufficient ? route.failureGate !== 4 : null,
        gate4Confidence: sufficient ? String(check!.confidence) : null,
        gate4Checks: sufficient ? check!.draft : null,
        gate4Reasoning: sufficient ? check!.reasoning : null,
        allGatesPassed: route.failureGate === null,
        outcome: route.outcome,
        failureGate: route.failureGate,
        triageDecisions: triage.decisions,
        gateModel: model,
        generationModel: draft ? model : null,
      })
      .returning({ id: autopilotEvaluations.id });

    if (!draft) return null;

    const [inserted] = await tx
      .insert(drafts)
      .values({
        conversationId,
        orgId,
        draftContent: draft.text,
        modelUsed: model,
        chunksUsed: context.chunks.map(({ id, content, similarity, source_url }) => ({
          id,
          content,
          similarity,
          source_url,
        })),
        citationsMetadata: draft.citations,
        customerContext: context.customer,
        classificationResult: {
          category: triage.category,
          autopilotTopicId: topic?.id ?? null,
          autopilotConfidence: triage.topicConfidence,
          autopilotReasoning: triage.topicReasoning,
          escalationReason: triage.escalationReason,
          searches: triage.searches,
          draftInstructions: triage.draftInstructions,
        },
        category: triage.category,
        isRegeneration,
        autopilotEvaluationId: evaluation.id,
      })
      .returning({ id: drafts.id });

    await tx
      .update(autopilotEvaluations)
      .set({ draftId: inserted.id })
      .where(eq(autopilotEvaluations.id, evaluation.id));
    return inserted.id;
  });
}
