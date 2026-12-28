import { inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { knowledgeBasePages } from "@/lib/db/schema";
import { matchChunks, type MatchedChunk } from "@/lib/db/helpers";
import { embedTexts } from "./embeddings";

const CHUNKS_PER_QUERY = 4;
const MAX_CHUNKS = 10;

export interface RetrievedChunk extends MatchedChunk {
  source_url?: string;
  title?: string;
}

/** Search the knowledge base with several queries and merge the results, best first. */
export async function searchKnowledgeBase(
  orgId: string,
  queries: string[]
): Promise<RetrievedChunk[]> {
  if (queries.length === 0) return [];

  const embeddings = await embedTexts(queries);
  const results = await Promise.all(
    embeddings.map((queryEmbedding) =>
      matchChunks({
        queryEmbedding,
        orgId,
        matchCount: CHUNKS_PER_QUERY,
        similarityThreshold: 0.3,
      })
    )
  );

  const best = new Map<string, MatchedChunk>();
  for (const chunk of results.flat()) {
    const seen = best.get(chunk.id);
    if (!seen || chunk.similarity > seen.similarity) best.set(chunk.id, chunk);
  }
  const chunks = [...best.values()]
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, MAX_CHUNKS);
  if (chunks.length === 0) return [];

  const pages = await db
    .select({
      id: knowledgeBasePages.id,
      url: knowledgeBasePages.url,
      title: knowledgeBasePages.title,
    })
    .from(knowledgeBasePages)
    .where(inArray(knowledgeBasePages.id, [...new Set(chunks.map((c) => c.page_id))]));
  const pageById = new Map(pages.map((p) => [p.id, p]));

  return chunks.map((chunk) => ({
    ...chunk,
    source_url: pageById.get(chunk.page_id)?.url ?? undefined,
    title: pageById.get(chunk.page_id)?.title ?? undefined,
  }));
}
