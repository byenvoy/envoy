import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { createLLMFrom, UnusableResponseError } from "./client";
import { getModelConfig } from "./models";

const request = { callType: "draft" as const, system: "s", user: "u" };
const schema = z.object({ ok: z.boolean() });

/** An LLM that gives these answers in turn. */
function answers(...replies: (string | { problem: string } | Error)[]) {
  let calls = 0;
  const llm = createLLMFrom("test", async () => {
    const reply = replies[calls++];
    if (reply instanceof Error) throw reply;
    const base = { inputTokens: 1, outputTokens: 1 };
    return typeof reply === "string" ? { ...base, text: reply } : { ...base, text: "partial", ...reply };
  });
  return { llm, calls: () => calls };
}

test("reads JSON, with or without a code fence", async () => {
  assert.deepEqual(await answers('{"ok":true}').llm.json(request, schema), { ok: true });
  assert.deepEqual(await answers('```json\n{"ok":true}\n```').llm.json(request, schema), { ok: true });
});

test("tries once more after an unusable answer", async () => {
  for (const bad of ["not json", '{"ok":"yes"}', "", { problem: "Refused" }]) {
    const { llm, calls } = answers(bad, '{"ok":true}');
    assert.deepEqual(await llm.json(request, schema), { ok: true });
    assert.equal(calls(), 2);
  }
});

test("gives up after two unusable answers", async () => {
  const { llm, calls } = answers({ problem: "Stopped early (length)" }, "  ", "fine");
  await assert.rejects(llm.text(request), UnusableResponseError);
  assert.equal(calls(), 2);
});

test("API failures are passed on, not retried", async () => {
  const { llm, calls } = answers(new Error("invalid api key"), "fine");
  await assert.rejects(llm.text(request), /invalid api key/);
  assert.equal(calls(), 1);
});

test("unknown maker/model IDs are Baseten's, anything else is refused", () => {
  assert.equal(getModelConfig("moonshotai/Kimi-K2-Thinking")?.envKey, "BASETEN_API_KEY");
  assert.equal(getModelConfig("claude-haiku-5-5")?.envKey, "ANTHROPIC_API_KEY");
  for (const id of ["nope", "a/b/c", "../x", "constructor", ""]) assert.equal(getModelConfig(id), null, id);
});
