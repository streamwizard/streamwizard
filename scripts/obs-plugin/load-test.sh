#!/usr/bin/env bash
# SWIRL-25 load test: builds the StreamWizard OBS plugin against the cloud
# image's OBS (Ubuntu 24.04 + ppa:obsproject/obs-studio) and checks that an
# empty "StreamWizard" source loads in a headless OBS.
#
# Usage: scripts/obs-plugin/load-test.sh
#   SWIRL_OBS_TEST_IMAGE=<tag>   image tag (default swl-obs-plugin-test:local)
#   SWIRL_LOAD_TEST_TIMEOUT_S=<s> how long to wait for OBS (default 120)
#
# Runs one new container with a unique name and --rm, without a network
# (obs-websocket listens on the container's loopback only) and without
# published ports. Touches no other container. Needs Docker with BuildKit.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${SWIRL_OBS_TEST_IMAGE:-swl-obs-plugin-test:local}"
NAME="swl-obs-plugin-test-$(date +%Y%m%d-%H%M%S)-$$"

case "${1:-}" in
  -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; exit 2 ;;
esac

docker build \
  -f "$REPO_ROOT/plugins/obs/docker/Dockerfile" \
  --target test \
  -t "$IMAGE" \
  "$REPO_ROOT"

echo "[load-test] running $IMAGE as $NAME"
docker run --rm --init \
  --name "$NAME" \
  --network none \
  --shm-size 256m \
  -e SWIRL_LOAD_TEST_TIMEOUT_S="${SWIRL_LOAD_TEST_TIMEOUT_S:-120}" \
  "$IMAGE"
