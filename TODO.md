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

## 2. One pipeline for every provider

- [x] Replace the agent and classic pipelines with one: gather, triage, draft, check, route.
- [x] Load skill text in code, and drop the generated `voice` and `autopilot` skills.
- [x] Move to current models, and allow any Baseten model.
- [x] Only use Shopify orders placed with the sender's email address.
- [x] Triage with a decision model for Baseten, OpenAI and Google keys, saving every probability.
- [ ] Set the topic and escalation cutoffs from real tickets, using `autopilot_evaluations.triage_decisions` and `human_action`. Escalation uses 0.5 for now.
- [ ] Try it with a real key for each provider. So far it has only run against a fake model server.
- [x] Start every topic in calibration, and add a command to see which are ready and activate them (`src/cli/autopilot.ts`).
- [ ] Show topic results to us in an admin page, once there are enough organizations to need one. `/api/autopilot/metrics` and `topic-metrics.tsx` are unused, and count drafts that would not have been sent.
- [ ] Record real prices for Baseten models outside the recommended list. Their usage is logged at $0.
- [ ] Rebuild evals once there are real tickets to test with. `human_action` and `edit_distance` already record how much people change drafts.

## 3. Move email processing into a worker

- [ ] Queue one job per conversation, using the `crawl_jobs` pattern (`FOR UPDATE SKIP LOCKED`), instead of drafting inside `/api/email/poll`.
- [ ] Run it as a separate process from the crawl worker, which handles one job at a time.
- [ ] Replace the global poll lock with a per-connection one.
- [ ] Make auto-send safe to retry: record the intent to send first, so a crash can't send twice.
- [ ] Update both `render.yaml` and `docker-compose.prod.yml`.

## 4. Knowledge base search

- [ ] Add keyword search alongside vector search, for product names and codes.
- [ ] Include the page title and section heading in each embedded chunk.
- [ ] Test search quality with many orgs in one index. Filtering by org after an approximate vector search can return too few results.
- [ ] Make the embeddings provider configurable. Search text goes to OpenAI whichever model an organization picks.

## Decided against for now

- **Pi harness:** answering a ticket is a short, fixed sequence, and Pi's message types don't carry citations. Reconsider for multi-step actions (such as refunds), a chat assistant for support agents, or customer-supplied tools.
- **Decision models for checking drafts:** in published tests they are weaker at judging, which means comparing a draft with several facts at once. Triage uses them where the provider has one.
