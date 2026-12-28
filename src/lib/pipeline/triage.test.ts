import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseSkillFile } from "@/lib/skills/parser";
import type { Skill } from "@/lib/skills/types";
import { categoryDescriptions, escalationReasons } from "./triage";

const core = (name: string): Skill => ({
  name,
  description: "",
  body: parseSkillFile(readFileSync(`src/skills/core/${name}/SKILL.md`, "utf8")).body,
  source: "core",
});

// The questions are read out of the skill files, so an edit there can break them
test("asks about every reason in the escalation skill", () => {
  assert.deepEqual(
    escalationReasons([core("escalation")]).map((r) => r.name),
    [
      "Legal language",
      "Chargebacks and regulators",
      "Public threats",
      "Safety or injury",
      "Severe dissatisfaction",
      "Fraud or account takeover",
      "Asking for a person",
      "High-value customer",
      "Several unrelated requests",
      "Conflicting information",
    ]
  );
});

test("an organization's own escalation rules are asked whole", () => {
  const body = "Escalate VIPs.\n\n## Never escalate\n- **Late orders**: answer them.";
  const reasons = escalationReasons([{ ...core("escalation"), body, source: "org" }]);
  assert.equal(reasons.length, 1);
  assert.ok(reasons[0].question.includes(body));
});

test("describes every category", () => {
  for (const [category, text] of Object.entries(categoryDescriptions([core("triage")]))) {
    assert.ok(text.length > category.length, category);
  }
});
