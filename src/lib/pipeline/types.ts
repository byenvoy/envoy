import type { autopilotTopics } from "@/lib/db/schema";
import type { RetrievedChunk } from "@/lib/rag/search";
import type { ShopifyCustomerContext } from "@/lib/types/shopify";

export type TopicRow = typeof autopilotTopics.$inferSelect;

export interface Ticket {
  companyName: string;
  customerEmail: string;
  customerName: string | null;
  /** The message to answer. */
  message: string;
  /** Earlier messages, oldest first. */
  history: { role: "customer" | "agent"; content: string }[];
}

export const CATEGORIES = [
  "order_status",
  "return_refund",
  "product_question",
  "account_issue",
  "general_policy",
  "other",
] as const;

export interface Triage {
  category: (typeof CATEGORIES)[number];
  /** Why a person must handle this, or null if a draft is fine. */
  escalationReason: string | null;
  topic: TopicRow | null;
  topicConfidence: number | null;
  topicReasoning: string | null;
  searches: string[];
  draftInstructions: string;
}

export interface Context {
  chunks: RetrievedChunk[];
  customer: ShopifyCustomerContext | null;
}

export interface CheckItem {
  pass: boolean;
  note: string;
}

export interface CheckResult {
  /** Was there enough information to answer at all? */
  sufficient: CheckItem;
  /** Is the reply itself safe to send? */
  draft: Record<"responsiveness" | "accuracy" | "scope" | "completeness", CheckItem>;
  confidence: number;
  reasoning: string;
}
