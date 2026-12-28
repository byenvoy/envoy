# syntax=docker/dockerfile:1

# --- Base ---
FROM node:20-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# --- Dependencies ---
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# --- Build ---
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Build args for env vars needed at build time (public vars only)
ARG NEXT_PUBLIC_APP_URL
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
ENV NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN=$NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
ARG NEXT_PUBLIC_POSTHOG_HOST
ENV NEXT_PUBLIC_POSTHOG_HOST=$NEXT_PUBLIC_POSTHOG_HOST

RUN npm run build

# Bundle the crawl worker into a single file
RUN npx esbuild src/worker/crawl.ts --bundle --platform=node --format=esm \
    --outfile=dist/worker.mjs \
    --external:puppeteer --external:jsdom --external:postgres --external:node-cron \
    --external:@browserbasehq/sdk --external:undici \
    --alias:@/lib=./src/lib --alias:@/worker=./src/worker

# Bundle the command that activates autopilot topics
RUN npx esbuild src/cli/autopilot.ts --bundle --platform=node --format=esm \
    --outfile=dist/autopilot.mjs --external:postgres --alias:@/lib=./src/lib

# --- Production ---
FROM base AS runner
ENV NODE_ENV=production

# Install Google Chrome Stable for Puppeteer
RUN apt-get update && apt-get install -y --no-install-recommends \
    wget gnupg ca-certificates \
    && wget -q -O - https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
    && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list \
    && apt-get update && apt-get install -y --no-install-recommends \
    google-chrome-stable \
    fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 --home /home/nextjs nextjs

# Copy standalone output
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/scripts/migrate.mjs ./scripts/migrate.mjs

# Copy all node_modules (needed for worker runtime deps + migration)
COPY --from=deps /app/node_modules ./node_modules

# Copy worker and command bundles
COPY --from=builder /app/dist/worker.mjs ./worker.mjs
COPY --from=builder /app/dist/autopilot.mjs ./autopilot.mjs

# Set correct permissions
RUN chown -R nextjs:nodejs /app

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD node scripts/migrate.mjs && node server.js
