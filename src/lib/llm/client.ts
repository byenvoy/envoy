import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { PostHogAnthropic } from "@posthog/ai/anthropic";
import { z } from "zod";
import { getOrgApiKey } from "@/lib/api-keys";
import { getPostHogClient, isPostHogEnabled } from "@/lib/posthog-server";
import { logUsage } from "@/lib/usage/log";
import type { UsageCallType } from "@/lib/types/database";
import { getModelConfig } from "./models";

// Reasoning models spend part of this on thinking before they answer.
const MAX_OUTPUT_TOKENS = 8000;

/**
 * The model answered, but with nothing we can use: a refusal, a cut-off
 * reply or malformed JSON. API failures (bad key, outage) are other errors.
 */
export class UnusableResponseError extends Error {}

export interface LLMRequest {
  callType: UsageCallType;
  system: string;
  user: string;
}

export interface LLM {
  model: string;
  text(request: LLMRequest): Promise<string>;
  /** Ask for JSON matching `schema`. Make fields nullable, not optional. */
  json<T extends z.ZodType>(request: LLMRequest, schema: T): Promise<z.infer<T>>;
}

interface Completion {
  text: string;
  /** All input tokens, including cached ones. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Set when the text should not be used. */
  problem?: string;
}

type JsonSchema = Record<string, unknown>;
type Complete = (request: LLMRequest, schema?: JsonSchema) => Promise<Completion>;

export interface LLMContext {
  orgId: string;
  conversationId?: string;
  userId?: string;
}

/** An LLM for one organization, using that organization's own API key. */
export async function createLLM(model: string, context: LLMContext): Promise<LLM> {
  const config = getModelConfig(model);
  if (!config) throw new Error(`Unsupported model: ${model}`);

  const apiKey = await getOrgApiKey(context.orgId, config.envKey, {
    allowEnvFallback: false,
  });
  if (!apiKey) throw new Error(`Missing API key for ${config.label} (${config.envKey})`);

  const complete =
    config.provider === "anthropic"
      ? anthropic(model, apiKey, context)
      : openaiCompatible(model, apiKey, config.baseUrl);

  return createLLMFrom(model, async (request, schema) => {
    const completion = await complete(request, schema);
    await logUsage({ orgId: context.orgId, callType: request.callType, model, ...completion });
    return completion;
  });
}

/** Adds parsing and one retry for unusable answers. Exported for tests. */
export function createLLMFrom(model: string, complete: Complete): LLM {
  async function attempt<T>(
    request: LLMRequest,
    schema: JsonSchema | undefined,
    parse: (text: string) => T
  ): Promise<T> {
    for (let tries = 1; ; tries++) {
      const { text, problem } = await complete(request, schema);
      try {
        if (problem) throw new UnusableResponseError(problem);
        if (!text.trim()) throw new UnusableResponseError("Empty response");
        return parse(text);
      } catch (error) {
        if (!(error instanceof UnusableResponseError) || tries === 2) throw error;
        console.warn(`${request.callType} (${model}): ${error.message}; trying again`);
      }
    }
  }

  return {
    model,
    text: (request) => attempt(request, undefined, (text) => text.trim()),
    json: (request, schema) =>
      attempt(request, toJsonSchema(schema), (text) => parseJson(text, schema)),
  };
}

function toJsonSchema(schema: z.ZodType): JsonSchema {
  const jsonSchema: JsonSchema = z.toJSONSchema(schema);
  delete jsonSchema.$schema;
  return jsonSchema;
}

function parseJson<T extends z.ZodType>(text: string, schema: T): z.infer<T> {
  // Some models wrap JSON in a code fence even when asked not to
  const body = text.trim().replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, "");
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new UnusableResponseError("Response was not valid JSON");
  }
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new UnusableResponseError(`Response didn't match: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}

function anthropic(model: string, apiKey: string, context: LLMContext): Complete {
  const traced = isPostHogEnabled();
  // PostHog's client bundles its own copy of the SDK types; at runtime they match
  const client = traced
    ? (new PostHogAnthropic({ apiKey, posthog: getPostHogClient() }) as unknown as Anthropic)
    : new Anthropic({ apiKey });
  const trace = traced
    ? {
        posthogDistinctId: context.userId ?? "system-agent",
        posthogGroups: { organization: context.orgId },
        posthogProperties: { conversation_id: context.conversationId },
        posthogTraceId: context.conversationId,
      }
    : {};

  return async ({ system, user }, schema) => {
    const response = await client.messages.create({
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: user }],
      output_config: {
        effort: "medium",
        ...(schema ? { format: { type: "json_schema", schema } } : {}),
      },
      ...trace,
    });

    const { usage, stop_reason } = response;
    const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
    const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
    return {
      // Thinking blocks can come first, so pick by type
      text: response.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
      inputTokens: usage.input_tokens + cacheReadTokens + cacheWriteTokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens,
      cacheWriteTokens,
      problem: stop_reason === "end_turn" ? undefined : `Stopped early (${stop_reason})`,
    };
  };
}

function openaiCompatible(model: string, apiKey: string, baseURL?: string): Complete {
  const client = new OpenAI({ apiKey, baseURL });
  // OpenAI's own reasoning models reject max_tokens; other hosts may not know
  // the newer name.
  const limit = baseURL?.startsWith("https://api.openai.com/")
    ? { max_completion_tokens: MAX_OUTPUT_TOKENS }
    : { max_tokens: MAX_OUTPUT_TOKENS };

  return async ({ system, user }, schema) => {
    const params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
      model,
      ...limit,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    };

    let response: OpenAI.Chat.ChatCompletion;
    if (schema) {
      try {
        response = await client.chat.completions.create({
          ...params,
          response_format: {
            type: "json_schema",
            json_schema: { name: "response", strict: true, schema },
          },
        });
      } catch (error) {
        // Not every open model supports schemas. The prompt also describes the
        // format, and the answer is validated either way.
        if (!(error instanceof OpenAI.BadRequestError)) throw error;
        response = await client.chat.completions.create(params);
      }
    } else {
      response = await client.chat.completions.create(params);
    }

    const choice = response.choices[0];
    let problem: string | undefined;
    if (choice?.message.refusal) problem = "Refused";
    else if (choice?.finish_reason !== "stop") problem = `Stopped early (${choice?.finish_reason})`;
    return {
      text: choice?.message.content ?? "",
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0,
      problem,
    };
  };
}
