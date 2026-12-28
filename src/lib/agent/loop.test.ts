import assert from "node:assert/strict";
import { test } from "node:test";
import { runAgentLoop } from "./loop";
import type { AgentContext } from "./types";

type Reply = { stop_reason: string; content: unknown[] };
type Request = {
  tool_choice?: { type: string; name: string };
  messages: { role: string; content: unknown }[];
};

const text: Reply = { stop_reason: "end_turn", content: [{ type: "text", text: "Hmm" }] };
const verdict: Reply = {
  stop_reason: "tool_use",
  content: [
    {
      type: "tool_use",
      id: "v",
      name: "submit_analysis",
      input: { category: "returns", escalationFlag: false, draftInstructions: "x" },
    },
  ],
};
const readSkill: Reply = {
  stop_reason: "tool_use",
  content: [{ type: "tool_use", id: "r", name: "read_skill", input: { name: "triage" } }],
};

async function run(reply: (request: Request, call: number) => Reply) {
  const requests: Request[] = [];
  const ctx: AgentContext = {
    orgId: "o",
    conversationId: "c",
    customerEmail: "a@b.c",
    customerName: null,
    retrievedChunks: [],
    customerContext: null,
    analysis: null,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  };
  const client = {
    messages: {
      create: async (request: Request) => {
        requests.push({ ...request, messages: [...request.messages] });
        return {
          ...reply(request, requests.length),
          usage: {
            input_tokens: 10,
            output_tokens: 1,
            cache_read_input_tokens: 100,
            cache_creation_input_tokens: null,
          },
        };
      },
    },
  };
  await runAgentLoop({
    client: client as never,
    model: "m",
    skills: [],
    input: {
      companyName: "Co",
      customerMessage: "hi",
      customerEmail: "a@b.c",
      customerName: null,
      conversationHistory: [],
      activeTopics: [],
    },
    ctx,
    posthogDistinctId: "x",
  });
  return { ctx, requests };
}

test("a normal verdict needs no extra call", async () => {
  const { ctx, requests } = await run(() => verdict);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tool_choice, undefined);
  assert.equal(ctx.analysis?.category, "returns");
});

test("asks once more when the agent stops without a verdict", async () => {
  const cutOff: Reply = { ...readSkill, stop_reason: "max_tokens" };
  for (const first of [text, cutOff]) {
    const { ctx, requests } = await run((_r, call) => (call === 1 ? first : verdict));
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].tool_choice, { type: "tool", name: "submit_analysis" });
    assert.equal(requests[1].messages.at(-1)?.role, "user");
    assert.equal(ctx.analysis?.escalationFlag, false);
  }
});

test("asks once more when the agent uses up its turns", async () => {
  const { ctx, requests } = await run((r) => (r.tool_choice ? verdict : readSkill));
  assert.equal(requests.length, 11);
  assert.equal(ctx.analysis?.category, "returns");
});

test("escalates with a reason if there is still no verdict", async () => {
  for (const last of [text, { ...verdict, stop_reason: "max_tokens" }]) {
    const { ctx, requests } = await run((r) => (r.tool_choice ? last : text));
    assert.equal(requests.length, 2);
    assert.equal(ctx.analysis?.escalationFlag, true);
    assert.match(ctx.analysis?.escalationReason ?? "", /could not finish/);
  }
});

test("counts cached tokens", async () => {
  const { ctx } = await run(() => verdict);
  assert.deepEqual(ctx.usage, {
    inputTokens: 110,
    outputTokens: 1,
    cacheReadTokens: 100,
    cacheWriteTokens: 0,
  });
});
