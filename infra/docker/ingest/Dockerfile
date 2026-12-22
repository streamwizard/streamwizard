# syntax=docker/dockerfile:1
#
# The Rust ingest (crates/ingest, `ingest serve`): custom protocol on UDP
# 7000, SRT output for OBS on UDP 9000, OBS plugin connections on UDP 7001.
# Build from the repository root:
#
#   docker build -f infra/docker/ingest/Dockerfile --build-arg CARGO_JOBS=4 -t swl-ingest:local .
#
# --build-arg SWL_INGEST_VERSION=<tag> (CI: sha-<commit>, the image tag) is
# the version the ingest logs at the start (SWIRL-150); without it the
# binary logs <crate version>-dev.
#
# For local phone tests use infra/docker/ingest/docker-compose.local.yml
# (architecture §16).

# The oldest libsrt package this image may contain (SWIRL-203): Debian
# trixie's fix of CVE-2026-55869, a buffer overflow in every SRT listener
# before authentication (DSA-6450-1). Both stages check it in the RUN that
# installs libsrt, so a stale cached layer or an old base image fails the
# build instead of shipping the old library. A minimum, not an exact pin:
# Debian's next security update must still build. Raise it with every later
# libsrt advisory.
ARG LIBSRT_MIN_VERSION=1.5.4-1+deb13u1

# --- build -----------------------------------------------------------------
# Same Rust version as rust-toolchain.toml; digest pins: docs/live/dev/build-pinning.md.
FROM rust:1.100.1-trixie@sha256:d8efef4176c256ac3b3a94cb964ce570e37906df5a818b4e8a0993a886b5932f AS build
ARG LIBSRT_MIN_VERSION
# cargo jobs (--build-arg CARGO_JOBS=4 on a shared dev PC); empty: all cores.
ARG CARGO_JOBS=

# libsrt for crates/srt.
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
# rust-toolchain.toml is left out on purpose: it adds the Android targets,
# which the server image does not need.
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
# Read by the build (option_env!, crates/ingest/src/lib.rs VERSION). Declared
# here, not above: every RUN after an ARG misses the cache when its value
# changes, and the apt layer must not.
ARG SWL_INGEST_VERSION=

# The target cache is shared by every build of this file, from every git
# worktree (SWIRL-216). Cargo judges workspace crates fresh by file mtimes,
# and COPY keeps the context's mtimes: without the touch, a worktree whose
# sources are older than another worktree's last build got that build's
# binary (reproduced: cargo "Finished" in 0.1 s, other worktree's code).
# The touch makes the workspace crates always rebuild; dependencies stay
# cached. sharing=locked keeps a second build from writing target/ between
# this cargo build and the install.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target,sharing=locked \
    find crates -type f -exec touch {} + \
    && cargo build --release --locked ${CARGO_JOBS:+--jobs "$CARGO_JOBS"} -p ingest --bin ingest \
    && install -m 0755 target/release/ingest /usr/local/bin/ingest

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

COPY --from=build /usr/local/bin/ingest /usr/local/bin/ingest

USER ingest
WORKDIR /data
# The OBS-facing listeners (SWL_SRT_OUTPUT, SWL_PLUGIN_LISTEN) keep the
# ingest's loopback defaults, which nothing outside the container reaches.
# Set them to 0.0.0.0:<port> explicitly and publish those ports on a private
# host address only (127.0.0.1, LAN or tailnet IP), as the compose files do
# (SWIRL-134). Recording is off unless SWL_RECORD=1.
ENV SWL_LISTEN=0.0.0.0:7000 \
    SWL_OUTPUT_DIR=/data/recordings \
    RUST_LOG=info

# Custom protocol (phones), SRT output (OBS) and plugin connections (OBS
# plugin, SWL_PLUGIN_LISTEN). All UDP.
EXPOSE 7000/udp 9000/udp 7001/udp

# `ingest serve` ends every session and flushes recordings and traces on
# SIGTERM (the `docker stop` default) as on SIGINT (Ctrl-C).
ENTRYPOINT ["ingest"]
CMD ["serve"]
