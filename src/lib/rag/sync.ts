import { db } from "@/lib/db";
import { knowledgeBasePages, knowledgeBaseChunks } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { chunkText } from "./chunker";
import { embedTexts } from "./embeddings";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface SyncPage {
  id: string;
  orgId: string;
  contentHash: string | null;
}

/**
 * Save a page and replace its chunks as one unit. Embeddings are created
 * before anything is written, so if that fails the page and its existing
 * chunks are left exactly as they were and the change is picked up next time.
 *
 * `savePage` writes the page inside the transaction and returns its row.
 */
export async function savePageWithChunks<T extends SyncPage>(
  markdown: string,
  savePage: (tx: Transaction) => Promise<T | undefined>
): Promise<T | undefined> {
  const chunks = chunkText(markdown);
  const embeddings =
    chunks.length > 0 ? await embedTexts(chunks.map((c) => c.content)) : [];

  return db.transaction(async (tx) => {
    const page = await savePage(tx);
    if (!page) return undefined;

    await tx
      .delete(knowledgeBaseChunks)
      .where(eq(knowledgeBaseChunks.pageId, page.id));

    if (chunks.length > 0) {
      await tx.insert(knowledgeBaseChunks).values(
        chunks.map((chunk, i) => ({
          pageId: page.id,
          orgId: page.orgId,
          chunkIndex: i,
          content: chunk.content,
          tokenCount: chunk.tokenCount,
          embedding: embeddings[i],
          contentHash: page.contentHash,
        }))
      );
    }
    return page;
  });
}

/** Embed active pages that have no chunks, or chunks from older content. */
export async function syncAllPages(
  orgId: string
): Promise<{ pagesProcessed: number }> {
  // Get all active pages for the org
  const pages = await db
    .select()
    .from(knowledgeBasePages)
    .where(
      and(
        eq(knowledgeBasePages.orgId, orgId),
        eq(knowledgeBasePages.isActive, true)
      )
    );

  if (pages.length === 0) {
    return { pagesProcessed: 0 };
  }

  // Find pages that already have chunks, with the content_hash they were generated from
  const existingChunks = await db
    .select({
      pageId: knowledgeBaseChunks.pageId,
      contentHash: knowledgeBaseChunks.contentHash,
    })
    .from(knowledgeBaseChunks)
    .where(eq(knowledgeBaseChunks.orgId, orgId));

  const chunkedPageHashes = new Map<string, string | null>();
  for (const c of existingChunks) {
    chunkedPageHashes.set(c.pageId, c.contentHash);
  }

  // Process pages that have no chunks or whose content has changed
  const pagesToProcess = pages.filter((p) => {
    const existingHash = chunkedPageHashes.get(p.id);
    if (existingHash === undefined) return true; // no chunks yet
    return existingHash !== p.contentHash; // content changed
  });

  let pagesProcessed = 0;
  for (const page of pagesToProcess) {
    if (!page.markdownContent) continue;
    await savePageWithChunks(page.markdownContent, async () => page);
    pagesProcessed++;
  }

  return { pagesProcessed };
}
