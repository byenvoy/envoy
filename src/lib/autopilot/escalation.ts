import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { conversations, organizations } from "@/lib/db/schema";
import { createLLM } from "@/lib/llm/client";
import { DEFAULT_MODEL } from "@/lib/llm/models";

const EscalationSchema = z.object({ reasoning: z.string(), escalate: z.boolean() });

const SYSTEM = `You read a customer's reply to an automated support email. Decide whether they are dissatisfied, confused, frustrated or want to speak with a person.

Be sensitive to subtle signals of dissatisfaction. When in doubt, escalate.

Reply with a JSON object with these fields:
- reasoning: one sentence explaining your assessment
- escalate: true if the customer seems unhappy with the response, confused by it, or wants a person`;

/**
 * Check whether a customer's reply to an auto-sent message calls for a person.
 * If so, turn autopilot off for the conversation. Also turns it off when the
 * check fails.
 */
export async function checkAndEscalateThread({
  conversationId,
  customerMessage,
  orgId,
}: {
  conversationId: string;
  customerMessage: string;
  orgId: string;
}): Promise<void> {
  try {
    const org = await db
      .select({ preferredModel: organizations.preferredModel })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .then((r) => r[0]);

    const llm = await createLLM(org?.preferredModel ?? DEFAULT_MODEL, { orgId, conversationId });
    const { escalate, reasoning } = await llm.json(
      {
        callType: "autopilot_escalation",
        system: SYSTEM,
        user: `<customer_reply>\n${customerMessage}\n</customer_reply>`,
      },
      EscalationSchema
    );
    if (!escalate) return;
    console.log(`Autopilot turned off for conversation ${conversationId}: ${reasoning}`);
  } catch (error) {
    console.error("Escalation check failed, turning autopilot off for the thread:", error);
  }

  await db
    .update(conversations)
    .set({ autopilotDisabled: true })
    .where(eq(conversations.id, conversationId));
}
