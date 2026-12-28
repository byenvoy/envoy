import { z } from "zod";
import { getOrgApiKey } from "@/lib/api-keys";
import { logUsage } from "@/lib/usage/log";
import type { UsageCallType } from "@/lib/types/database";
import type { LLMContext } from "./client";
import { BASETEN_URL, getModelConfig } from "./models";

const TIMEOUT_MS = 20_000;

/**
 * Questions about one piece of text. IDs may only contain letters, digits,
 * dashes and underscores (Google's rule).
 */
export interface DecisionRequest {
  callType: UsageCallType;
  /** What the questions are about. */
  state: string;
  /** Question by ID, answered with the probability of yes. */
  yesNo: Record<string, string>;
  /** Pick one option. `options` maps each option to its description. */
  choices: Record<string, { instructions: string; options: Record<string, string> }>;
}

export interface Decisions {
  yesNo: Record<string, number>;
  choices: Record<string, { choice: string; probabilities: Record<string, number> }>;
}

/**
 * A model that only answers fixed questions, with a probability for each
 * answer. Probabilities from different models are not comparable.
 */
export interface Decider {
  model: string;
  decide(request: DecisionRequest): Promise<Decisions>;
}

export interface DecisionApi {
  model: string;
  url: string;
  headers: (apiKey: string) => Record<string, string>;
  body: (model: string, request: DecisionRequest) => unknown;
  parse: (response: unknown) => Decisions & { inputTokens: number };
  costPer1kInput: number;
}

const bearer = (apiKey: string) => ({ authorization: `Bearer ${apiKey}` });
const probability = z.number().min(0).max(1);

// Google and Baseten key questions and answers by ID and call yes/no "noul"
const KeyedAnswers = z.record(
  z.string(),
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("noul"), noul: probability }),
    z.object({
      type: z.literal("choice"),
      choice: z.string(),
      probabilities: z.record(z.string(), probability),
    }),
  ])
);

function keyedQuestions({ yesNo, choices }: DecisionRequest) {
  return Object.fromEntries([
    ...Object.entries(yesNo).map(([id, instructions]) => [id, { type: "noul", instructions }]),
    ...Object.entries(choices).map(([id, { instructions, options }]) => [
      id,
      { type: "choice", instructions, criteria: options },
    ]),
  ]);
}

function fromKeyed(answers: z.infer<typeof KeyedAnswers>): Decisions {
  const result: Decisions = { yesNo: {}, choices: {} };
  for (const [id, answer] of Object.entries(answers)) {
    if (answer.type === "noul") result.yesNo[id] = answer.noul;
    else result.choices[id] = { choice: answer.choice, probabilities: answer.probabilities };
  }
  return result;
}

const BasetenResponse = z.object({
  answers: KeyedAnswers,
  usage: z.object({ input_tokens: z.number().nullish() }).nullish(),
});

const GoogleResponse = z.object({
  answers: KeyedAnswers,
  usage: z.object({ total_input_tokens: z.number().nullish() }).nullish(),
});

// A refusal matches neither shape, so it fails to parse like any bad answer
const OpenAIResponse = z.object({
  answers: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("predicate"), name: z.string(), probability }),
      z.object({
        type: z.literal("choice"),
        name: z.string(),
        choice: z.string(),
        probabilities: z.array(z.object({ value: z.string(), probability })),
      }),
    ])
  ),
  usage: z.object({ input_tokens: z.number().nullish() }).nullish(),
});

/** Which decision model each key gives access to. Anthropic and Mistral have none. */
export const DECISION_APIS: Record<string, DecisionApi> = {
  BASETEN_API_KEY: {
    model: "decision-models/baseten-bison-latest",
    url: `${BASETEN_URL}/systemone`,
    headers: bearer,
    body: (model, request) => ({
      model,
      state: request.state,
      questions: keyedQuestions(request),
    }),
    parse: (response) => {
      const { answers, usage } = BasetenResponse.parse(response);
      return { ...fromKeyed(answers), inputTokens: usage?.input_tokens ?? 0 };
    },
    costPer1kInput: 0.0001,
  },
  GOOGLE_AI_KEY: {
    model: "gemini-decision-2",
    url: "https://generativelanguage.googleapis.com/v1beta/decisions",
    headers: (apiKey) => ({ "x-goog-api-key": apiKey }),
    body: (model, request) => ({
      model,
      input: [{ type: "text", text: request.state }],
      questions: keyedQuestions(request),
    }),
    parse: (response) => {
      const { answers, usage } = GoogleResponse.parse(response);
      return { ...fromKeyed(answers), inputTokens: usage?.total_input_tokens ?? 0 };
    },
    costPer1kInput: 0.0001,
  },
  OPENAI_API_KEY: {
    model: "gpt-6-luna",
    url: "https://api.openai.com/v1/decisions",
    headers: bearer,
    body: (model, { state, yesNo, choices }) => ({
      model,
      input: [{ role: "user", content: [{ type: "input_text", text: state }] }],
      questions: [
        ...Object.entries(yesNo).map(([name, instructions]) => ({
          type: "predicate",
          name,
          instructions,
        })),
        ...Object.entries(choices).map(([name, { instructions, options }]) => ({
          type: "choice",
          name,
          instructions,
          choices: Object.entries(options).map(([value, description]) => ({ value, description })),
        })),
      ],
    }),
    parse: (response) => {
      const { answers, usage } = OpenAIResponse.parse(response);
      const result: Decisions = { yesNo: {}, choices: {} };
      for (const answer of answers) {
        if (answer.type === "predicate") result.yesNo[answer.name] = answer.probability;
        else {
          result.choices[answer.name] = {
            choice: answer.choice,
            probabilities: Object.fromEntries(
              answer.probabilities.map((p) => [p.value, p.probability])
            ),
          };
        }
      }
      return { ...result, inputTokens: usage?.input_tokens ?? 0 };
    },
    costPer1kInput: 0.0001,
  },
};

/**
 * The decision model that goes with an organization's chosen model, on the
 * same API key. Null if that provider doesn't have one.
 */
export async function createDecider(
  model: string,
  { orgId }: LLMContext
): Promise<Decider | null> {
  const envKey = getModelConfig(model)?.envKey;
  const api = envKey && DECISION_APIS[envKey];
  if (!api) return null;
  const apiKey = await getOrgApiKey(orgId, envKey, { allowEnvFallback: false });
  if (!apiKey) return null;

  return {
    model: api.model,
    decide: async (request) => {
      const { inputTokens, ...decisions } = await callDecisionApi(api, apiKey, request);
      await logUsage({
        orgId,
        callType: request.callType,
        model: api.model,
        inputTokens,
        outputTokens: 0,
        price: { costPer1kInput: api.costPer1kInput, costPer1kOutput: 0 },
      });
      return decisions;
    },
  };
}

/** Exported for tests. */
export async function callDecisionApi(
  api: DecisionApi,
  apiKey: string,
  request: DecisionRequest
): Promise<Decisions & { inputTokens: number }> {
  const send = () =>
    fetch(api.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...api.headers(apiKey) },
      body: JSON.stringify(api.body(api.model, request)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  let response = await send();
  if (response.status === 429 || response.status >= 500) response = await send();
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`${api.model} returned ${response.status}: ${detail}`);
  }

  const decisions = api.parse(await response.json());
  for (const id of Object.keys(request.yesNo)) {
    if (decisions.yesNo[id] === undefined) throw new Error(`${api.model} didn't answer "${id}"`);
  }
  for (const [id, { options }] of Object.entries(request.choices)) {
    const choice = decisions.choices[id]?.choice;
    if (choice === undefined || !Object.hasOwn(options, choice)) {
      throw new Error(`${api.model} gave no valid answer for "${id}"`);
    }
  }
  return decisions;
}
