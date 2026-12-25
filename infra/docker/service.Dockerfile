# The image of one of the Bun services. The build argument APP says which: the
# name of its folder in apps/. The build context is the repository root:
#
#   docker build -f infra/docker/service.Dockerfile --build-arg APP=rest-api .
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
# Stage 2: Dependencies
# ============================================
# Copy the whole monorepo and install with the frozen lockfile. Copying the
# full repo (instead of enumerating every workspace package.json) keeps this
# resilient when apps or packages are added — no Dockerfile edits required.
# Note: do NOT pass --production here. Combined with --frozen-lockfile, Bun
# re-resolves the tree without devDependencies, which no longer matches the
# committed lockfile and fails with "lockfile had changes, but lockfile is frozen".
FROM oven/bun:1.4.2 AS deps

WORKDIR /app

COPY --from=source /app .
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# Below the install, so the services share that layer.
ARG APP
RUN [ -f "apps/$APP/src/index.ts" ] || { echo "Set the build argument APP to a service in apps/. It is '$APP'." >&2; exit 1; }

# ============================================
# Stage 3: Runner
# ============================================
FROM oven/bun:1.4.2 AS runner

WORKDIR /app

# Install Doppler CLI via official package repo
RUN apt-get update && apt-get install -y apt-transport-https ca-certificates curl gnupg && \
    curl -sLf --retry 3 --tlsv1.2 --proto "=https" 'https://packages.doppler.com/public/cli/gpg.DE2A7741A397C129.key' | gpg --dearmor -o /usr/share/keyrings/doppler-archive-keyring.gpg && \
    echo "deb [signed-by=/usr/share/keyrings/doppler-archive-keyring.gpg] https://packages.doppler.com/public/cli/deb/debian any-version main" | tee /etc/apt/sources.list.d/doppler-cli.list && \
    apt-get update && apt-get -y install doppler && \
    rm -rf /var/lib/apt/lists/*

# Everything is copied from the deps stage (not the build context) so the
# installed node_modules survive — Bun keeps workspace symlinks and per-app
# dependencies in each package's/app's local node_modules, and .dockerignore
# would otherwise strip them from a build-context copy.

# Hoisted dependencies + workspace root marker (no bun.lock — nothing installs
# at runtime; module resolution only walks node_modules)
COPY --from=deps --chown=bun:bun /app/node_modules ./node_modules
COPY --from=deps --chown=bun:bun /app/package.json ./

# All shared packages (with their node_modules) — apps import these at runtime
COPY --from=deps --chown=bun:bun /app/packages ./packages

# Only this app (with its node_modules) — not the other apps
ARG APP
COPY --from=deps --chown=bun:bun /app/apps/$APP ./apps/$APP

WORKDIR /app/apps/$APP

# Stamps every Sentry event with the build it came from, so an issue can be
# tied to a deploy and source maps resolve against the right bundle. Dokploy
# must pass this as a build arg (the git SHA). Unset is harmless — events
# simply carry no release, which is the behaviour before this existed.
ARG SENTRY_RELEASE
ENV SENTRY_RELEASE=$SENTRY_RELEASE

# The commit the health answer names (@repo/sentry/commit).
COPY --from=source /commit /commit

# `doppler run` keeps the last settings here, encrypted, and starts the app with
# them when Doppler doesn't answer. For the next container to have them too, mount
# a volume here (docs/dokploy-deploy.md). If it can't write, the app still starts.
RUN install -d -o bun -g bun -m 700 /home/bun/.doppler /home/bun/.doppler/fallback

USER bun

# Liveness only: the process answers on its own port. Swarm replaces a
# container that fails this, so it must never depend on Supabase or any other
# service being up. start-interval makes a fresh container count as healthy
# within seconds, so a deploy does not wait for the first 30 s check.
# The `health` script of the app curls its port.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --start-interval=2s --retries=3 \
  CMD bun run --silent health || exit 1

# With DOPPLER_TOKEN set the app gets its settings from Doppler, and otherwise
# straight from its environment: Dokploy fills that in from Infisical
# (docs/dokploy-deploy.md).
ENTRYPOINT ["sh", "-c", "if [ -n \"$DOPPLER_TOKEN\" ]; then exec doppler run --no-exit-on-write-failure -- \"$@\"; else exec \"$@\"; fi", "start"]
CMD ["bun", "run", "start"]
