#!/usr/bin/env bash
# SWIRL-236 / SWIRL-237 stats test: builds the StreamWizard OBS plugin
# against the cloud image's OBS (Ubuntu 24.04 + ppa:obsproject/obs-studio)
# and checks, in a headless OBS started several times, the obs-websocket
# vendor events SourceStats / OutputStats and the settings (config file,
# GetStatus / SetEnabled, the old plugin installed next to it):
# plugins/obs/docker/test/stats-run.sh and stats_test.py, cases a to f.
#
# Usage: scripts/obs-plugin/stats-test.sh
#   SWIRL_OBS_TEST_IMAGE=<tag>     image tag (default swl-obs-plugin-test:stats);
#                                  the builder image gets the same tag
#                                  (swl-obs-plugin-build:<tag>)
#   SWIRL_OLD_STATS_FIXTURE=<dir>  the old plugin built before
#                                  (scripts/obs-plugin/build-old-stats-plugin.sh
#                                  --out <dir>); default: built here into
#                                  plugins/obs/build-old-stats
#   SWIRL_LOAD_TEST_TIMEOUT_S=<s>  how long to wait for OBS (default 120)
#   SWIRL_STATS_TEST_SECONDS=<s>   how long to collect events (default 10)
#
# Runs one new container with a unique name and --rm, without a network
# (obs-websocket listens on the container's loopback only) and without
# published ports (plus one --rm --network none container for the fixture
# build). Touches no other container. Needs Docker with BuildKit.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${SWIRL_OBS_TEST_IMAGE:-swl-obs-plugin-test:stats}"
# The image tag is part of the name (e.g. swirl-236 for a ticket's image).
NAME="swl-obs-plugin-stats-${IMAGE##*:}-$(date +%Y%m%d-%H%M%S)-$$"

case "${1:-}" in
  -h|--help) sed -n '2,26p' "$0"; exit 0 ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; exit 2 ;;
esac

docker build \
  -f "$REPO_ROOT/plugins/obs/docker/Dockerfile" \
  --target test \
  -t "$IMAGE" \
  "$REPO_ROOT"

FIXTURE="${SWIRL_OLD_STATS_FIXTURE:-}"
if [ -z "$FIXTURE" ]; then
  FIXTURE="$REPO_ROOT/plugins/obs/build-old-stats"
  SWIRL_OBS_BUILD_IMAGE="swl-obs-plugin-build:${IMAGE##*:}" \
    "$REPO_ROOT/scripts/obs-plugin/build-old-stats-plugin.sh" --out "$FIXTURE"
fi
[ -f "$FIXTURE/streamwizard-obs-stats.so" ] || { echo "no old plugin in $FIXTURE" >&2; exit 1; }
FIXTURE="$(cd "$FIXTURE" && pwd)"

echo "[stats-test] running $IMAGE as $NAME (old plugin fixture $FIXTURE)"
docker run --rm --init \
  --name "$NAME" \
  --network none \
  --shm-size 256m \
  -e SWIRL_LOAD_TEST_TIMEOUT_S="${SWIRL_LOAD_TEST_TIMEOUT_S:-120}" \
  -e SWIRL_STATS_TEST_SECONDS="${SWIRL_STATS_TEST_SECONDS:-10}" \
  -v "$FIXTURE:/opt/swirl-old-stats:ro" \
  --entrypoint /bin/bash \
  "$IMAGE" /opt/swirl-test/stats-run.sh
