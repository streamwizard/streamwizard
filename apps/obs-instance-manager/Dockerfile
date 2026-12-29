# syntax=docker/dockerfile:1.7

# Build context: the repository root.
#   docker build -f apps/obs-instance-manager/Dockerfile .

# The Selkies web client the viewer proxy serves (services/proxy/
# selkies-client-files.ts). Same release as the instance image installs
# (infra/obs-cloud-container/Dockerfile): bump both together, the client and the
# server speak one protocol version.
FROM debian:bookworm-slim AS selkies-web
ARG SELKIES_VERSION=2.2.1
ARG SELKIES_SHA256=4bc87969acf45951fbf6148b9d7e23717df58411e5a47d361b99b78842caaa8c
ADD --checksum=sha256:${SELKIES_SHA256} \
    https://github.com/selkies-project/selkies/releases/download/${SELKIES_VERSION}/selkies-${SELKIES_VERSION}-ubuntu24.04-amd64.deb \
    /tmp/selkies.deb
RUN dpkg-deb -x /tmp/selkies.deb /tmp/selkies \
 && web="$(find /tmp/selkies -type d -name selkies_web -path '*/site-packages/selkies/*' | head -n1)" \
 && test -f "$web/index.html" \
 && cp -a "$web" /selkies-web \
 && find /selkies-web \( -name '*.py' -o -name __pycache__ \) -prune -exec rm -rf {} +

# Only this app's dependencies and those of the @repo/* packages it uses, from
# the frozen lockfile of the workspace.
FROM oven/bun:1.4.2 AS deps
WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --filter '@repo/obs-instance-manager'

FROM oven/bun:1.4.2

RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./
# The shared packages it imports at runtime. A new @repo/* dependency needs a line
# here, and its folder in the paths of .github/workflows/obs-node-images.yml.
COPY --from=deps /app/packages/node-token ./packages/node-token
COPY --from=deps /app/packages/obs-node-contract ./packages/obs-node-contract
COPY --from=deps /app/packages/sentry ./packages/sentry
COPY --from=deps /app/apps/obs-instance-manager ./apps/obs-instance-manager
COPY --from=selkies-web /selkies-web ./selkies-web

WORKDIR /app/apps/obs-instance-manager

# The build an error in Sentry came from.
ARG SENTRY_RELEASE
ENV SENTRY_RELEASE=$SENTRY_RELEASE

EXPOSE 3000

CMD ["bun", "--preload", "./src/sentry.ts", "src/index.ts"]
