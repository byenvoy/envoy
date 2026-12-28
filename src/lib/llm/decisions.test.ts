import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { callDecisionApi, DECISION_APIS, type DecisionRequest } from "./decisions";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const request: DecisionRequest = {
  callType: "classification",
  state: "Where is my order?",
  yesNo: { topic_0: "Is it about an order?" },
  choices: { category: { instructions: "Which?", options: { order: "Orders", other: "Else" } } },
};
const expected = {
  yesNo: { topic_0: 0.9 },
  choices: { category: { choice: "order", probabilities: { order: 0.8, other: 0.2 } } },
  inputTokens: 12,
};

const keyed = {
  topic_0: { type: "noul", noul: 0.9 },
  category: { type: "choice", choice: "order", probabilities: { order: 0.8, other: 0.2 } },
};
const replies: Record<string, unknown> = {
  BASETEN_API_KEY: { answers: keyed, usage: { input_tokens: 12 } },
  GOOGLE_AI_KEY: { answers: keyed, usage: { total_input_tokens: 12 } },
  OPENAI_API_KEY: {
    answers: [
      { type: "predicate", name: "topic_0", probability: 0.9 },
      {
        type: "choice",
        name: "category",
        choice: "order",
        probabilities: [
          { value: "order", probability: 0.8 },
          { value: "other", probability: 0.2 },
        ],
      },
    ],
    usage: { input_tokens: 12 },
  },
};

function respond(...responses: [status: number, body: unknown][]) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  globalThis.fetch = async (url, init) => {
    const [status, body] = responses[sent.length];
    sent.push({ url: String(url), headers: init?.headers as Record<string, string> });
    return Response.json(body, { status });
  };
  return sent;
}

test("every provider's answers come out the same", async () => {
  for (const [key, api] of Object.entries(DECISION_APIS)) {
    const sent = respond([200, replies[key]]);
    assert.deepEqual(await callDecisionApi(api, "secret", request), expected, key);
    assert.match(Object.values(sent[0].headers).join(), /secret/);
  }
});

test("retries an outage once, but not a rejected request", async () => {
  const api = DECISION_APIS.BASETEN_API_KEY;
  assert.equal(respond([503, {}], [200, replies.BASETEN_API_KEY]).length, 0);
  assert.deepEqual(await callDecisionApi(api, "k", request), expected);

  const sent = respond([403, { error: "no access" }], [200, replies.BASETEN_API_KEY]);
  await assert.rejects(callDecisionApi(api, "k", request), /403.*no access/);
  assert.equal(sent.length, 1);
});

test("missing, invented or refused answers are errors", async () => {
  const api = DECISION_APIS.BASETEN_API_KEY;
  respond([200, { answers: { category: keyed.category } }]);
  await assert.rejects(callDecisionApi(api, "k", request), /topic_0/);

  respond([200, { answers: { ...keyed, category: { ...keyed.category, choice: "nope" } } }]);
  await assert.rejects(callDecisionApi(api, "k", request), /category/);

  respond([200, { answers: [{ type: "refusal", name: "topic_0" }] }]);
  await assert.rejects(callDecisionApi(DECISION_APIS.OPENAI_API_KEY, "k", request));
});
