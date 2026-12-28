# TODO

Findings and planned work from the December 2026 architecture review. Everything here comes from reading the code; none of the bugs have been reproduced in a running environment yet. Line numbers will drift.

## 1. Fix now

These stand on their own and are worth doing whether or not the rearchitecture goes ahead.

- [x] **Check drafts before auto-send in the agent pipeline.** Retrieval and draft checks now run in `src/lib/autopilot/agent-gates.ts`, and the daily send limit applies again.
  - Note: agent-pipeline evaluations from before this change recorded gates 2 and 4 as passed without checking, so older pass rates on the metrics page aren't meaningful.
- [ ] **Decide whether "Regenerate" may auto-send.** When a person regenerates a draft on an auto-mode topic, the new draft can be emailed straight away instead of waiting for their review. Both pipelines do this.
- [ ] **Don't lose a page's chunks when embedding fails.** `syncPageChunks` (`src/lib/rag/sync.ts`) deletes the old chunks before creating new embeddings. In a recrawl or resync the page's new hash is already saved, so later recrawls see it as unchanged and skip it.
  - Done when: embeddings are created first, then chunks and page hash are swapped in one transaction.
- [ ] **Retire pages removed from the customer's site.** A 404 on recrawl is logged as an error and the old content stays searchable. Nothing sets `is_active` to false, and `matchChunks` doesn't filter on it.
  - Done when: repeated 404/410 responses deactivate the page, search ignores inactive pages, and temporary errors or bot blocks don't trigger it.
- [ ] **Run the crawl worker in self-hosted deployments.** `docker-compose.prod.yml` has no worker service, so crawl jobs are never processed.
- [ ] **Make the daily recrawl take effect on Render.** The worker's schedule is daily, but the `envoy-recrawl` cron in `render.yaml` still queues recrawls every 6 hours. Keep one scheduler. The README's cron example also says 6 hours.
- [ ] **Handle triage that ends without a verdict.** If the agent loop stops without calling `submit_analysis`, the ticket is marked `escalated`, no evaluation row is written and it is never retried. Treat it as `failed`.

## 2. Evals

Needed before changing models, prompts or pipelines.

- [ ] Grow the agent suite beyond its one template fixture (the evals README suggests about 30).
- [ ] Let fixtures supply knowledge base chunks and Shopify data, so grounding can be tested.
- [ ] Hand-label a set of real, anonymized tickets for topic and escalation. `human_action` and `edit_distance` are useful signals of draft quality but don't label either one.

## 3. Models and cost tracking

- [ ] Move the default from Haiku 4.5 to Haiku 5.5. It thinks by default, so raise the 1,024-token draft limit and set effort explicitly. Read response blocks by type: `src/lib/rag/llm.ts` reads `content[0]` as text.
- [ ] Update the prices in `SUPPORTED_MODELS`; the Haiku and Opus figures are out of date.
- [ ] Count cached tokens in usage logs. The agent loop records only `input_tokens`.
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

## 7. Docs

- [ ] `CLAUDE.md` says scraping uses Mozilla Readability; the code uses JSDOM and Turndown. Remove the unused dependency too.
- [ ] `CLAUDE.md` refers to `PRODUCT_PLAN.md`, which isn't in the repo.

## Open questions

- How many active orgs use a non-Anthropic model? This affects how much provider support is worth.
- Which decision model provider? OpenAI needs no new key, since embeddings already use it, but full ticket text would then go there.

## Decided against for now

- **Pi harness:** answering a ticket is a short, fixed sequence, and Pi's message types don't carry citations. Reconsider for multi-step actions (such as refunds), a chat assistant for support agents, or customer-supplied tools.
