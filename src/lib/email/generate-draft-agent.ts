import { db } from "@/lib/db";
import {
  conversations,
  messages,
  drafts,
  autopilotEvaluations,
  autopilotTopics,
  organizations,
} from "@/lib/db/schema";
import { eq, and, asc, lt } from "drizzle-orm";
import { runAgentPipeline, DEFAULT_AGENT_MODEL } from "@/lib/agent/pipeline";
import { autoSendDraft } from "@/lib/autopilot/auto-send";
import {
  evaluateAgentGates,
  needsDailyReset,
  startOfDay,
} from "@/lib/autopilot/agent-gates";
import { judgeRetrievalQuality } from "@/lib/autopilot/gates/judge-retrieval";
import { validateDraft } from "@/lib/autopilot/gates/validate-draft";
import { resolveGateModel } from "@/lib/autopilot/pipeline";
import { recordLLMError, clearLLMError } from "@/lib/rag/llm-errors";
import { logUsage } from "@/lib/usage/log";

/**
 * Skill-driven draft generation pipeline.
 *
 * Orchestrates the agent pipeline (triage agent → draft phase) and
 * persists results to drafts + autopilot_evaluations. Auto-send requires the
 * agent's verdict plus separate checks of the retrieved context and the
 * finished draft (see autopilot/agent-gates.ts).
 *
 * Only invoked when the org's preferredModel is Anthropic (see the
 * router in generate-draft.ts).
 */
export async function generateDraftAgent(
  conversationId: string,
  {
    isRegeneration,
    allowAutoSend,
    userId,
  }: { isRegeneration: boolean; allowAutoSend: boolean; userId?: string }
): Promise<"drafted" | "escalated"> {
  const conversation = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .then((r) => r[0]);

  if (!conversation) throw new Error("Conversation not found");

  const org = await db
    .select({ name: organizations.name, preferredModel: organizations.preferredModel })
    .from(organizations)
    .where(eq(organizations.id, conversation.orgId))
    .then((r) => r[0]);

  const allMessages = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt));

  if (allMessages.length === 0) throw new Error("No messages in conversation");

  const latestMessage = allMessages[allMessages.length - 1];
  const priorMessages = allMessages.slice(0, -1);

  const conversationHistory: { role: "customer" | "agent"; content: string }[] = [];
  for (const msg of priorMessages) {
    if (msg.bodyText) {
      conversationHistory.push({
        role: msg.direction === "inbound" ? "customer" : "agent",
        content: msg.bodyText,
      });
    }
  }

  const companyName = org?.name ?? "Our Company";
  const customerMessage = latestMessage.bodyText ?? conversation.subject ?? "";
  // Use the org's selected Anthropic model. The router upstream guarantees
  // this is an Anthropic-provider model; if preferredModel is unset, the
  // router defaulted to Haiku and routed here.
  const model = org?.preferredModel ?? DEFAULT_AGENT_MODEL;

  // Run the agent pipeline (triage → draft with citations)
  let result;
  try {
    result = await runAgentPipeline({
      orgId: conversation.orgId,
      conversationId,
      companyName,
      customerMessage,
      customerEmail: conversation.customerEmail,
      customerName: conversation.customerName,
      conversationHistory,
      autopilotDisabled: conversation.autopilotDisabled,
      model,
      userId,
    });
    await clearLLMError(conversation.orgId);
  } catch (error) {
    const classified = await recordLLMError(conversation.orgId, error);
    console.error(`Agent pipeline failed (${classified.type}):`, error);
    throw error;
  }

  // Telemetry
  await logUsage({
    orgId: conversation.orgId,
    callType: "classification",
    model: result.model,
    ...result.analysisUsage,
  });

  if (result.draft) {
    await logUsage({
      orgId: conversation.orgId,
      callType: "draft",
      model: result.draft.model,
      inputTokens: result.draft.inputTokens,
      outputTokens: result.draft.outputTokens,
      cacheReadTokens: result.draft.cacheReadTokens,
      cacheWriteTokens: result.draft.cacheWriteTokens,
    });
  }

  // Persist draft (escalated tickets skip drafting — agent doesn't produce one)
  let draftId: string | null = null;
  if (result.draft) {
    const insertedDraft = await db
      .insert(drafts)
      .values({
        conversationId,
        orgId: conversation.orgId,
        draftContent: result.draft.text,
        modelUsed: result.draft.model,
        chunksUsed: result.chunks.map((c) => ({
          id: c.id,
          content: c.content,
          similarity: c.similarity,
          source_url: c.source_url,
        })),
        citationsMetadata: result.draft.citationBlocks ?? null,
        customerContext: result.customerContext ?? null,
        classificationResult: result.analysis
          ? {
              category: result.analysis.category,
              autopilotTopicId: result.analysis.autopilotTopicId,
              autopilotConfidence: result.analysis.autopilotConfidence,
              autopilotReasoning: result.analysis.autopilotReasoning,
              escalationFlag: result.analysis.escalationFlag,
              escalationReason: result.analysis.escalationReason,
              draftInstructions: result.analysis.draftInstructions,
            }
          : null,
        // Promoted out of classification_result for indexable queries.
        category: result.analysis?.category ?? null,
        isRegeneration,
      })
      .returning({ id: drafts.id })
      .then((r) => r[0]);

    if (!insertedDraft) throw new Error("Failed to insert draft");
    draftId = insertedDraft.id;
  }

  // Run the autopilot gates and persist the evaluation row
  if (result.analysis) {
    const { matchedTopic } = result;
    const draftText = result.draft?.text ?? "";
    const gateModel = await resolveGateModel(conversation.orgId);
    const gateInput = {
      customerMessage,
      chunks: result.chunks,
      customerContext: result.customerContext,
      conversationHistory,
      model: gateModel,
      orgId: conversation.orgId,
    };

    const gate = await evaluateAgentGates({
      analysis: result.analysis,
      matchedTopic,
      allowAutoSend,
      hasDraft: draftText.trim().length > 0,
      checkRetrieval: () => judgeRetrievalQuality(gateInput),
      checkDraft: () => validateDraft({ ...gateInput, draftContent: draftText }),
    });

    // Start a new day's count before sending, so the limit applies to it
    if (gate.outcome === "auto_sent" && matchedTopic && needsDailyReset(matchedTopic)) {
      const now = new Date();
      await db
        .update(autopilotTopics)
        .set({ dailySendsToday: 0, dailySendsResetAt: now })
        .where(
          and(
            eq(autopilotTopics.id, matchedTopic.id),
            lt(autopilotTopics.dailySendsResetAt, startOfDay(now))
          )
        );
    }

    const evaluation = await db
      .insert(autopilotEvaluations)
      .values({
        orgId: conversation.orgId,
        conversationId,
        draftId,
        // Gate 1 — autopilot topic match from the agent verdict
        gate1Passed: gate.gate1Passed,
        gate1TopicId: matchedTopic?.id ?? null,
        gate1TopicName: matchedTopic?.name ?? null,
        gate1Confidence:
          result.analysis.autopilotConfidence != null
            ? String(result.analysis.autopilotConfidence)
            : null,
        gate1Reasoning: result.analysis.autopilotReasoning,
        // Gate 2 — was the retrieved context enough to answer?
        gate2Passed: gate.gate2?.passed ?? null,
        gate2Confidence: gate.gate2 ? String(gate.gate2.confidence) : null,
        gate2Reasoning: gate.gate2?.reasoning ?? null,
        // Gate 3 — escalation flag (escape hatch equivalent)
        gate3Passed: gate.gate3Passed,
        gate3NeedsHumanReason: result.analysis.escalationReason,
        // Gate 4 — is the finished draft safe to send?
        gate4Passed: gate.gate4?.passed ?? null,
        gate4Confidence: gate.gate4 ? String(gate.gate4.confidence) : null,
        gate4Checks: gate.gate4?.checks ?? null,
        gate4Reasoning: gate.gate4?.reasoning ?? null,
        // Outcome
        allGatesPassed: gate.allPassed,
        outcome: gate.outcome,
        failureGate: gate.failureGate,
        gateModel: gate.gate2 ? gateModel : result.model,
        generationModel: result.draft?.model ?? null,
      })
      .returning({ id: autopilotEvaluations.id })
      .then((r) => r[0]);

    if (draftId && evaluation) {
      await db
        .update(drafts)
        .set({
          autopilotEvaluationId: evaluation.id,
          sentByAutopilot: gate.outcome === "auto_sent",
        })
        .where(eq(drafts.id, draftId));
    }

    // Auto-send if the gate said yes
    if (
      gate.outcome === "auto_sent" &&
      matchedTopic &&
      draftId &&
      result.draft
    ) {
      await autoSendDraft({
        conversationId,
        draftId,
        draftContent: result.draft.text,
        orgId: conversation.orgId,
        topicId: matchedTopic.id,
      });
    }
  }

  return result.draft ? "drafted" : "escalated";
}
