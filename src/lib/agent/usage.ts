import type Anthropic from "@anthropic-ai/sdk";
import type { AgentUsage } from "./types";

/** Anthropic reports cached tokens separately from `input_tokens`. */
export function countTokens(usage: Anthropic.Messages.Usage): AgentUsage {
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: usage.input_tokens + cacheReadTokens + cacheWriteTokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}
