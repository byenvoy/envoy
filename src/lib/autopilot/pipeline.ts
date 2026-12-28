import { db } from "@/lib/db";
import { autopilotTopics, autopilotEvaluations, organizations } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { isCloud } from "@/lib/config";
import { judgeRetrievalQuality } from "./gates/judge-retrieval";
import { validateDraft } from "./gates/validate-draft";
import type {
  AutopilotPipelineParams,
  AutopilotPipelineResult,
  TopicClassificationResult,
  RetrievalJudgmentResult,
  ValidationResult,
} from "./types";
import type { AutopilotTopicRow, AutopilotOutcome } from "./types";

// Match NEEDS_HUMAN_REVIEW flag — tolerant of markdown formatting, extra whitespace
const NEEDS_HUMAN_REVIEW_PATTERN = /\*{0,2}NEEDS_HUMAN_REVIEW\*{0,2}:\s*(.+)$/m;

/** Compute cosine similarity between two vectors. */
function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Model for the gate checks.
 * Cloud: use Haiku for consistent eval quality (platform pays).
 * Self-hosted: use the org's preferred model (they provide their own keys).
 */
export async function resolveGateModel(orgId: string): Promise<string> {
  const fallback = "claude-haiku-4-5-20251001";
  if (isCloud()) return fallback;

  const org = await db
    .select({ preferredModel: organizations.preferredModel })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .then((r) => r[0]);
  return org?.preferredModel ?? fallback;
}

/**
 * Run the four-gate autopilot pipeline on a generated draft.
 * Returns the evaluation result and whether to auto-send.
 */
export async function runAutopilotPipeline(
  params: AutopilotPipelineParams
): Promise<AutopilotPipelineResult | null> {
  const {
    orgId,
    conversationId,
    draftId,
    customerMessage,
    conversationHistory,
    draftContent,
    messageEmbedding,
    chunks,
    customerContext,
    gate1Result: precomputedGate1,
    activeTopics: precomputedTopics,
  } = params;

  // Gate 1 was already run in generate-draft.ts before draft generation.
  // If no result or no active topics were passed, nothing to evaluate.
  if (!precomputedGate1 || !precomputedTopics || precomputedTopics.length === 0) return null;

  const activeTopics = precomputedTopics;

  const gateModel = await resolveGateModel(orgId);

  // Track gate results for the evaluation row
  let gate1Result: TopicClassificationResult = precomputedGate1;
  let gate2Result: RetrievalJudgmentResult | null = null;
  let gate3Passed: boolean | null = null;
  let gate3Reason: string | null = null;
  let gate4Result: ValidationResult | null = null;
  let failureGate: number | null = null;
  let matchedTopic: AutopilotTopicRow | null = null;

  // Compute embedding similarity for logging (using the embedding from the vector search)
  if (messageEmbedding && gate1Result.topicId) {
    const topic = activeTopics.find((t) => t.id === gate1Result.topicId);
    if (topic?.embedding) {
      gate1Result = {
        ...gate1Result,
        embeddingSimilarity: cosineSimilarity(messageEmbedding, topic.embedding),
      };
    }
  }

  if (!gate1Result.passed) {
    failureGate = 1;
    return await insertEvaluation({
      orgId, conversationId, draftId, failureGate,
      gate1Result, gate2Result, gate3Passed, gate3Reason, gate4Result,
      outcome: "human_queue", allGatesPassed: false,
      gateModel, generationModel: params.model ?? null,
    });
  }

  matchedTopic = activeTopics.find((t) => t.id === gate1Result!.topicId) ?? null;

  // --- Gate 2: Retrieval Quality ---
  gate2Result = await judgeRetrievalQuality({
    customerMessage,
    chunks,
    customerContext,
    conversationHistory,
    model: gateModel,
    orgId,
  });

  if (!gate2Result.passed) {
    failureGate = 2;
    return await insertEvaluation({
      orgId, conversationId, draftId, failureGate,
      gate1Result, gate2Result, gate3Passed, gate3Reason, gate4Result,
      outcome: "human_queue", allGatesPassed: false,
      gateModel, generationModel: params.model ?? null,
    });
  }

  // --- Gate 3: Generation Escape Hatch ---
  const humanReviewMatch = draftContent.match(NEEDS_HUMAN_REVIEW_PATTERN);
  gate3Passed = !humanReviewMatch;
  gate3Reason = humanReviewMatch ? humanReviewMatch[1] : null;

  if (!gate3Passed) {
    failureGate = 3;
    return await insertEvaluation({
      orgId, conversationId, draftId, failureGate,
      gate1Result, gate2Result, gate3Passed, gate3Reason, gate4Result,
      outcome: "human_queue", allGatesPassed: false,
      gateModel, generationModel: params.model ?? null,
    });
  }

  // --- Gate 4: Post-Generation Validation ---
  gate4Result = await validateDraft({
    customerMessage,
    draftContent,
    chunks,
    customerContext,
    conversationHistory,
    model: gateModel,
    orgId,
  });

  if (!gate4Result.passed) {
    failureGate = 4;
    return await insertEvaluation({
      orgId, conversationId, draftId, failureGate,
      gate1Result, gate2Result, gate3Passed, gate3Reason, gate4Result,
      outcome: "human_queue", allGatesPassed: false,
      gateModel, generationModel: params.model ?? null,
    });
  }

  // --- All gates passed ---

  // Check daily send limit (only matters for auto mode)
  const topicMode = matchedTopic?.mode ?? "shadow";
  let outcome: AutopilotOutcome;

  if (topicMode === "auto" && params.allowAutoSend) {
    // Reset daily count if needed
    if (matchedTopic && new Date(matchedTopic.dailySendsResetAt) < startOfToday()) {
      await db
        .update(autopilotTopics)
        .set({ dailySendsToday: 0, dailySendsResetAt: new Date() })
        .where(eq(autopilotTopics.id, matchedTopic.id));
      matchedTopic.dailySendsToday = 0;
    }

    if (matchedTopic && matchedTopic.dailySendsToday >= matchedTopic.dailySendLimit) {
      // Limit exceeded — treat as shadow
      outcome = "shadow_tagged";
    } else {
      outcome = "auto_sent";
    }
  } else {
    outcome = "shadow_tagged";
  }

  return await insertEvaluation({
    orgId, conversationId, draftId, failureGate: null,
    gate1Result, gate2Result, gate3Passed, gate3Reason, gate4Result,
    outcome, allGatesPassed: true,
    gateModel, generationModel: params.model ?? null,
  });
}

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

interface InsertEvaluationParams {
  orgId: string;
  conversationId: string;
  draftId: string;
  failureGate: number | null;
  gate1Result: TopicClassificationResult | null;
  gate2Result: RetrievalJudgmentResult | null;
  gate3Passed: boolean | null;
  gate3Reason: string | null;
  gate4Result: ValidationResult | null;
  outcome: AutopilotOutcome;
  allGatesPassed: boolean;
  gateModel: string;
  generationModel: string | null;
}

async function insertEvaluation(
  p: InsertEvaluationParams
): Promise<AutopilotPipelineResult> {
  const evaluation = await db
    .insert(autopilotEvaluations)
    .values({
      orgId: p.orgId,
      conversationId: p.conversationId,
      draftId: p.draftId,
      gate1Passed: p.gate1Result?.passed ?? null,
      gate1TopicId: p.gate1Result?.topicId ?? null,
      gate1TopicName: p.gate1Result?.topicName ?? null,
      gate1Confidence: p.gate1Result?.confidence != null ? String(p.gate1Result.confidence) : null,
      gate1EmbeddingSimilarity: p.gate1Result?.embeddingSimilarity != null ? String(p.gate1Result.embeddingSimilarity) : null,
      gate1Reasoning: p.gate1Result?.reasoning ?? null,
      gate2Passed: p.gate2Result?.passed ?? null,
      gate2Confidence: p.gate2Result?.confidence != null ? String(p.gate2Result.confidence) : null,
      gate2Reasoning: p.gate2Result?.reasoning ?? null,
      gate3Passed: p.gate3Passed,
      gate3NeedsHumanReason: p.gate3Reason,
      gate4Passed: p.gate4Result?.passed ?? null,
      gate4Confidence: p.gate4Result?.confidence != null ? String(p.gate4Result.confidence) : null,
      gate4Checks: p.gate4Result?.checks ?? null,
      gate4Reasoning: p.gate4Result?.reasoning ?? null,
      allGatesPassed: p.allGatesPassed,
      outcome: p.outcome,
      failureGate: p.failureGate,
      gateModel: p.gateModel,
      generationModel: p.generationModel,
    })
    .returning({ id: autopilotEvaluations.id })
    .then((r) => r[0]);

  if (!evaluation) {
    console.error("Failed to insert autopilot evaluation");
    // Return a safe fallback — route to human queue
    return {
      shouldAutoSend: false,
      isShadow: false,
      evaluationId: "",
      failureGate: p.failureGate,
      outcome: "human_queue",
      topicMatch: null,
    };
  }

  return {
    shouldAutoSend: p.outcome === "auto_sent",
    isShadow: p.outcome === "shadow_tagged",
    evaluationId: evaluation.id,
    failureGate: p.failureGate,
    outcome: p.outcome,
    topicMatch: p.gate1Result?.topicId
      ? {
          id: p.gate1Result.topicId,
          name: p.gate1Result.topicName ?? "",
          confidence: p.gate1Result.confidence,
        }
      : null,
  };
}
