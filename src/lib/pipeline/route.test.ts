import assert from "node:assert/strict";
import test from "node:test";
import { routeDraft } from "./route";
import type { CheckResult, TopicRow, Triage } from "./types";

const now = new Date("2026-06-10T12:00:00");
const topic = (over: Partial<TopicRow> = {}) =>
  ({
    id: "t1", name: "Orders", mode: "auto", confidenceThreshold: "0.95",
    dailySendLimit: 10, dailySendsToday: 0, dailySendsResetAt: now, ...over,
  }) as TopicRow;
const triage = (over: Partial<Triage> = {}): Triage => ({
  category: "order_status", escalationReason: null, topic: topic(), topicConfidence: 0.97,
  topicReasoning: null, decisions: null, searches: [], draftInstructions: "", ...over,
});
const pass = { pass: true, note: "" };
const check = (over: Partial<CheckResult> = {}): CheckResult => ({
  sufficient: pass,
  draft: { responsiveness: pass, accuracy: pass, scope: pass, completeness: pass },
  confidence: 0.95, reasoning: "", ...over,
});
const route = (over: Partial<Parameters<typeof routeDraft>[0]> = {}) => {
  const r = routeDraft({ triage: triage(), check: check(), allowAutoSend: true, now, ...over });
  return [r.outcome, r.failureGate];
};

test("sends only when everything passes", () => {
  assert.deepEqual(route(), ["auto_sent", null]);
});

test("each failed gate sends the ticket to a person", () => {
  const fail = { pass: false, note: "" };
  assert.deepEqual(route({ triage: triage({ escalationReason: "Lawyer" }) }), ["human_queue", 3]);
  assert.deepEqual(route({ triage: triage({ topic: null, topicConfidence: null }) }), ["human_queue", 1]);
  assert.deepEqual(route({ triage: triage({ topicConfidence: 0.94 }) }), ["human_queue", 1]);
  assert.deepEqual(route({ check: null }), ["human_queue", 4]);
  assert.deepEqual(route({ check: check({ sufficient: fail }) }), ["human_queue", 2]);
  assert.deepEqual(route({ check: check({ confidence: 0.8 }) }), ["human_queue", 4]);
  for (const name of ["responsiveness", "accuracy", "scope", "completeness"] as const) {
    const draft = { ...check().draft, [name]: fail };
    assert.deepEqual(route({ check: check({ draft }) }), ["human_queue", 4], name);
  }
});

test("a passing draft still waits when sending isn't allowed", () => {
  assert.deepEqual(route({ allowAutoSend: false }), ["shadow_tagged", null]);
  assert.deepEqual(route({ triage: triage({ topic: topic({ mode: "shadow" }) }) }), ["shadow_tagged", null]);
});

test("the daily limit applies per day", () => {
  const full = { dailySendsToday: 10 };
  assert.deepEqual(route({ triage: triage({ topic: topic(full) }) }), ["shadow_tagged", null]);
  const yesterday = new Date("2026-06-09T23:00:00");
  assert.deepEqual(route({ triage: triage({ topic: topic({ ...full, dailySendsResetAt: yesterday }) }) }), ["auto_sent", null]);
});
