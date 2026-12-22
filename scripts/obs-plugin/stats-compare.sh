#!/usr/bin/env bash
# SWIRL-238 side-by-side stats comparison: records the obs-websocket vendor
# events (vendor streamwizard-stats) of the old streamwizard-obs-stats
# plugin and of this plugin in one headless OBS in Docker, on the same
# scene collection (same source UUIDs) and the same script of actions,
# and compares them field by field.
#
# Usage: scripts/obs-plugin/stats-compare.sh [--seconds N] [--out DIR]
#        scripts/obs-plugin/stats-compare.sh --compare-only DIR
#   --seconds N      length of each recording (default 60)
#   --out DIR        where the recordings and the report go (default
#                    plugins/obs/build-stats-compare/<time>, git-ignored)
#   --compare-only DIR  no Docker: compare DIR/old and DIR/new again
#   SWIRL_OBS_TEST_IMAGE=<tag>     test image (default swl-obs-plugin-test:stats);
#                                  the compare image is
#                                  swl-obs-stats-compare:<same tag>, the
#                                  builder swl-obs-plugin-build:<same tag>
#   SWIRL_OLD_STATS_FIXTURE=<dir>  the old plugin built before
#                                  (scripts/obs-plugin/build-old-stats-plugin.sh);
#                                  default: built here into plugins/obs/build-old-stats
#   SWIRL_LOAD_TEST_TIMEOUT_S=<s>  how long to wait for OBS (default 120)
#
# Steps: builds the test image (plugins/obs/docker/Dockerfile --target
# test), a compare image on top of it with ffmpeg (the RTMP sink; the
# Dockerfile is not changed), the old plugin fixture; runs
# plugins/obs/docker/test/stats-compare-run.sh in one --rm container
# without a network (loopback only) and without published ports: a setup
# OBS builds the scene collection, then run OLD (old plugin installed, this
# one steps aside) and run NEW (old plugin removed) record for N seconds
# each; then plugins/obs/docker/test/stats_compare.py compares
# DIR/old with DIR/new, prints the report, writes DIR/report.txt and exits
# with its status (0 PASS, 1 FAIL). Touches no other container.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${SWIRL_OBS_TEST_IMAGE:-swl-obs-plugin-test:stats}"
TAG="${IMAGE##*:}"
COMPARE_IMAGE="swl-obs-stats-compare:$TAG"
SECONDS_RUN=60
OUT=""
COMPARE_ONLY=""

while [ $# -gt 0 ]; do
  case "$1" in
    --seconds) SECONDS_RUN="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --compare-only) COMPARE_ONLY="$2"; shift 2 ;;
    -h|--help) sed -n '2,33p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$SECONDS_RUN" in
  ''|*[!0-9]*) echo "--seconds must be a whole number of seconds" >&2; exit 2 ;;
esac
[ "$SECONDS_RUN" -ge 10 ] || { echo "--seconds must be at least 10" >&2; exit 2; }

COMPARE_PY="$REPO_ROOT/plugins/obs/docker/test/stats_compare.py"
if [ -n "$COMPARE_ONLY" ]; then
  exec python3 -B "$COMPARE_PY" "$COMPARE_ONLY/old" "$COMPARE_ONLY/new" --report "$COMPARE_ONLY/report.txt"
fi

if [ -z "$OUT" ]; then
  OUT="$REPO_ROOT/plugins/obs/build-stats-compare/$(date +%Y%m%d-%H%M%S)"
fi
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
if [ -e "$OUT/old" ] || [ -e "$OUT/new" ]; then
  echo "$OUT already has recordings; give another --out" >&2
  exit 2
fi

docker build \
  -f "$REPO_ROOT/plugins/obs/docker/Dockerfile" \
  --target test \
  -t "$IMAGE" \
  "$REPO_ROOT"

# The test image plus ffmpeg (all its libraries come with obs-studio). No
# build context.
docker build -t "$COMPARE_IMAGE" --build-arg "BASE=$IMAGE" - <<'EOF'
ARG BASE
FROM ${BASE}
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && ffmpeg -hide_banner -version | head -n 1
USER obs
EOF

FIXTURE="${SWIRL_OLD_STATS_FIXTURE:-}"
if [ -z "$FIXTURE" ]; then
  FIXTURE="$REPO_ROOT/plugins/obs/build-old-stats"
  SWIRL_OBS_BUILD_IMAGE="swl-obs-plugin-build:$TAG" \
    "$REPO_ROOT/scripts/obs-plugin/build-old-stats-plugin.sh" --out "$FIXTURE"
fi
[ -f "$FIXTURE/streamwizard-obs-stats.so" ] || { echo "no old plugin in $FIXTURE" >&2; exit 1; }
FIXTURE="$(cd "$FIXTURE" && pwd)"

NAME="swl-obs-stats-compare-$TAG-$(date +%Y%m%d-%H%M%S)-$$"
echo "[stats-compare] running $COMPARE_IMAGE as $NAME, $SECONDS_RUN s per run, output $OUT"
docker run --rm --init \
  --name "$NAME" \
  --network none \
  --shm-size 256m \
  -e SWIRL_LOAD_TEST_TIMEOUT_S="${SWIRL_LOAD_TEST_TIMEOUT_S:-120}" \
  -e SWIRL_STATS_COMPARE_SECONDS="$SECONDS_RUN" \
  -v "$FIXTURE:/opt/swirl-old-stats:ro" \
  -v "$OUT:/out" \
  --entrypoint /bin/bash \
  "$COMPARE_IMAGE" /opt/swirl-test/stats-compare-run.sh 2>&1 | tee "$OUT/run.txt"
status="${PIPESTATUS[0]}"
[ "$status" -eq 0 ] || { echo "[stats-compare] the recording run failed (exit $status); see $OUT/run.txt" >&2; exit 1; }

python3 -B "$COMPARE_PY" "$OUT/old" "$OUT/new" --report "$OUT/report.txt"
