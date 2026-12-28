import { z } from "zod";
import type { LLM } from "@/lib/llm/client";
import { skillBody } from "@/lib/skills/loader";
import type { Skill } from "@/lib/skills/types";
import type { ShopifyCustomerContext } from "@/lib/types/shopify";
import { customerFacts, formatTicket } from "./sources";
import { CATEGORIES, type Ticket, type TopicRow, type Triage } from "./types";

const MAX_SEARCHES = 3;

// Reasons come before the decisions they explain, so models that don't think
// first still reason before answering.
const TriageSchema = z.object({
  category: z.enum(CATEGORIES),
  escalation_reason: z.string().nullable(),
  escalate: z.boolean(),
  topic_reasoning: z.string().nullable(),
  topic: z.number().nullable(),
  topic_confidence: z.number().nullable(),
  searches: z.array(z.string()),
  draft_instructions: z.string(),
});

/** Decide what a ticket is about, who should handle it and what to look up. */
export async function triageTicket({
  llm,
  skills,
  ticket,
  topics,
  customer,
}: {
  llm: LLM;
  skills: Skill[];
  ticket: Ticket;
  /** Autopilot topics the ticket may match. */
  topics: TopicRow[];
  customer: ShopifyCustomerContext | null;
}): Promise<Triage> {
  const system = `You triage support tickets for ${ticket.companyName}. You do not write the reply.

${skillBody(skills, "triage")}

${skillBody(skills, "escalation")}

# Output

Reply with a JSON object with these fields, in this order:
- category: one of ${CATEGORIES.join(", ")}
- escalation_reason: one sentence, or null if there is no reason to escalate
- escalate: true if a person must handle this ticket
- topic_reasoning: one sentence on the closest topic, or null if there are no topics
- topic: the number of the matching topic, or null if none clearly matches
- topic_confidence: 0.0 to 1.0, or null if there is no match
- searches: up to ${MAX_SEARCHES} knowledge base searches
- draft_instructions: 1 to 3 sentences for whoever writes the reply`;

  const topicList = topics.length
    ? topics.map((t, i) => `${i + 1}. ${t.name}: ${t.description}`).join("\n")
    : "None. Set topic to null.";
  const customerData = customer
    ? customerFacts(customer).join("\n") || "No matching customer or orders found."
    : "Not available.";

  const user = [
    `<topics>\n${topicList}\n</topics>`,
    `<customer_data>\n${customerData}\n</customer_data>`,
    formatTicket(ticket),
    "Triage the ticket in <customer_email>.",
  ].join("\n\n");

  const result = await llm.json({ callType: "classification", system, user }, TriageSchema);

  const topic = result.topic === null ? null : (topics[result.topic - 1] ?? null);
  return {
    category: result.category,
    escalationReason: result.escalate
      ? result.escalation_reason || "The AI flagged this ticket for a person."
      : null,
    topic,
    topicConfidence: topic ? clamp(result.topic_confidence ?? 0) : null,
    topicReasoning: result.topic_reasoning,
    searches: result.searches
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, MAX_SEARCHES),
    draftInstructions: result.draft_instructions,
  };
}

function clamp(n: number): number {
  return Math.min(1, Math.max(0, n));
}
