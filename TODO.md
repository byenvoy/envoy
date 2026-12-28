# TODO

Findings and planned work from the December 2026 architecture review. The fixes in section 1 are done; the rest is planned work.

## 1. Bug and security fixes: done

- [x] Restrict crawler and Shopify requests to public hosts.
- [x] Check drafts before auto-send in the agent pipeline, and enforce the daily send limit. Evaluations from before this recorded gates 2 and 4 as passed without checking, so older pass rates on the metrics page aren't meaningful.
- [x] Never auto-send regenerated or retried drafts.
- [x] Check page ownership on the knowledge base edit page.
- [x] Save a page and its chunks together, and repair pages already left without chunks.
- [x] Retire pages that stay 404/410 for about a day.
- [x] Run the crawl worker and working migrations in `docker-compose.prod.yml`.
- [x] Use one recrawl scheduler, daily, in the worker.
- [x] Ask again, then escalate with a reason, when triage ends without a verdict.
- [x] Correct Haiku and Opus prices, and count cached tokens in usage logs.

## 2. Evals

Needed before changing models, prompts or pipelines.

- [ ] Grow the agent suite beyond its one template fixture (the evals README suggests about 30).
- [ ] Let fixtures supply knowledge base chunks and Shopify data, so grounding can be tested.
- [ ] Hand-label a set of real, anonymized tickets for topic and escalation. `human_action` and `edit_distance` are useful signals of draft quality but don't label either one.

## 3. Models and cost tracking

- [ ] Move the default from Haiku 4.5 to Haiku 5.5. It thinks by default, so raise the 1,024-token draft limit and set effort explicitly. Read response blocks by type: `src/lib/rag/llm.ts` reads `content[0]` as text.
- [ ] Confirm prompt caching works by logging `cache_read_input_tokens`. The system prompt and tools are probably below Haiku 4.5's 4,096-token minimum (Haiku 5.5's is 512).

## 4. Move email processing into a worker

- [ ] Queue one job per conversation, using the `crawl_jobs` pattern (`FOR UPDATE SKIP LOCKED`), instead of drafting inside `/api/email/poll`.
- [ ] Run it as a separate process from the crawl worker, which handles one job at a time.
- [ ] Replace the global poll lock with a per-connection one.
- [ ] Make auto-send safe to retry: record the intent to send first, so a crash can't send twice.
- [ ] Update both `render.yaml` and `docker-compose.prod.yml`.

## 5. One pipeline for every provider

The classic pipeline was kept in PR #8 as a temporary fallback. Target flow:

```
gather (code) → decide (one call) → draft (org's model) → verify → route (code)
```

- [ ] Build the single pipeline and compare it with both current ones in shadow mode.
- [ ] Load skill content in code instead of through `read_skill`. Keep the `SKILL.md` files, org overrides and `voice`; drop the generated `autopilot` skill.
- [ ] Trial decision models for category, topic match, escalation, and the retrieval and draft checks. Set thresholds per topic from our own labels; don't reuse the current 0.95 default.
- [ ] Store results as rows in a `decisions` table (question, probability, threshold, model) instead of fixed gate columns.
- [ ] Put the AI SDK behind the existing `LLMProvider` interface. First test that citations from Shopify content blocks survive; if not, call Anthropic directly for drafts. Needs Node 22 (the Dockerfile uses 20).
- [ ] Switch over, then delete both old pipelines and their eval suites.

## 6. Knowledge base search

- [ ] Add keyword search alongside vector search, for product names and codes.
- [ ] Include the page title and section heading in each embedded chunk.
- [ ] Test search quality with many orgs in one index. Filtering by org after an approximate vector search can return too few results.

## Open questions

- How many active orgs use a non-Anthropic model? This affects how much provider support is worth.
- Which decision model provider? OpenAI needs no new key, since embeddings already use it, but full ticket text would then go there.

## Decided against for now

- **Pi harness:** answering a ticket is a short, fixed sequence, and Pi's message types don't carry citations. Reconsider for multi-step actions (such as refunds), a chat assistant for support agents, or customer-supplied tools.
