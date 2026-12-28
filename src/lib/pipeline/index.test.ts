import assert from "node:assert/strict";
import test from "node:test";
import { findOrderNumber } from "./index";

test("finds order numbers customers write", () => {
  for (const message of ["Where is #1042?", "my order 1042 is late", "Order number: 1042", "order no. 1042", "Order: #1042"]) {
    assert.equal(findOrderNumber(message), "#1042", message);
  }
  for (const message of ["my order is late", "I ordered 2 boots", "call me on 5551234567", "order 12 more"]) {
    assert.equal(findOrderNumber(message), null, message);
  }
});
