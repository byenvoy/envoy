import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { knowledgeBaseChunks, knowledgeBasePages } from "@/lib/db/schema";

// Just under a day, so a daily recrawl retires a page on its second miss.
const RETIRE_AFTER_MS = 20 * 60 * 60 * 1000;

/** The site says the page is gone, as opposed to blocked or temporarily down. */
export function isMissingError(error?: string): boolean {
  return error === "HTTP 404" || error === "HTTP 410";
}

/**
 * Note that a page is missing, and retire it if it has been missing for about
 * a day. Retiring removes its chunks, so drafts stop using it. The page row is
 * kept but hidden, and comes back if its URL is added again.
 *
 * Returns true if the page was retired.
 */
export async function recordMissingPage(
  page: { id: string; url: string | null; missingSince: Date | null },
  now = new Date()
): Promise<boolean> {
  if (!page.missingSince) {
    await db
      .update(knowledgeBasePages)
      .set({ missingSince: now })
      .where(eq(knowledgeBasePages.id, page.id));
    return false;
  }
  if (now.getTime() - page.missingSince.getTime() < RETIRE_AFTER_MS) return false;

  await db.transaction(async (tx) => {
    await tx
      .update(knowledgeBasePages)
      .set({ isActive: false, updatedAt: now })
      .where(eq(knowledgeBasePages.id, page.id));
    await tx
      .delete(knowledgeBaseChunks)
      .where(eq(knowledgeBaseChunks.pageId, page.id));
  });
  console.log(`Retired missing page ${page.url}`);
  return true;
}
