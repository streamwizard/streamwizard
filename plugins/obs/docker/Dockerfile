# syntax=docker/dockerfile:1
#
# StreamWizard Live OBS plugin (plugins/obs): build it against the same
# OBS the cloud image runs (Ubuntu 24.04 + ppa:obsproject/obs-studio, see
# obs-cloud-container/Dockerfile), and load-test it in a headless OBS.
# Build context is the repository root (it needs Cargo.* and crates/);
# Dockerfile.dockerignore next to this file replaces the root .dockerignore
# (BuildKit, the default builder).
#
#   docker build -f plugins/obs/docker/Dockerfile --target builder -t swl-obs-plugin-build:local .
#   scripts/obs-plugin/load-test.sh        # builds --target test and runs it
#   scripts/obs-plugin/rig-obs-bench.sh    # builds --target rig (SWIRL-215)
#
# The PPA's OBS version floats (as in the cloud image): the builder and test
# stages fail when it is not the line in plugins/obs/SUPPORTED_OBS
# (SWIRL-249). The Rust toolchain is the channel pinned in rust-toolchain.toml.
#
# OBS_BASE: the builder's base image. Default: Ubuntu 24.04, which gets
# obs-studio from the PPA. scripts/obs-plugin/build-artefact.sh (SWIRL-239)
# passes the cloud OBS image instead: its obs-studio already carries the
# libobs headers and CMake package, so the plugin builds against exactly the
# OBS that loads it, even after the PPA has dropped that version.
ARG OBS_BASE=ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18

# --- builder -----------------------------------------------------------------
FROM ${OBS_BASE} AS builder
USER root
ENV DEBIAN_FRONTEND=noninteractive

# libobs headers, libobs.so and its CMake package come from the PPA's
# obs-studio package (SWIRL-260). The PPA has no libobs-dev: that name gives
# Ubuntu's own 30.0.2, older than the OBS the test stage and the cloud image
# run. The dpkg check fails the build if the headers are not the PPA's.
# A base that has obs-studio keeps its own: it is not installed again, and
# the build fails if installing the other packages changed its version.
RUN obs_before="$(dpkg-query -W -f='${Version}' obs-studio 2>/dev/null || true)" \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
        ca-certificates curl software-properties-common gpg-agent \
 && add-apt-repository -y ppa:obsproject/obs-studio \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
        build-essential cmake ninja-build pkg-config \
        ${obs_before:+--no-upgrade} obs-studio libsimde-dev \
        libavcodec-dev libavutil-dev libswresample-dev \
 && dpkg -S /usr/include/obs/obs-config.h | grep -q '^obs-studio:' \
 && dpkg-query -W -f='${Version}\n' obs-studio | grep obsproject \
 && if [ -n "$obs_before" ]; then \
      test "$(dpkg-query -W -f='${Version}' obs-studio)" = "$obs_before" \
      || { echo "error: obs-studio of the base image changed from $obs_before" >&2; exit 1; }; \
    fi \
 && echo "libobs headers: $(pkg-config --modversion libobs)" \
 && rm -rf /var/lib/apt/lists/*
# SWIRL-249: fail on an OBS line the plugin does not support. The PPA keeps
# only its newest obs-studio, so an apt pin would stop resolving: check instead.
COPY plugins/obs/SUPPORTED_OBS /etc/swirl/SUPPORTED_OBS
RUN obs="$(dpkg-query -W -f='${Version}' obs-studio)" supported="$(tr -d '[:space:]' < /etc/swirl/SUPPORTED_OBS)" \
 && case "$obs" in "$supported".*) echo "OBS $obs (supported line $supported)" ;; \
      *) echo "error: obs-studio $obs is not the supported OBS $supported (plugins/obs/SUPPORTED_OBS). To move OBS: plugins/obs/README.md, \"Moving to a new OBS version\"." >&2; exit 1 ;; \
    esac

# Rust: the channel from rust-toolchain.toml, minimal profile, host target
# only. The file itself stays out of /src, or rustup would also install its
# Android targets and components on the first cargo call.
# rustup-init is a pinned release checked against its SHA-256 from
# https://static.rust-lang.org/rustup/archive/<version>/x86_64-unknown-linux-gnu/rustup-init.sha256
# (SWIRL-510; update both lines together, docs/live/dev/build-pinning.md).
# x86_64 only: the plugin is built for the x86_64 cloud OBS.
ARG RUSTUP_VERSION=1.29.4
ARG RUSTUP_SHA256=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13
ENV RUSTUP_HOME=/opt/rustup \
    CARGO_HOME=/opt/cargo \
    PATH=/opt/cargo/bin:$PATH
COPY rust-toolchain.toml /tmp/rust-toolchain.toml
RUN channel="$(sed -n 's/^channel *= *"\([^"]*\)".*/\1/p' /tmp/rust-toolchain.toml)" \
 && test -n "$channel" \
 && curl --proto '=https' --tlsv1.2 -sSf -o /tmp/rustup-init \
      "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init" \
 && echo "${RUSTUP_SHA256}  /tmp/rustup-init" | sha256sum -c - \
 && chmod +x /tmp/rustup-init \
 && /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain "$channel" \
 && rm /tmp/rustup-init \
 && rustc --version && cargo --version

WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates

# Licence and closed-crate gates (SWIRL-223) on the core's dependency graph,
# before it compiles. Only the script is copied (not the rest of
# plugins/obs), so editing other plugin files does not rebuild the core.
# At its repository path: the script finds the workspace root from its own
# location.
COPY plugins/obs/tools/core-gates.sh ./plugins/obs/tools/core-gates.sh
RUN --mount=type=cache,target=/opt/cargo/registry \
    bash plugins/obs/tools/core-gates.sh --target x86_64-unknown-linux-gnu

# The cargo target cache. Default: the id BuildKit gives a cache mount
# without one (its target path), i.e. the cache every build of this file
# has always used. The rig build (scripts/dev/rig.sh obs build, SWIRL-215)
# gives a cache of its own per rig: cargo judges workspace crates fresh by
# file mtimes, so with one cache for several worktrees a worktree whose
# sources are older than another worktree's last build gets that build's
# libffi.a (SWIRL-216; infra/docker/rig/Dockerfile does the same for the ingest).
ARG SWIRL_TARGET_CACHE=/src/target
# The Rust core as a staticlib (libffi.a), prebuilt so the CMake step does
# not need cargo.
RUN --mount=type=cache,target=/opt/cargo/registry \
    --mount=type=cache,id=${SWIRL_TARGET_CACHE},target=/src/target \
    cargo rustc --locked --release -p ffi --crate-type staticlib \
 && install -D -m 0644 target/release/libffi.a /out/core/libffi.a

# Which ctest tests run: all (default, the load test and every other build)
# or no-realtime (the rig build): everything but swirl-decode-test and
# swirl-decode-trace-test, which run the decode pipeline against the wall
# clock and fail on slack asserts while other sessions load the machine
# (SWIRL-215: 4 failures in one day). swirl-media-test and swirl-conn-test
# are pure logic and still run. none: no ctest (the full stack's plugin
# build, infra/docker/full-stack/up.sh, which runs on every stack start).
ARG SWIRL_CTEST=all
# Not docker/ (test and rig scripts): editing those must not rebuild the
# plugin and re-run its real-time ctest. The grep on the module checks that
# the custom source icon is compiled in (SWIRL-260: libobs 32.2 or newer,
# which the PPA has): the icon path is in the .so only then.
COPY --exclude=docker plugins/obs ./plugins/obs
RUN case "$SWIRL_CTEST" in \
      all) ctest_skip="" ;; \
      no-realtime) ctest_skip='^(swirl-decode-test|swirl-decode-trace-test)$' ;; \
      none) ;; \
      *) echo "error: SWIRL_CTEST must be all, no-realtime or none, got '$SWIRL_CTEST'" >&2; exit 1 ;; \
    esac \
 && dpkg-query -W -f='${Version}\n' obs-studio > /out/obs-version \
 && cmake -S plugins/obs -B /build -G Ninja \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_INSTALL_PREFIX=/usr \
        -DSWIRL_CORE_LIB=/out/core/libffi.a \
 && cmake --build /build \
 && if [ -n "$ctest_skip" ]; then echo "ctest: SWIRL_CTEST=$SWIRL_CTEST, skipping $ctest_skip"; fi \
 && if [ "$SWIRL_CTEST" = none ]; then echo "ctest: SWIRL_CTEST=none, skipped"; \
    else ctest --test-dir /build --output-on-failure ${ctest_skip:+-E "$ctest_skip"}; fi \
 && DESTDIR=/out/install cmake --install /build --strip \
 && test -f /out/install/usr/lib/x86_64-linux-gnu/obs-plugins/streamwizard-live.so \
 && test -f /out/install/usr/share/obs/obs-plugins/streamwizard-live/locale/en-US.ini \
 && test -f /out/install/usr/share/obs/obs-plugins/streamwizard-live/icons/streamwizard-dark.png \
 && test -f /out/install/usr/share/obs/obs-plugins/streamwizard-live/icons/streamwizard-light.png \
 && grep -q 'icons/streamwizard-dark.png' /out/install/usr/lib/x86_64-linux-gnu/obs-plugins/streamwizard-live.so \
 && find /out/install -type f

# --- test: headless OBS + load test ----------------------------------------
FROM ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18 AS test
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
        ca-certificates software-properties-common gpg-agent \
 && add-apt-repository -y ppa:obsproject/obs-studio \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
        obs-studio \
        xvfb xauth dbus \
        libgl1-mesa-dri libegl-mesa0 libglx-mesa0 \
        fonts-dejavu-core \
        python3 python3-websockets \
 && apt-get purge -y software-properties-common gpg-agent \
 && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*
# The same OBS line check as the builder (SWIRL-249).
COPY plugins/obs/SUPPORTED_OBS /etc/swirl/SUPPORTED_OBS
RUN obs="$(dpkg-query -W -f='${Version}' obs-studio)" supported="$(tr -d '[:space:]' < /etc/swirl/SUPPORTED_OBS)" \
 && case "$obs" in "$supported".*) echo "OBS $obs (supported line $supported)" ;; \
      *) echo "error: obs-studio $obs is not the supported OBS $supported (plugins/obs/SUPPORTED_OBS). To move OBS: plugins/obs/README.md, \"Moving to a new OBS version\"." >&2; exit 1 ;; \
    esac

# Same places as the PPA's own plugins (and the cloud image's extra plugins):
# /usr/lib/x86_64-linux-gnu/obs-plugins/<module>.so and
# /usr/share/obs/obs-plugins/<module>/.
COPY --from=builder /out/install/usr/ /usr/
# The module links the FFmpeg the PPA's OBS links (libavcodec/libavutil/
# libswresample from Ubuntu, installed with obs-studio; libobs links
# libswresample itself): every library must resolve.
RUN ldd /usr/lib/x86_64-linux-gnu/obs-plugins/streamwizard-live.so | tee /dev/stderr | grep -E 'libav(codec|util)' \
 && ldd /usr/lib/x86_64-linux-gnu/obs-plugins/streamwizard-live.so | grep -q 'libswresample' \
 && ! ldd /usr/lib/x86_64-linux-gnu/obs-plugins/streamwizard-live.so | grep -q 'not found' \
 && ldd /usr/lib/x86_64-linux-gnu/obs-plugins/obs-ffmpeg.so | grep -E 'libav(codec|util)'

RUN userdel -r ubuntu 2>/dev/null || true; \
    useradd -u 1000 -m -d /home/obs -s /bin/bash obs
COPY plugins/obs/docker/test/ /opt/swirl-test/
RUN chmod 0755 /opt/swirl-test/run.sh

USER obs
WORKDIR /home/obs
ENTRYPOINT ["/opt/swirl-test/run.sh"]

# --- rig: long-running headless OBS for A/V sync recordings (SWIRL-215) ----
# The test stage plus a seeding entrypoint and an obs-websocket driver
# (rig.py, reuses load_test.py's client). obs-websocket listens on the
# container's own interfaces (4455, or SWIRL_RIG_WS_PORT); the image
# publishes nothing: run it with --network none (driven by docker exec) or
# on a private Docker network, never with a published port. See
# plugins/obs/docker/rig/entrypoint.sh for the env vars and mounts.
#
#   docker build -f plugins/obs/docker/Dockerfile --target rig -t swl-obs-rig:local .
FROM test AS rig
USER root
# mesa-utils: glxinfo, to report the GL renderer (software or not).
RUN apt-get update \
 && apt-get install -y --no-install-recommends mesa-utils \
 && rm -rf /var/lib/apt/lists/*
COPY plugins/obs/docker/rig/ /opt/swirl-rig/
RUN chmod 0755 /opt/swirl-rig/entrypoint.sh /opt/swirl-rig/rig.py \
 && ln -s /opt/swirl-rig/rig.py /usr/local/bin/rig \
 && install -d -o obs -g obs -m 0755 /rec \
 && python3 -B /opt/swirl-rig/test_rig.py
USER obs
WORKDIR /home/obs
ENTRYPOINT ["/opt/swirl-rig/entrypoint.sh"]

# --- install: only the installed plugin, for `--output type=local` ----------
# scripts/obs-plugin/build-artefact.sh exports this and packs it as the
# cloud image's plugin artefact (SWIRL-239). obs-version: the obs-studio package it was built against.
FROM scratch AS install
COPY --from=builder /out/install/usr/ /usr/
COPY --from=builder /out/obs-version /obs-version
