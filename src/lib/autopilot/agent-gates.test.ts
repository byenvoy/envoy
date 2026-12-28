import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateAgentGates } from "./agent-gates";
import type { AutopilotTopicRow, RetrievalJudgmentResult, ValidationResult } from "./types";

const now = new Date(2026, 5, 15, 12);
const yesterday = new Date(2026, 5, 14, 12);

const topic = (overrides: Partial<AutopilotTopicRow> = {}) =>
  ({
    id: "t1",
    mode: "auto",
    confidenceThreshold: "0.9",
    dailySendLimit: 10,
    dailySendsToday: 0,
    dailySendsResetAt: now,
    ...overrides,
  }) as AutopilotTopicRow;

const check = { pass: true, note: "" };
const retrieval = (passed: boolean): RetrievalJudgmentResult => ({
  passed,
  confidence: passed ? 1 : 0,
  reasoning: "",
});
const validation = (passed: boolean): ValidationResult => ({
  ...retrieval(passed),
  checks: { responsiveness: check, accuracy: check, scope: check, completeness: check },
});

async function run({
  confidence = 0.95 as number | null,
  escalate = false,
  matchedTopic = topic() as AutopilotTopicRow | null,
  hasDraft = true,
  allowAutoSend = true,
  retrievalOk = true,
  draftOk = true,
} = {}) {
  const calls: string[] = [];
  const result = await evaluateAgentGates({
    analysis: { autopilotConfidence: confidence, escalationFlag: escalate },
    matchedTopic,
    hasDraft,
    allowAutoSend,
    now,
    checkRetrieval: async () => (calls.push("retrieval"), retrieval(retrievalOk)),
    checkDraft: async () => (calls.push("draft"), validation(draftOk)),
  });
  return { ...result, calls: calls.join() };
}

test("sends only when both checks pass", async () => {
  const sent = await run();
  assert.equal(sent.outcome, "auto_sent");
  assert.equal(sent.allPassed, true);
  assert.equal(sent.calls, "retrieval,draft");

  const badContext = await run({ retrievalOk: false });
  assert.equal(badContext.outcome, "human_queue");
  assert.equal(badContext.failureGate, 2);
  assert.equal(badContext.gate4, null);
  assert.equal(badContext.calls, "retrieval");

  const badDraft = await run({ draftOk: false });
  assert.equal(badDraft.outcome, "human_queue");
  assert.equal(badDraft.failureGate, 4);
  assert.equal(badDraft.gate4?.passed, false);
});

test("skips the checks when the ticket can't be sent anyway", async () => {
  for (const [input, gate] of [
    [{ escalate: true }, 3],
    [{ matchedTopic: null }, 1],
    [{ confidence: 0.89 }, 1],
    [{ confidence: null }, 1],
    [{ confidence: NaN }, 1],
    [{ hasDraft: false }, 4],
  ] as const) {
    const result = await run(input);
    assert.equal(result.outcome, "human_queue", JSON.stringify(input));
    assert.equal(result.failureGate, gate, JSON.stringify(input));
    assert.equal(result.calls, "", JSON.stringify(input));
  }
});

test("shadow topics run the checks but never send", async () => {
  const matchedTopic = topic({ mode: "shadow" });
  assert.equal((await run({ matchedTopic })).outcome, "shadow_tagged");
  assert.equal((await run({ matchedTopic, draftOk: false })).outcome, "human_queue");
});

test("never sends when a person must review the draft", async () => {
  const result = await run({ allowAutoSend: false });
  assert.equal(result.allPassed, true);
  assert.equal(result.outcome, "shadow_tagged");
});

test("respects the daily send limit", async () => {
  const at = (dailySendsToday: number, dailySendsResetAt: Date) =>
    run({ matchedTopic: topic({ dailySendsToday, dailySendsResetAt }) });
  assert.equal((await at(9, now)).outcome, "auto_sent");
  assert.equal((await at(10, now)).outcome, "shadow_tagged");
  assert.equal((await at(10, yesterday)).outcome, "auto_sent");
});
