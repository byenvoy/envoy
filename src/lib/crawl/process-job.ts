import { db } from "@/lib/db";
import { crawlJobs, knowledgeBasePages } from "@/lib/db/schema";
import { eq, and, ne, isNull } from "drizzle-orm";
import { updateJobProgress, completeJob, failJob } from "@/lib/db/helpers/crawl-jobs";
import { extractPages, type ExtractedPage } from "./extract";
import { discoverWithBrowser } from "./discover-browser";
import { checkPage } from "./check-page";
import { savePageWithChunks, syncAllPages } from "@/lib/rag/sync";
import { recrawlOrg } from "./recrawl";
import { isMissingError, recordMissingPage } from "./missing-page";

interface CrawlJob {
  id: string;
  orgId: string;
  type: "initial" | "recrawl" | "resync" | "discover";
  urls: string[] | null;
  totalPages: number;
}

export async function processInitialCrawlJob(job: CrawlJob) {
  if (!job.urls || job.urls.length === 0) {
    await completeJob(job.id);
    return;
  }

  const failedUrls: string[] = [];

  async function savePage(page: ExtractedPage): Promise<boolean> {
    if (page.error || !page.markdown) {
      return false;
    }

    try {
      // Skip pages whose content is already stored under a different URL — e.g.
      // locale variants (/faqs and /en-US/faqs) that serve identical content.
      // Storing both is redundant for retrieval and wastes embeddings.
      if (page.contentHash) {
        const [dup] = await db
          .select({ url: knowledgeBasePages.url })
          .from(knowledgeBasePages)
          .where(
            and(
              eq(knowledgeBasePages.orgId, job.orgId),
              eq(knowledgeBasePages.contentHash, page.contentHash),
              // A page that has gone away mustn't block its replacement
              eq(knowledgeBasePages.isActive, true),
              isNull(knowledgeBasePages.missingSince),
              ne(knowledgeBasePages.url, page.url)
            )
          )
          .limit(1);
        if (dup) {
          console.log(
            `[job ${job.id}] Skipping ${page.url}: duplicate content of ${dup.url}`
          );
          return true;
        }
      }

      const headers = await checkPage({ url: page.url });

      await savePageWithChunks(page.markdown, (tx) => tx
        .insert(knowledgeBasePages)
        .values({
          orgId: job.orgId,
          url: page.url,
          title: page.title,
          markdownContent: page.markdown,
          contentHash: page.contentHash,
          etag: headers.etag,
          lastModifiedHeader: headers.lastModified,
          lastCrawledAt: new Date(),
          isActive: true,
        })
        .onConflictDoUpdate({
          target: [knowledgeBasePages.orgId, knowledgeBasePages.url],
          set: {
            title: page.title,
            markdownContent: page.markdown,
            contentHash: page.contentHash,
            etag: headers.etag,
            lastModifiedHeader: headers.lastModified,
            lastCrawledAt: new Date(),
            isActive: true,
            missingSince: null,
            updatedAt: new Date(),
          },
        })
        .returning()
        .then((r) => r[0]));
      return true;
    } catch (err) {
      console.error(`[job ${job.id}] Failed to save/embed ${page.url}:`, err);
      return false;
    }
  }

  try {
    // First pass
    await extractPages(job.urls, async (page) => {
      const ok = await savePage(page);
      if (ok) {
        await updateJobProgress(job.id, { pagesExtracted: 1, pagesEmbedded: 1 });
      } else {
        failedUrls.push(page.url);
        await updateJobProgress(job.id, { pagesExtracted: 1 });
      }
    });

    // Retry failed URLs once
    if (failedUrls.length > 0) {
      console.log(`[job ${job.id}] Retrying ${failedUrls.length} failed URLs`);
      const retryUrls = [...failedUrls];
      failedUrls.length = 0;

      await extractPages(retryUrls, async (page) => {
        const ok = await savePage(page);
        if (ok) {
          await updateJobProgress(job.id, { pagesEmbedded: 1 });
        } else {
          console.error(`[job ${job.id}] Retry failed for ${page.url}: ${page.error}`);
          failedUrls.push(page.url);
        }
      });
    }

    await completeJob(job.id, failedUrls);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[job ${job.id}] Initial crawl failed:`, message);
    await failJob(job.id, message);
  }
}

export async function processRecrawlJob(job: CrawlJob) {
  try {
    // Repair pages left without chunks by an earlier failure. Later recrawls
    // see their content as unchanged and would never fix them.
    await syncAllPages(job.orgId).catch((err) =>
      console.error(`[job ${job.id}] Chunk repair failed:`, err)
    );

    const result = await recrawlOrg(job.orgId, async (update) => {
      if (update.totalPages !== undefined) {
        await updateJobProgress(job.id, { totalPages: update.totalPages });
      }
      if (update.pagesChecked) {
        await updateJobProgress(job.id, { pagesExtracted: update.pagesChecked });
      }
      if (update.pagesUpdated) {
        await updateJobProgress(job.id, { pagesEmbedded: update.pagesUpdated });
      }
    });

    console.log(`[job ${job.id}] Recrawl complete:`, result);
    await completeJob(job.id);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[job ${job.id}] Recrawl failed:`, message);
    await failJob(job.id, message);
  }
}

export async function processResyncJob(job: CrawlJob) {
  const url = job.urls?.[0];
  if (!url) {
    await failJob(job.id, "No URL provided for resync job");
    return;
  }

  try {
    const page = await db
      .select()
      .from(knowledgeBasePages)
      .where(
        and(
          eq(knowledgeBasePages.orgId, job.orgId),
          eq(knowledgeBasePages.url, url)
        )
      )
      .then((r) => r[0]);

    if (!page) {
      await failJob(job.id, `Page not found for URL: ${url}`);
      return;
    }

    // Phase 1: cheap HTTP check with cached ETag/Last-Modified
    const check = await checkPage({
      url,
      etag: page.etag,
      lastModified: page.lastModifiedHeader,
    });

    const now = new Date();

    if (isMissingError(check.error)) {
      const retired = await recordMissingPage(page, now);
      await failJob(
        job.id,
        retired
          ? "Page no longer exists on your site, so it was removed from the knowledge base"
          : "Page not found on your site. It will be removed if it is still missing tomorrow"
      );
      return;
    }

    if (!check.changed) {
      await db
        .update(knowledgeBasePages)
        .set({
          etag: check.etag,
          lastModifiedHeader: check.lastModified,
          missingSince: null,
          lastCrawledAt: now,
        })
        .where(eq(knowledgeBasePages.id, page.id));

      console.log(`[job ${job.id}] Resync unchanged (HTTP headers) for ${url}`);
      await completeJob(job.id);
      return;
    }

    // Phase 2: full extraction
    const [extracted] = await extractPages([url]);

    if (extracted.error || !extracted.markdown) {
      await failJob(job.id, extracted.error ?? "Failed to extract page content");
      return;
    }

    // Phase 3: compare hash and sync if changed
    if (extracted.contentHash === page.contentHash) {
      await db
        .update(knowledgeBasePages)
        .set({
          etag: check.etag,
          lastModifiedHeader: check.lastModified,
          missingSince: null,
          lastCrawledAt: now,
        })
        .where(eq(knowledgeBasePages.id, page.id));

      console.log(`[job ${job.id}] Resync unchanged (content hash) for ${url}`);
      await completeJob(job.id);
      return;
    }

    const markdown = extracted.markdown;
    await savePageWithChunks(markdown, (tx) => tx
      .update(knowledgeBasePages)
      .set({
        title: extracted.title || page.title,
        markdownContent: markdown,
        contentHash: extracted.contentHash,
        etag: check.etag,
        lastModifiedHeader: check.lastModified,
        missingSince: null,
        lastCrawledAt: now,
        updatedAt: now,
      })
      .where(eq(knowledgeBasePages.id, page.id))
      .returning()
      .then((r) => r[0]));

    console.log(`[job ${job.id}] Resync complete for ${url}`);
    await completeJob(job.id);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[job ${job.id}] Resync failed:`, message);
    await failJob(job.id, message);
  }
}

export async function processDiscoverJob(job: CrawlJob) {
  const domain = job.urls?.[0];
  if (!domain) {
    await failJob(job.id, "No domain provided for discover job");
    return;
  }

  try {
    const urls = await discoverWithBrowser(domain);

    await db
      .update(crawlJobs)
      .set({
        urls,
        totalPages: urls.length,
        // If the browser tier recovered pages, clear any block flag set at
        // enqueue time. If it came up empty, leave the flag so the client can
        // surface the cooperative path.
        ...(urls.length > 0 ? { blockReason: null } : {}),
      })
      .where(eq(crawlJobs.id, job.id));

    await completeJob(job.id);
    console.log(`[job ${job.id}] Discover complete: ${urls.length} URLs found`);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[job ${job.id}] Discover failed:`, message);
    await failJob(job.id, message);
  }
}
