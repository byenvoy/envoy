import type { ShopifyCustomerContext } from "@/lib/types/shopify";
import type { Context, Ticket } from "./types";

/** Something a draft can cite. `[1]` in the prompt is `sources[0]`. */
export interface Source {
  text: string;
  title: string;
  url?: string;
  /** Groups sources shown as one in the UI, such as all customer data. */
  documentIndex: number;
}

/**
 * A run of draft text and the sources behind it. Stored in order, so the
 * blocks joined together are the whole draft.
 */
export interface CitationBlock {
  text: string;
  citations?: {
    citedText: string;
    documentIndex: number;
    sourceUrl?: string;
    documentTitle?: string;
  }[];
}

export function buildSources({ chunks, customer }: Context): Source[] {
  return [
    ...chunks.map((chunk, i) => ({
      text: chunk.content,
      title: chunk.title ?? chunk.source_url ?? "Knowledge Base",
      url: chunk.source_url,
      documentIndex: i,
    })),
    // One source per fact, so a tracking number can be cited on its own
    ...(customer ? customerFacts(customer) : []).map((text) => ({
      text,
      title: "Customer Data",
      documentIndex: chunks.length,
    })),
  ];
}

export function formatSources(sources: Source[]): string {
  if (sources.length === 0) return "<sources>\nNone found.\n</sources>";
  const items = sources.map((s, i) => `[${i + 1}] ${s.title}\n${s.text}`);
  return `<sources>\n${items.join("\n\n")}\n</sources>`;
}

export function formatTicket(ticket: Ticket): string {
  const sender = [`email: ${ticket.customerEmail}`];
  if (ticket.customerName) sender.push(`name: ${ticket.customerName}`);

  const parts = [`<sender>\n${sender.join("\n")}\n</sender>`];
  if (ticket.history.length > 0) {
    const history = ticket.history
      .map((m) => `<message role="${m.role}">\n${m.content}\n</message>`)
      .join("\n");
    parts.push(`<conversation_history>\n${history}\n</conversation_history>`);
  }
  parts.push(`<customer_email>\n${ticket.message}\n</customer_email>`);
  return parts.join("\n\n");
}

// `[1]`, `[1, 2]`, `[1][2]`, and the variants some models prefer: `[^1]`,
// `[Source 1]`, `【1†title】`. Not `[1](url)`, which is a link.
const MARKER = String.raw`(?:\[\^?(?:sources?\s*)?\d{1,3}(?:\s*,\s*(?:source\s*)?\d{1,3})*\](?!\()|【\d{1,3}[^】]*】)`;
const MARKERS = new RegExp(String.raw`[ \t]*${MARKER}(?:[ \t]*${MARKER})*`, "gi");

/**
 * Take the source markers out of a draft and record what each one supports:
 * the sentence before it. Numbers that match no source are dropped.
 */
export function extractCitations(
  draft: string,
  sources: Source[]
): { text: string; blocks: CitationBlock[] | null } {
  const blocks: CitationBlock[] = [];
  let hasCitations = false;
  let end = 0;

  const add = (block: CitationBlock) => {
    if (block.text) blocks.push(block);
  };

  for (const match of draft.matchAll(MARKERS)) {
    const passage = draft.slice(end, match.index);
    end = match.index + match[0].length;

    const numbers = (match[0].match(/【\d+|\d+(?=[^【】]*\])/g) ?? []).map((n) =>
      Number(n.replace("【", ""))
    );
    const cited = [...new Set(numbers)].flatMap((n) => sources[n - 1] ?? []);
    if (cited.length === 0) {
      add({ text: passage });
      continue;
    }

    const start = lastSentenceStart(passage);
    const claim = passage.slice(start);
    add({ text: passage.slice(0, start) });
    if (!claim.trim()) {
      add({ text: claim });
      continue;
    }
    hasCitations = true;
    add({
      text: claim,
      citations: cited.map((s) => ({
        citedText: s.text,
        documentIndex: s.documentIndex,
        sourceUrl: s.url,
        documentTitle: s.title,
      })),
    });
  }
  add({ text: draft.slice(end) });

  return {
    text: blocks.map((b) => b.text).join(""),
    blocks: hasCitations ? blocks : null,
  };
}

function lastSentenceStart(passage: string): number {
  const body = passage.trimEnd();
  let start = body.length - body.trimStart().length;
  for (const boundary of body.matchAll(/[.!?]["')]?\s+(?=\S)|\n+\s*(?:[-*]\s+)?(?=\S)/g)) {
    start = boundary.index + boundary[0].length;
  }
  return start;
}

/** Shopify data as one plain sentence per fact. */
export function customerFacts(ctx: ShopifyCustomerContext): string[] {
  const facts: string[] = [];

  if (ctx.customer) {
    const c = ctx.customer;
    const name = [c.first_name, c.last_name].filter(Boolean).join(" ") || "Unknown";
    facts.push(
      `Customer name: ${name}`,
      `Customer email: ${c.email}`,
      `Customer since: ${formatDate(c.created_at)}`,
      `Total orders: ${c.orders_count}`,
      `Total spent: ${c.currency} ${c.total_spent}`
    );
  }

  for (const order of ctx.recent_orders) {
    facts.push(
      `Order ${order.name} placed on ${formatDate(order.created_at)}: ${plain(order.financial_status)}, ${plain(order.fulfillment_status ?? "unfulfilled")}. Total: ${order.currency} ${order.total_price}.`
    );
    for (const item of order.line_items) {
      const variant = item.variant_title ? ` (${item.variant_title})` : "";
      facts.push(`Order ${order.name} item: ${item.title}${variant} x${item.quantity}`);
    }
    for (const f of order.fulfillments) {
      if (f.tracking_number) facts.push(`Order ${order.name} tracking number: ${f.tracking_number}`);
      if (f.tracking_url) facts.push(`Order ${order.name} tracking URL: ${f.tracking_url}`);
      if (f.estimated_delivery_at) {
        facts.push(`Order ${order.name} estimated delivery: ${formatDate(f.estimated_delivery_at)}`);
      }
    }
  }

  for (const ret of ctx.active_returns) facts.push(`Return ${ret.name}: ${ret.status}`);
  return facts;
}

function plain(status: string): string {
  return status.toLowerCase().replaceAll("_", " ");
}

// Shopify dates can be midnight UTC. Formatting in the server's own zone would
// show the day before for any server west of UTC.
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}
