import assert from "node:assert/strict";
import test from "node:test";
import { judgeReadiness, type CalibrationResults } from "./readiness";

const judge = (over: Partial<CalibrationResults> = {}) =>
  judgeReadiness({
    matched: 60, wouldSend: 50, unchanged: 40, edited: 6, discarded: 4, avgWordsEdited: 3, ...over,
  });

test("ready when every rule is met, including exactly at the limits", () => {
  assert.deepEqual(judge().missing, []);
  assert.equal(judge({ matched: 100, wouldSend: 80, unchanged: 35, edited: 10, discarded: 5 }).ready, true);
});

test("each rule holds a topic back", () => {
  assert.deepEqual(judge({ unchanged: 39 }).missing, ["49 of 50 replies reviewed"]);
  assert.match(judge({ matched: 63 }).missing[0], /^79% pass every check/);
  assert.match(judge({ unchanged: 34, edited: 12, discarded: 4 }).missing[0], /^68% sent unchanged/);
  assert.match(judge({ unchanged: 44, edited: 0, discarded: 6 }).missing[0], /^12% thrown away/);
});

test("a topic with no tickets is not ready", () => {
  const none = judge({ matched: 0, wouldSend: 0, unchanged: 0, edited: 0, discarded: 0 });
  assert.deepEqual(none.missing, ["0 of 50 replies reviewed"]);
});
