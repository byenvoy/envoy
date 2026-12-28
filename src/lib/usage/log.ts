import { db } from "@/lib/db";
import { usageLogs } from "@/lib/db/schema";
import { SUPPORTED_MODELS } from "@/lib/rag/llm";
import type { UsageCallType } from "@/lib/types/database";

export async function logUsage({
  orgId,
  draftId,
  callType,
  model,
  inputTokens,
  outputTokens,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
}: {
  orgId: string;
  draftId?: string;
  callType: UsageCallType;
  model: string;
  /** All input tokens, including cached ones. */
  inputTokens: number;
  outputTokens: number;
  /** Anthropic prompt cache: reads cost 0.1x the input price, writes 1.25x. */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}): Promise<void> {
  const config = SUPPORTED_MODELS[model];
  const costPer1kInput = config?.costPer1kInput ?? 0;
  const costPer1kOutput = config?.costPer1kOutput ?? 0;
  const billedInputTokens =
    inputTokens - 0.9 * cacheReadTokens + 0.25 * cacheWriteTokens;
  const estimatedCost =
    (billedInputTokens / 1000) * costPer1kInput +
    (outputTokens / 1000) * costPer1kOutput;

  try {
    await db.insert(usageLogs).values({
      orgId,
      draftId: draftId ?? null,
      callType,
      model,
      inputTokens,
      outputTokens,
      estimatedCostUsd: String(estimatedCost),
    });
  } catch (error) {
    console.error("Failed to log usage:", error);
  }
}
