# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Envoy is a self-hosted AI customer support platform with a human-in-the-loop RAG pipeline. It crawls a user's knowledge base, generates embeddings, and uses retrieval-augmented generation to draft replies to incoming customer emails. Support agents review, edit, and approve drafts before they're sent.

## Commands

- `npm run dev` — Start development server
- `npm run worker` — Start KB crawl worker (required for knowledge base sync; run in a separate terminal)
- `npm run autopilot` — List autopilot topics and whether they are ready to go live; `-- activate <id>` and `-- pause <id>` change them (in the Docker image: `node autopilot.mjs`)
- `npm run build` — Production build
- `npm run lint` — Run ESLint
- `npm start` — Start production server
- `npm test` — Run unit tests (needs a local Chrome; set `PUPPETEER_EXECUTABLE_PATH` if Puppeteer's own is missing)
- `docker compose up db -d` — Start local Postgres (required for dev)
- `docker compose down` — Stop local Postgres (data persists)
- `npx drizzle-kit push` — Push schema changes to database (dev)
- `npx drizzle-kit migrate` — Run migrations (production)
- `npx drizzle-kit generate` — Generate migration from schema changes
- `npx drizzle-kit studio` — Open Drizzle Studio (database UI)

## Tech Stack

- **Framework:** Next.js 16 with App Router, TypeScript, React 19
- **Styling:** Tailwind CSS v4
- **Database:** Postgres + pgvector for embeddings, Drizzle ORM
- **Auth:** Better Auth (email/password, sessions stored in Postgres)
- **Embeddings:** OpenAI text-embedding-3-small (1536 dimensions)
- **LLM:** Each organization picks a model and brings its own key: Anthropic (Claude Haiku is the default), OpenAI, Google, Mistral or Baseten. All calls go through `src/lib/llm/client.ts`
- **Email:** Gmail via REST API (OAuth, `gmail.modify` scope); IMAP/SMTP transport preserved for Microsoft (currently dormant)
- **Web scraping:** Puppeteer + JSDOM + Turndown, run locally; Browserbase is an optional fallback for bot-protected sites
- **Analytics:** PostHog (server in `src/lib/posthog-server.ts`, browser SDK via `posthog-js`). Group analytics enabled — events are associated with the `organization` group type. Use `captureEvent(userId, orgId, event, properties?)` from `src/lib/posthog-server.ts` for all server-side event capture — it automatically adds `distinctId`, `groups`, and `org_id`.

## Conventions

- **Responsive design:** Mobile-first approach. Design for mobile, scale up using Tailwind breakpoints (`sm:`, `md:`, `lg:`, `xl:`)
- **Tailwind v4:** Config lives in CSS (`@theme` in `globals.css`), not in a `tailwind.config.js` file
- **Outbound requests to user-supplied URLs:** use `publicFetch` (`src/lib/net/public-fetch.ts`) and `launchCrawlBrowser` (`src/lib/crawl/browser.ts`), never plain `fetch` or `puppeteer.launch`. They refuse non-public addresses.
- **Server Components by default:** Only add `"use client"` when the component needs event handlers, hooks, or browser APIs
- **Database naming:** snake_case for all table and column names in Postgres; camelCase in Drizzle schema and TypeScript code. Never use snake_case types from `src/lib/types/database.ts` for Drizzle query results — use Drizzle inferred types (`typeof table.$inferSelect`) instead.

## Architecture

- `src/` directory with Next.js App Router (`src/app/`)
- Path alias: `@/*` maps to `./src/*`
- No Vercel-specific features (Edge Middleware, Vercel KV, Vercel Blob) — must stay portable for self-hosted deployment
- RAG pipeline is custom (no LangChain/LlamaIndex): chunk text → embed via OpenAI → query pgvector → construct prompt → call LLM (see Draft pipeline below)
- Same codebase runs both hosted and self-hosted (Docker Compose) — no abstraction layers or conditional logic between deployment modes
- Environment variable-driven configuration; feature flags only for hosted-only features (billing, usage limits)

### Database

- Postgres + pgvector, accessed via Drizzle ORM (`src/lib/db/index.ts`)
- Schema defined in `src/lib/db/schema/` — one file per domain (organizations, profiles, conversations, etc.)
- Migrations in `drizzle/` — includes pgvector extension and HNSW index setup
- Local dev: Docker container (`pgvector/pgvector:pg16`) via `docker-compose.yml`
- All tables use `org_id` for multi-tenancy, enforced at app layer (no RLS)
- Vector columns use a custom `vector1536` type (`src/lib/db/schema/columns.ts`) that auto-converts between `number[]` in JS and pgvector format in Postgres

### Auth

- Better Auth with Drizzle adapter — config in `src/lib/auth.ts`, client in `src/lib/auth-client.ts`
- API routes: catch-all at `src/app/api/auth/[...all]/route.ts`
- Auth tables (user, session, account, verification) managed by Better Auth via `src/lib/db/schema/auth.ts`
- `withAuth()` helper (`src/lib/db/helpers/auth.ts`) — use in API routes to get `{ userId, email, orgId, role, fullName }` or return 401/404
- Server components use `auth.api.getSession({ headers: await headers() })` directly
- Middleware (`src/middleware.ts`) uses cookie-based check for redirects (no DB call)
- After-signup hook in `src/lib/auth.ts` creates organization + profile automatically
- Email verification and password reset: sent via Cloudflare Email Sending (`src/lib/email/send-transactional.ts`, used by `src/lib/auth.ts`)

### Draft pipeline

One pipeline for every provider. Code decides the order of steps; the model only answers questions and writes. `generateDraftForConversation` (`src/lib/email/generate-draft.ts`) loads the ticket, runs the pipeline, saves the result and auto-sends if allowed. The steps are in `src/lib/pipeline/`:

1. **Gather** (`index.ts`): skills, voice, active autopilot topics and the sender's Shopify data.
2. **Triage** (`triage.ts`): picks the category, escalation and topic match, plus knowledge base searches and notes for the drafter. With a Baseten, OpenAI or Google key, a decision model answers the first three as separate questions while the LLM writes the rest. With Anthropic or Mistral, or if the decision model fails, one LLM call does it all; after a failure topics are skipped, so a person reviews. An escalated ticket stops here with no draft.
3. **Draft** (`draft.ts`): writes the reply from numbered sources, citing them as `[1]`. `sources.ts` removes the markers and records the citations, so stored and sent text never contains them.
4. **Check** (`check.ts`): judges the finished draft against the sources. Only runs when the ticket matches a topic, and any error counts as a failure.
5. **Route** (`route.ts`): plain code picks auto-send, shadow or a person. Regenerated and retried drafts are never auto-sent.

**Going live:** topics calibrate (`shadow`) before they send (`auto`). `src/lib/autopilot/readiness.ts` holds the rules and only counts results since `calibrating_since`, which restarts when the topic's wording or cutoff or the organization's model changes. On the hosted version only the command can activate a topic; self-hosters can also use the Autopilot page.

The `gate1`–`gate4` columns on `autopilot_evaluations` record topic match, enough information, escalation and draft check.

**Decision models** (`src/lib/llm/decisions.ts`): use `createDecider()`, which returns null when the organization's provider has none. All probabilities are saved in `autopilot_evaluations.triage_decisions`.

**LLM calls** (`src/lib/llm/`): use `createLLM()` and its `text()` or `json()`. It uses the organization's key, logs usage, validates JSON and tries once more after an unusable answer (`UnusableResponseError`). Prompts must describe the JSON format in words too, because some models ignore schemas. Recommended models are in `models.ts`; any other Baseten model can be chosen in settings and is tested first. Changing model moves auto topics back to shadow, because confidence scores differ between models.

### Skills

Skills are prompt text in `src/skills/core/<name>/SKILL.md` (`triage`, `escalation`, `draft-reply`, `shopify`), added to prompts by code. A row in `org_skills` with the same name replaces the core version for that organization. Load them with `loadSkills()`. Tone, greeting, sign-off and custom instructions are rendered from the organization's settings on each run (`src/lib/skills/voice.ts`).

**Format matters in two skills.** Decision models get one question per `- **Name**: description` item in `escalation`, and category descriptions from the same format in `triage`. Items written differently are skipped (`triage.test.ts` checks this).

### Helpers

- `src/lib/db/helpers/` — shared database helpers:
  - `withAuth()` — authenticate API routes, return user context
  - `orgEq()` — consistent org_id filtering
  - `matchChunks()` — pgvector cosine similarity search
  - `tryAdvisoryLock()` / `advisoryUnlock()` — Postgres advisory locks
  - `incrementAutopilotDailySends()` — atomic counter increment

## Design System
Always read DESIGN.md before making any visual or UI decisions.
All font choices, colors, spacing, and aesthetic direction are defined there.
Do not deviate without explicit user approval.
In QA mode, flag any code that doesn't match DESIGN.md.
