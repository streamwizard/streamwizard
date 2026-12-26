# The image of one of the Next.js apps. The build argument APP says which: the
# name of its folder in apps/. The build context is the repository root:
#
#   docker build -f infra/docker/web.Dockerfile --build-arg APP=web-admin .
#
# It makes the same image as apps/<app>/Dockerfile. Dokploy still builds from
# those (docs/dokploy-deploy.md says how to change over), so a change here goes in
# each of them too. .github/scripts/check-app-images.sh fails when one differs.

# ============================================
# Stage 1: Source
# ============================================
# A stage of its own, so a commit that changes nothing in the build context
# leaves the install below cached: only /commit differs.
FROM oven/bun:1.4.2 AS source

WORKDIR /app

COPY . .
RUN sh scripts/docker/source-commit.sh > /commit && rm -rf .git

# ============================================
# Stage 2: Build
# ============================================
# Copy the whole monorepo and install with the frozen lockfile. Copying the
# full repo (instead of enumerating every workspace package.json) keeps this
# resilient when apps or packages are added — no Dockerfile edits required.
FROM oven/bun:1.4.2 AS builder

WORKDIR /app

COPY --from=source /app .
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# Install Doppler CLI via official package repo (also installs ca-certificates)
RUN apt-get update && apt-get install -y apt-transport-https ca-certificates curl gnupg && \
    curl -sLf --retry 3 --tlsv1.2 --proto "=https" 'https://packages.doppler.com/public/cli/gpg.DE2A7741A397C129.key' | gpg --dearmor -o /usr/share/keyrings/doppler-archive-keyring.gpg && \
    echo "deb [signed-by=/usr/share/keyrings/doppler-archive-keyring.gpg] https://packages.doppler.com/public/cli/deb/debian any-version main" | tee /etc/apt/sources.list.d/doppler-cli.list && \
    apt-get update && \
    apt-get -y install doppler && \
    rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV SKIP_ENV_VALIDATION=true

ARG DOPPLER_TOKEN
# Stamps every Sentry event with the build it came from, and pins the source
# maps uploaded by withSentryConfig to that same release. Dokploy must pass
# this as a build arg (the git SHA). Unset is harmless — events simply carry no
# release. Needed in both stages: the builder uploads maps under it, the runner
# tags server events.
ARG SENTRY_RELEASE
ENV SENTRY_RELEASE=$SENTRY_RELEASE
# What a build without DOPPLER_TOKEN needs. It ends up in the pages, so nothing here
# is secret, and an app ignores what it doesn't use. Dokploy fills these in from
# Infisical (docs/dokploy-deploy.md). APP_ENV is staging or production.
ARG APP_ENV
ARG SUPABASE_URL
ARG SUPABASE_PUBLIC_KEY
ARG WS_SERVER_URL
ARG SENTRY_DSN
ARG NEXT_PUBLIC_BASE_URL
ARG NEXT_PUBLIC_OVERLAY_URL
ARG NEXT_PUBLIC_CDN_URL
ARG NEXT_PUBLIC_ASSET_CDN_URL
ARG NEXT_PUBLIC_DOCS_URL
ARG NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_INGEST_HOST
ARG NEXT_PUBLIC_OBS_PULL_HOST
ARG NEXT_PUBLIC_OBS_PULL_LATENCY_MS
ARG NEXT_PUBLIC_OBS_PLUGIN_SOURCES

ARG APP
RUN [ -f "apps/$APP/next.config.ts" ] || { echo "Set the build argument APP to a web app in apps/. It is '$APP'." >&2; exit 1; }
WORKDIR /app/apps/$APP
# Optional build secrets, never an ARG or ENV: those stay readable in the image
# history. SENTRY_AUTH_TOKEN uploads the source maps. With the same
# NEXT_SERVER_ACTIONS_ENCRYPTION_KEY in every build, server action ids stay the
# same, so a tab opened before a deploy can still save after it. Without it Next
# makes a new key for this build. Setup steps: docs/dokploy-deploy.md.
RUN --mount=type=secret,id=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY \
    --mount=type=secret,id=SENTRY_AUTH_TOKEN \
    for name in NEXT_SERVER_ACTIONS_ENCRYPTION_KEY SENTRY_AUTH_TOKEN; do \
      if [ -s "/run/secrets/$name" ]; then export "$name=$(cat "/run/secrets/$name")"; fi; \
    done; \
    if [ -n "$DOPPLER_TOKEN" ]; then doppler run --token "$DOPPLER_TOKEN" -- bun run build; exit; fi; \
    : "${SUPABASE_URL:?is missing, and so is DOPPLER_TOKEN}" "${SUPABASE_PUBLIC_KEY:?is missing}"; \
    if [ -n "$APP_ENV" ]; then \
      : "${WS_SERVER_URL:?is missing}" "${NEXT_PUBLIC_BASE_URL:?is missing}" \
        "${NEXT_PUBLIC_OVERLAY_URL:?is missing}" "${NEXT_PUBLIC_CDN_URL:?is missing}"; \
    fi; \
    NODE_ENV="${APP_ENV:-production}" bun run build

# ============================================
# Stage 3: Runner
# ============================================
FROM oven/bun:1.4.2 AS runner

WORKDIR /app

ENV NODE_ENV=production
ARG SENTRY_RELEASE
ENV SENTRY_RELEASE=$SENTRY_RELEASE
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
ENV NEXT_TELEMETRY_DISABLED=1

# Install Doppler CLI via official package repo
RUN apt-get update && apt-get install -y apt-transport-https ca-certificates curl gnupg && \
    curl -sLf --retry 3 --tlsv1.2 --proto "=https" 'https://packages.doppler.com/public/cli/gpg.DE2A7741A397C129.key' | gpg --dearmor -o /usr/share/keyrings/doppler-archive-keyring.gpg && \
    echo "deb [signed-by=/usr/share/keyrings/doppler-archive-keyring.gpg] https://packages.doppler.com/public/cli/deb/debian any-version main" | tee /etc/apt/sources.list.d/doppler-cli.list && \
    apt-get update && \
    apt-get -y install doppler && \
    rm -rf /var/lib/apt/lists/*

ARG APP
COPY --from=builder --chown=bun:bun /app/apps/$APP/public ./apps/$APP/public
COPY --from=builder --chown=bun:bun /app/apps/$APP/.next/standalone ./
COPY --from=builder --chown=bun:bun /app/apps/$APP/.next/static ./apps/$APP/.next/static

# The commit the health answer names (@repo/sentry/commit).
COPY --from=source /commit /commit

# `doppler run` keeps the last settings here, encrypted, and starts the app with
# them when Doppler doesn't answer. For the next container to have them too, mount
# a volume here (docs/dokploy-deploy.md). If it can't write, the app still starts.
RUN install -d -o bun -g bun -m 700 /home/bun/.doppler /home/bun/.doppler/fallback

USER bun

EXPOSE 3000

# Liveness only: the process answers on its own port. Swarm replaces a
# container that fails this, so it must never depend on Supabase or any other
# service being up. start-interval makes a fresh container count as healthy
# within seconds, so a deploy does not wait for the first 30 s check.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --start-interval=2s --retries=3 \
  CMD curl -fsS -o /dev/null "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1

# With DOPPLER_TOKEN set the app gets its settings from Doppler, and otherwise
# straight from its environment: Dokploy fills that in from Infisical
# (docs/dokploy-deploy.md).
ENTRYPOINT ["sh", "-c", "if [ -n \"$DOPPLER_TOKEN\" ]; then exec doppler run --no-exit-on-write-failure -- \"$@\"; else exec \"$@\"; fi", "start"]
WORKDIR /app/apps/$APP
CMD ["bun", "server.js"]
