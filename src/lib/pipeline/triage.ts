import { z } from "zod";
import type { LLM } from "@/lib/llm/client";
import type { Decider } from "@/lib/llm/decisions";
import { skillBody } from "@/lib/skills/loader";
import type { Skill } from "@/lib/skills/types";
import type { ShopifyCustomerContext } from "@/lib/types/shopify";
import { customerFacts, formatTicket } from "./sources";
import { CATEGORIES, type Ticket, type TopicRow, type Triage } from "./types";

const MAX_SEARCHES = 3;
/** At or above this probability, a decision model's answer counts as yes. */
const YES = 0.5;

interface TriageInput {
  llm: LLM;
  skills: Skill[];
  ticket: Ticket;
  /** Autopilot topics the ticket may match. */
  topics: TopicRow[];
  customer: ShopifyCustomerContext | null;
}

/**
 * Decide what a ticket is about, who should handle it and what to look up.
 *
 * With a decision model, it makes the choices while the LLM writes the
 * searches and the notes for the drafter. Without one, the LLM does both.
 */
export async function triageTicket({
  decider,
  ...input
}: TriageInput & { decider: Decider | null }): Promise<Triage> {
  if (!decider) return triageWithLLM(input);

  const [decisions, brief] = await Promise.all([
    makeDecisions(decider, input).catch((error) => {
      console.error("Decision model failed, using the LLM to triage:", error);
      return null;
    }),
    writeBrief(input),
  ]);
  if (decisions) return { ...decisions, ...brief };

  // The LLM's confidence means something different, so don't hold it to a
  // cutoff chosen for the decision model. Without a topic, a person reviews.
  return {
    ...(await triageWithLLM({ ...input, topics: [] })),
    topicReasoning: "The decision model was unavailable, so topics were not checked.",
  };
}

async function makeDecisions(
  decider: Decider,
  { skills, ticket, topics, customer }: TriageInput
): Promise<Omit<Triage, "searches" | "draftInstructions">> {
  const reasons = escalationReasons(skills);
  const topicRules = customRules(skills, "triage");

  const { yesNo, choices } = await decider.decide({
    callType: "classification",
    state: `A support ticket for ${ticket.companyName}. The customer's latest message is in <customer_email>.\n\n${describeTicket(ticket, customer)}`,
    yesNo: Object.fromEntries([
      ...reasons.map((r, i) => [`escalate_${i}`, r.question]),
      ...topics.map((t, i) => [
        `topic_${i}`,
        `Is everything the customer asks for in <customer_email> covered by this topic? Sharing keywords is not enough, and asking for anything beyond the topic means no.\n\nTopic: ${t.name}: ${t.description}${topicRules}`,
      ]),
    ]),
    choices: {
      category: {
        instructions: "Which category best fits the customer's main intent in <customer_email>?",
        options: categoryDescriptions(skills),
      },
    },
  });

  const escalation = reasons.map((r, i) => ({
    reason: r.name,
    probability: yesNo[`escalate_${i}`],
  }));
  const flagged = escalation
    .filter((e) => e.probability >= YES)
    .sort((a, b) => b.probability - a.probability);

  const scores = topics.map((t, i) => ({ topic: t, probability: yesNo[`topic_${i}`] }));
  const best = scores
    .filter((s) => s.probability >= YES)
    .sort((a, b) => b.probability - a.probability)[0];

  const { choice, probabilities } = choices.category;
  return {
    category: choice as Triage["category"],
    escalationReason: flagged.length ? flagged.map((e) => e.reason).join(", ") : null,
    topic: best?.topic ?? null,
    topicConfidence: best?.probability ?? null,
    topicReasoning: null,
    decisions: {
      model: decider.model,
      category: probabilities,
      escalation,
      topics: scores.map(({ topic, probability }) => ({
        id: topic.id,
        name: topic.name,
        probability,
      })),
    },
  };
}

/**
 * One question for each reason in the core escalation skill, written there as
 * "- **Name**: description". An organization's own version can be laid out in
 * any way, so it is asked as one question.
 */
export function escalationReasons(skills: Skill[]): { name: string; question: string }[] {
  const ask = (rule: string) =>
    `Must a person handle this ticket for the reason below? Judge <customer_email>, using the history and customer data as background.\n\n${rule}`;

  const custom = customRules(skills, "escalation");
  const listed = custom ? [] : listItems(skillBody(skills, "escalation"));
  if (listed.length === 0) {
    return [
      { name: "Matches your escalation rules", question: ask(skillBody(skills, "escalation")) },
    ];
  }
  return listed.map(([name, text]) => ({ name, question: ask(`${name}: ${text}`) }));
}

export function categoryDescriptions(skills: Skill[]): Record<string, string> {
  const described = new Map(listItems(skillBody(skills, "triage")));
  return Object.fromEntries(
    CATEGORIES.map((c) => [c, described.get(c) ?? c.replaceAll("_", " ")])
  );
}

/** Items written as "- **Name**: description". */
function listItems(markdown: string): [string, string][] {
  return [...markdown.matchAll(/^- \*\*(.+?)\*\*: *(.+)$/gm)].map((m) => [m[1], m[2]]);
}

/** An organization's replacement for a core skill, or "" if it uses the core one. */
function customRules(skills: Skill[], name: string): string {
  const skill = skills.find((s) => s.name === name);
  return skill?.source === "org" ? `\n\nThe company's own rules:\n${skill.body}` : "";
}

const BriefSchema = z.object({
  searches: z.array(z.string()),
  draft_instructions: z.string(),
});

const BRIEF_FIELDS = `- searches: up to ${MAX_SEARCHES} knowledge base searches
- draft_instructions: 1 to 3 sentences for whoever writes the reply`;

async function writeBrief({ llm, skills, ticket, customer }: TriageInput) {
  const system = `You prepare support tickets for ${ticket.companyName} so that someone else can write the reply. The category, topic and escalation are being decided separately; you only choose the searches and write the draft instructions.

${skillBody(skills, "triage")}

# Output

Reply with a JSON object with these fields:
${BRIEF_FIELDS}`;

  const user = `${describeTicket(ticket, customer)}\n\nPrepare the ticket in <customer_email>.`;
  return toBrief(await llm.json({ callType: "classification", system, user }, BriefSchema));
}

function toBrief(result: z.infer<typeof BriefSchema>) {
  return {
    searches: result.searches
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, MAX_SEARCHES),
    draftInstructions: result.draft_instructions,
  };
}

// Reasons come before the decisions they explain, so models that don't think
// first still reason before answering.
const TriageSchema = z.object({
  category: z.enum(CATEGORIES),
  escalation_reason: z.string().nullable(),
  escalate: z.boolean(),
  topic_reasoning: z.string().nullable(),
  topic: z.number().nullable(),
  topic_confidence: z.number().nullable(),
  ...BriefSchema.shape,
});

async function triageWithLLM({
  llm,
  skills,
  ticket,
  topics,
  customer,
}: TriageInput): Promise<Triage> {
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
${BRIEF_FIELDS}`;

  const topicList = topics.length
    ? topics.map((t, i) => `${i + 1}. ${t.name}: ${t.description}`).join("\n")
    : "None. Set topic to null.";
  const user = [
    `<topics>\n${topicList}\n</topics>`,
    describeTicket(ticket, customer),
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
    decisions: null,
    ...toBrief(result),
  };
}

function describeTicket(ticket: Ticket, customer: ShopifyCustomerContext | null): string {
  const customerData = customer
    ? customerFacts(customer).join("\n") || "No matching customer or orders found."
    : "Not available.";
  return `<customer_data>\n${customerData}\n</customer_data>\n\n${formatTicket(ticket)}`;
}

function clamp(n: number): number {
  return Math.min(1, Math.max(0, n));
}
