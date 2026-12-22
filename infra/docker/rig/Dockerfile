# syntax=docker/dockerfile:1
#
# SWIRL-214: the dev-only image of a test rig (scripts/dev/rig.sh,
# infra/docker/rig/docker-compose.yml). It holds the `ingest` binary plus two
# examples from crates/ingest/examples:
#
#   ingest       `ingest serve`, as in infra/docker/ingest/Dockerfile
#   fake-phone   streams an H.264 + AAC fixture like the app
#   srt-dump     pulls the SRT output as OBS would (rig-srt-pull wraps it)
#
# Never a production image: infra/docker/ingest/Dockerfile stays the only one, and
# this file does not change what it contains. Built by rig.sh from the
# calling worktree:
#
#   docker build -f infra/docker/rig/Dockerfile --build-arg RIG_ID=<id> -t swl-rig:<id> .
#
# Same base images, libsrt minimum-version check and non-root user as
# infra/docker/ingest/Dockerfile. One difference: the cargo target cache is per
# rig (cache id swl-rig-target-<RIG_ID>), not the shared /src/target of the
# production image. Cargo decides freshness of workspace crates by file
# mtimes; with one cache for several worktrees, a worktree whose files are
# older than another worktree's last build gets that other build's binary
# (reproduced in SWIRL-216; infra/docker/ingest/Dockerfile now touches crates/
# before the build instead). The registry cache is shared (it is keyed by
# crate version).

# The oldest libsrt package this image may contain: the same minimum as
# infra/docker/ingest/Dockerfile (SWIRL-203, CVE-2026-55869). Raise both together.
ARG LIBSRT_MIN_VERSION=1.5.4-1+deb13u1

# --- build -----------------------------------------------------------------
# Same Rust version as rust-toolchain.toml; digest pins: docs/live/dev/build-pinning.md.
FROM rust:1.100.1-trixie@sha256:d8efef4176c256ac3b3a94cb964ce570e37906df5a818b4e8a0993a886b5932f AS build
ARG LIBSRT_MIN_VERSION
# Rig id: names the cargo target cache.
ARG RIG_ID=default
# Parallel cargo jobs (empty: cargo's default, all cores). rig.sh sets 8
# while another session holds the `heavy` lock.
ARG RIG_CARGO_JOBS=

RUN apt-get update \
    && apt-get install -y --no-install-recommends libsrt-openssl-dev \
    && rm -rf /var/lib/apt/lists/* \
    && for pkg in libsrt-openssl-dev libsrt1.5-openssl; do \
         v="$(dpkg-query -W -f='${Version}' "$pkg")"; \
         if ! dpkg --compare-versions "$v" ge "$LIBSRT_MIN_VERSION"; then \
           echo "error: $pkg '$v' is older than $LIBSRT_MIN_VERSION (CVE-2026-55869, SWIRL-203)" >&2; \
           exit 1; \
         fi; \
         echo "$pkg $v (minimum $LIBSRT_MIN_VERSION)"; \
       done

WORKDIR /src
# rust-toolchain.toml is left out on purpose (Android targets), as in
# infra/docker/ingest/Dockerfile.
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates

RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,id=swl-rig-target-${RIG_ID},target=/src/target \
    cargo build --release --locked ${RIG_CARGO_JOBS:+--jobs "$RIG_CARGO_JOBS"} -p ingest \
        --bin ingest --example fake-phone --example srt-dump \
    && install -m 0755 target/release/ingest /usr/local/bin/ingest \
    && install -m 0755 target/release/examples/fake-phone /usr/local/bin/fake-phone \
    && install -m 0755 target/release/examples/srt-dump /usr/local/bin/srt-dump

# --- runtime ---------------------------------------------------------------
FROM debian:trixie-slim@sha256:353279db7fe205451ab3aaf24621c31ce51c344b72fc8a1e9e8003dc03833747
ARG LIBSRT_MIN_VERSION

RUN apt-get update \
    && apt-get install -y --no-install-recommends libsrt1.5-openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && v="$(dpkg-query -W -f='${Version}' libsrt1.5-openssl)" \
    && if ! dpkg --compare-versions "$v" ge "$LIBSRT_MIN_VERSION"; then \
         echo "error: libsrt1.5-openssl '$v' is older than $LIBSRT_MIN_VERSION (CVE-2026-55869, SWIRL-203)" >&2; \
         exit 1; \
       fi \
    && echo "libsrt1.5-openssl $v (minimum $LIBSRT_MIN_VERSION)"

RUN useradd --system --uid 10001 --user-group --home-dir /data --shell /usr/sbin/nologin ingest \
    && mkdir -p /data/recordings /data/traces \
    && chown -R ingest:ingest /data

COPY --from=build /usr/local/bin/ingest /usr/local/bin/fake-phone /usr/local/bin/srt-dump /usr/local/bin/
COPY infra/docker/rig/rig-srt-pull /usr/local/bin/rig-srt-pull
# The fake phone's built-in default fixture (a 5 s clip; its path is fixed
# at compile time). The rig's phone service streams the sync fixture from
# ~/.cache instead.
COPY crates/ingest/tests/fixtures/av.h264 crates/ingest/tests/fixtures/av.aac /src/crates/ingest/tests/fixtures/

USER ingest
WORKDIR /data
ENV SWL_LISTEN=0.0.0.0:7000 \
    SWL_OUTPUT_DIR=/data/recordings \
    RUST_LOG=info

EXPOSE 7000/udp 9000/udp 7001/udp

ENTRYPOINT ["ingest"]
CMD ["serve"]
