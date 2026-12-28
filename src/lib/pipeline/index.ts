import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { autopilotTopics } from "@/lib/db/schema";
import { createShopifyClient } from "@/lib/integrations/shopify-client-factory";
import { UnusableResponseError, type LLM } from "@/lib/llm/client";
import type { Decider } from "@/lib/llm/decisions";
import { searchKnowledgeBase } from "@/lib/rag/search";
import { loadSkills } from "@/lib/skills/loader";
import { renderVoice } from "@/lib/skills/voice";
import type { ShopifyCustomerContext } from "@/lib/types/shopify";
import { checkDraft } from "./check";
import { draftReply, type DraftReply } from "./draft";
import { matchesTopic, routeDraft, type Route } from "./route";
import { buildSources } from "./sources";
import { triageTicket } from "./triage";
import type { CheckResult, Context, Ticket, Triage } from "./types";

export interface PipelineResult {
  triage: Triage;
  context: Context;
  /** Null when the ticket was escalated. */
  draft: DraftReply | null;
  /** Null when the draft could not have been auto-sent, so wasn't checked. */
  check: CheckResult | null;
  route: Route;
}

/**
 * Turn a ticket into a draft and a decision about sending it:
 * customer data → triage → knowledge base → draft → check → route.
 *
 * Every provider takes the same steps. Code decides the order; the models only
 * answer questions and write. Nothing is saved or sent here.
 */
export async function runPipeline({
  orgId,
  llm,
  decider,
  ticket,
  autopilotDisabled,
  allowAutoSend,
}: {
  orgId: string;
  llm: LLM;
  /** Makes the triage decisions, for providers that have one. */
  decider: Decider | null;
  ticket: Ticket;
  /** The thread was escalated earlier, so topics no longer apply. */
  autopilotDisabled: boolean;
  allowAutoSend: boolean;
}): Promise<PipelineResult> {
  const [skills, voice, topics, customer] = await Promise.all([
    loadSkills(orgId),
    renderVoice(orgId),
    autopilotDisabled ? [] : loadActiveTopics(orgId),
    lookUpCustomer(orgId, ticket),
  ]);

  const context: Context = { chunks: [], customer };
  const escalated = (triage: Triage): PipelineResult => ({
    triage,
    context,
    draft: null,
    check: null,
    route: routeDraft({ triage, check: null, allowAutoSend }),
  });

  let triage: Triage;
  try {
    triage = await triageTicket({ llm, decider, skills, ticket, topics, customer });
  } catch (error) {
    if (!(error instanceof UnusableResponseError)) throw error;
    // Hand it to a person. Retrying would repeat the same paid calls every poll.
    console.warn("Triage gave no usable answer:", error.message);
    return escalated({
      category: "other",
      escalationReason: "The AI could not analyze this ticket.",
      topic: null,
      topicConfidence: null,
      topicReasoning: null,
      decisions: null,
      searches: [],
      draftInstructions: "",
    });
  }
  if (triage.escalationReason !== null) return escalated(triage);

  const hasCustomerData =
    !!customer && (!!customer.customer || customer.recent_orders.length > 0);
  const queries =
    triage.searches.length > 0 || hasCustomerData ? triage.searches : [ticket.message];
  context.chunks = await searchKnowledgeBase(orgId, queries);
  const sources = buildSources(context);

  let draft: DraftReply;
  try {
    draft = await draftReply({
      llm,
      skills,
      voice,
      ticket,
      sources,
      hasCustomerData,
      instructions: triage.draftInstructions,
    });
  } catch (error) {
    if (!(error instanceof UnusableResponseError)) throw error;
    console.warn("No usable draft:", error.message);
    return escalated({
      ...triage,
      escalationReason: "The AI could not write a reply to this ticket.",
    });
  }

  const check = matchesTopic(triage)
    ? await checkDraft({ llm, ticket, sources, draft: draft.text })
    : null;
  return { triage, context, draft, check, route: routeDraft({ triage, check, allowAutoSend }) };
}

function loadActiveTopics(orgId: string) {
  return db
    .select()
    .from(autopilotTopics)
    .where(
      and(eq(autopilotTopics.orgId, orgId), inArray(autopilotTopics.mode, ["shadow", "auto"]))
    );
}

/** Shopify customer and orders, or null if there's no store or it can't be reached. */
async function lookUpCustomer(
  orgId: string,
  ticket: Ticket
): Promise<ShopifyCustomerContext | null> {
  try {
    const shopify = await createShopifyClient(orgId);
    if (!shopify) return null;
    return await shopify.getCustomerContext(
      ticket.customerEmail,
      findOrderNumber(ticket.message)
    );
  } catch (error) {
    console.error("Shopify lookup failed, continuing without customer data:", error);
    return null;
  }
}

/** "#1042", "order 1042" and "order number: 1042" all give "#1042". */
export function findOrderNumber(message: string): string | null {
  const match =
    message.match(/#\s?(\d{3,})\b/) ??
    message.match(/\border\s*(?:number|no\.?|num\.?)?\s*[:#]?\s*(\d{3,})\b/i);
  return match ? `#${match[1]}` : null;
}
