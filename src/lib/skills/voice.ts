import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

const TONE_DESCRIPTIONS: Record<string, string> = {
  professional:
    "Write in a professional, polished tone. Use clear and precise language. Be courteous but not overly familiar. Avoid slang and casual phrasing.",
  casual:
    "Write in a casual, conversational tone. Use contractions freely, keep sentences short, and sound approachable — like a helpful colleague, not a corporate representative.",
  technical:
    "Write in a technical, detail-oriented tone. Be precise with terminology, include specifics where relevant, and assume the reader is comfortable with technical language. Stay clear but don't oversimplify.",
  friendly:
    "Write in a warm, friendly tone. Be empathetic and personable. Use the customer's name when available. Show genuine care about their issue while staying helpful and solution-focused.",
};

/**
 * Tone, greeting, sign-off and custom instructions for an organization, as
 * prompt text. Read from the settings each time, so there is no copy to keep
 * in sync.
 */
export async function renderVoice(orgId: string): Promise<string> {
  const org = await db
    .select({
      tone: organizations.tone,
      customInstructions: organizations.customInstructions,
      greetingTemplate: organizations.greetingTemplate,
      signOff: organizations.signOff,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .then((r) => r[0]);

  if (!org) throw new Error("Organization not found");

  const toneDescription = TONE_DESCRIPTIONS[org.tone] ?? `Write in a ${org.tone} tone.`;

  const sections: string[] = ["### Tone", toneDescription];

  if (org.greetingTemplate) {
    const fallbackGreeting = org.greetingTemplate.replace(/ ?\{name\} ?/g, "");
    sections.push(
      "",
      "### Greeting",
      `Begin replies with the template: "${org.greetingTemplate}". Replace the \`{name}\` placeholder with the customer's first name. Prefer the name they sign their email with; if they don't sign, fall back to the name on their email address (provided in \`<sender>\`). If neither is available, drop the \`{name}\` placeholder and open with "${fallbackGreeting}".`
    );
  } else {
    sections.push(
      "",
      "### Greeting",
      "Do not include a greeting — open directly with the body of the reply."
    );
  }

  if (org.signOff) {
    sections.push(
      "",
      "### Sign-off",
      `End every reply with: "${org.signOff}"`
    );
  } else {
    sections.push("", "### Sign-off", "No sign-off — end the reply directly after the body.");
  }

  if (org.customInstructions) {
    sections.push("", "### Organization-specific instructions", org.customInstructions);
  }

  return sections.join("\n");
}
