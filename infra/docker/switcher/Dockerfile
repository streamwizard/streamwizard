# syntax=docker/dockerfile:1
#
# The auto scene switcher (crates/switcher, architecture §17, SWIRL-487).
# Build from the repository root:
#
#   docker build -f infra/docker/switcher/Dockerfile --build-arg CARGO_JOBS=4 -t swl-switcher:local .
#
# Env (no defaults for the first three):
#   WS_SERVER_URL            ws-server base, ws:// or wss://
#   REST_API_URL             rest-api base (its /internal/auto-switcher routes)
#   WS_SERVICE_SIGNING_JWK   secret: obs-auto-switcher's Ed25519 private JWK, or
#                            its key in Infisical KMS: INFISICAL_KMS_URL,
#                            KMS_KEY_ID, KMS_CLIENT_ID, KMS_CLIENT_SECRET (secret)
#   NODE_ENV                 `staging` or `production`: named in every token
#   SWITCHER_DRY_RUN         on unless 0/false/off/no; dry run never switches
#   SWITCHER_HEALTH_LISTEN   /health, default 127.0.0.1:8097 (`off` disables)
#   RUST_LOG                 default info
#   SENTRY_DSN               crash reports (crates/crash-reports), off when empty

# --- build -----------------------------------------------------------------
# Same Rust version as rust-toolchain.toml; digest pins: docs/live/dev/build-pinning.md.
FROM rust:1.100.1-trixie@sha256:d8efef4176c256ac3b3a94cb964ce570e37906df5a818b4e8a0993a886b5932f AS build
# cargo jobs (--build-arg CARGO_JOBS=4 on a shared dev PC); empty: all cores.
ARG CARGO_JOBS=

WORKDIR /src
# rust-toolchain.toml is left out on purpose: it adds the Android targets.
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates

# Its own target cache (not the ingest's: a switcher build must not hold
# an ingest build waiting on the lock). The touch makes the workspace
# crates always rebuild, dependencies stay cached (SWIRL-216).
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,id=swl-switcher-target,target=/src/target,sharing=locked \
    find crates -type f -exec touch {} + \
    && cargo build --release --locked ${CARGO_JOBS:+--jobs "$CARGO_JOBS"} -p switcher --bin switcher \
    && install -m 0755 target/release/switcher /usr/local/bin/switcher

# --- commit ----------------------------------------------------------------
# The commit this was built from, for /health. The brackets make .git optional.
FROM debian:trixie-slim@sha256:353279db7fe205451ab3aaf24621c31ce51c344b72fc8a1e9e8003dc03833747 AS commit
WORKDIR /src
COPY .gi[t] ./.git/
COPY scripts/docker/source-commit.sh /usr/local/bin/
RUN source-commit.sh > /commit

# --- runtime ---------------------------------------------------------------
FROM debian:trixie-slim@sha256:353279db7fe205451ab3aaf24621c31ce51c344b72fc8a1e9e8003dc03833747

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --system --uid 10002 --user-group --no-create-home --shell /usr/sbin/nologin switcher
# Feed recordings (SWITCHER_FEED_LOG, SWIRL-484): a named volume copies this owner.
RUN mkdir /feed && chown switcher:switcher /feed

COPY --from=build /usr/local/bin/switcher /usr/local/bin/switcher
COPY --from=commit /commit /commit

USER switcher
ENV RUST_LOG=info
# The commit on the errors in Sentry (app-images.yml); last, so it costs no cache.
ARG SENTRY_RELEASE=
ENV SENTRY_RELEASE=$SENTRY_RELEASE

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 CMD ["switcher", "health"]

# Ends on SIGTERM (the `docker stop` default) as on SIGINT.
ENTRYPOINT ["switcher"]
