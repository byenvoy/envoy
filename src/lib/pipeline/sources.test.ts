import assert from "node:assert/strict";
import test from "node:test";
import { buildSources, customerFacts, extractCitations, type Source } from "./sources";

const sources: Source[] = [
  { text: "Returns within 30 days.", title: "Returns", url: "https://x.test/returns", documentIndex: 0 },
  { text: "Items must be unworn.", title: "Returns 2", url: "https://x.test/worn", documentIndex: 1 },
  { text: "Order #1042 tracking number: 1Z123", title: "Customer Data", documentIndex: 2 },
];
const cited = (draft: string) => {
  const { text, blocks } = extractCitations(draft, sources);
  return {
    text,
    blocks: blocks?.map((b) => [b.text, b.citations?.map((c) => c.documentIndex) ?? []]) ?? null,
  };
};

test("markers are removed and attached to the sentence before them", () => {
  assert.deepEqual(cited("Hi Alex,\n\nYou have 30 days [1]. Keep it unworn. [2][3]\n\nThanks,\nSam"), {
    text: "Hi Alex,\n\nYou have 30 days. Keep it unworn.\n\nThanks,\nSam",
    blocks: [
      ["Hi Alex,\n\n", []],
      ["You have 30 days", [0]],
      [". ", []],
      ["Keep it unworn.", [1, 2]],
      ["\n\nThanks,\nSam", []],
    ],
  });
});

test("every marker style models use is removed", () => {
  for (const marker of ["[1]", "[1, 2]", "[^1]", "[Source 1]", "[source 1, source 2]", "[Sources 1, 2]", "【1】", "【1†Returns】", "[1] [2]"]) {
    const { text, blocks } = cited(`You have 30 days ${marker}.`);
    assert.equal(text, "You have 30 days.", marker);
    assert.ok(blocks!.some(([, c]) => (c as number[])[0] === 0), marker);
  }
});

test("numbers that match no source are removed but not cited", () => {
  assert.deepEqual(cited("You have 90 days [9]."), { text: "You have 90 days.", blocks: null });
  assert.deepEqual(cited("You have 90 days [0]."), { text: "You have 90 days.", blocks: null });
});

test("links, order numbers and other brackets are left alone", () => {
  const draft = "See [our policy](https://x.test/1), [2](https://x.test/2) or #1042 [size M].";
  assert.deepEqual(cited(draft), { text: draft, blocks: null });
});

test("the blocks always add up to the draft that is sent", () => {
  const draft = "- Item one [1]\n- Item two [3]\n[2]\nTrack it: https://ups.test/t?n=1.2 [3] ok";
  const { text, blocks } = extractCitations(draft, sources);
  assert.equal(blocks!.map((b) => b.text).join(""), text);
  assert.equal(text, "- Item one\n- Item two\n\nTrack it: https://ups.test/t?n=1.2 ok");
});

test("customer data is one source per fact, with readable statuses", () => {
  const customer = {
    customer: null,
    active_returns: [],
    recent_orders: [
      {
        id: "1", name: "#1042", created_at: "2026-05-10T00:00:00Z", financial_status: "PARTIALLY_REFUNDED",
        fulfillment_status: null, total_price: "89.99", currency: "USD",
        line_items: [{ title: "Boot", quantity: 1, variant_title: "M" }],
        fulfillments: [{ status: "SUCCESS", tracking_number: "1Z", tracking_url: null, estimated_delivery_at: null }],
      },
    ],
  };
  assert.deepEqual(customerFacts(customer), [
    "Order #1042 placed on May 10, 2026: partially refunded, unfulfilled. Total: USD 89.99.",
    "Order #1042 item: Boot (M) x1",
    "Order #1042 tracking number: 1Z",
  ]);
  const built = buildSources({ chunks: [], customer });
  assert.equal(built.length, 3);
  assert.ok(built.every((s) => s.documentIndex === 0));
});
