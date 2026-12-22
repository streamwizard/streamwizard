#!/usr/bin/env bash
# Builds the old streamwizard-obs-stats-plugin for Linux as a test fixture
# (SWIRL-237 case f; SWIRL-238 reuses it for the side-by-side comparison).
#
# Usage: scripts/obs-plugin/build-old-stats-plugin.sh [--out DIR]
#   --out DIR                     where the fixture goes (default
#                                 plugins/obs/build-old-stats, git-ignored)
#   SWIRL_OLD_STATS_REPO=<dir>    the old plugin's checkout (default: the
#                                 directory streamwizard-obs-stats-plugin next to
#                                 the main checkout of this repository)
#   SWIRL_OBS_BUILD_IMAGE=<tag>   the builder image (default
#                                 swl-obs-plugin-build:stats); built here from
#                                 plugins/obs/docker/Dockerfile --target
#                                 builder (cached when the test image was built)
#
# Result in DIR:
#   streamwizard-obs-stats.so     the module
#   data/locale/en-US.ini         its data dir (from the old repo)
#   VERSION                       PROJECT_VERSION compiled in (buildspec.json)
#   SOURCE                        the old repo's commit (and "dirty" if so)
# Install it like the cloud does, per user:
#   ~/.config/obs-studio/plugins/streamwizard-obs-stats/bin/64bit/streamwizard-obs-stats.so
#   ~/.config/obs-studio/plugins/streamwizard-obs-stats/data/
#
# Not the old repo's CMake build (it wants the OBS plugin template's deps
# download and its own buildspec): one g++ call on plugin.cpp with a
# generated version.h, against the builder stage's libobs and
# obs-frontend-api (the PPA's OBS, the same the test image runs). The old
# repo is mounted read-only; nothing is written into it. The container runs
# with --rm and --network none.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$REPO_ROOT/plugins/obs/build-old-stats"
IMAGE="${SWIRL_OBS_BUILD_IMAGE:-swl-obs-plugin-build:stats}"

while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ -z "${SWIRL_OLD_STATS_REPO:-}" ]; then
  # In a worktree: go to the main checkout.
  common="$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir)"
  SWIRL_OLD_STATS_REPO="$(dirname "$(dirname "$common")")/streamwizard-obs-stats-plugin"
fi
OLD="$(cd "$SWIRL_OLD_STATS_REPO" && pwd)" || { echo "old plugin repo not found: $SWIRL_OLD_STATS_REPO" >&2; exit 1; }
for f in plugin.cpp buildspec.json deps/obs-websocket-api.h util/source-profiler.h data/locale/en-US.ini; do
  [ -f "$OLD/$f" ] || { echo "old plugin repo $OLD has no $f" >&2; exit 1; }
done
VERSION="$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$OLD/buildspec.json")"
case "$VERSION" in
  *[!0-9.]*|"") echo "unexpected version in $OLD/buildspec.json: '$VERSION'" >&2; exit 1 ;;
esac
SOURCE="$(git -C "$OLD" rev-parse HEAD 2>/dev/null || echo unknown)"
if [ -n "$(git -C "$OLD" status --porcelain 2>/dev/null)" ]; then
  SOURCE="$SOURCE dirty"
fi

echo "[old-stats] building the builder image $IMAGE"
docker build \
  -f "$REPO_ROOT/plugins/obs/docker/Dockerfile" \
  --target builder \
  -t "$IMAGE" \
  "$REPO_ROOT"

mkdir -p "$OUT"
rm -rf "$OUT/data" "$OUT/streamwizard-obs-stats.so" "$OUT/VERSION" "$OUT/SOURCE"
NAME="swl-old-stats-build-${IMAGE##*:}-$(date +%Y%m%d-%H%M%S)-$$"
echo "[old-stats] compiling $OLD (version $VERSION) in $NAME"
docker run --rm \
  --name "$NAME" \
  --network none \
  --user "$(id -u):$(id -g)" \
  -v "$OLD:/old:ro" \
  -v "$OUT:/out" \
  -e OLD_VERSION="$VERSION" \
  --entrypoint /bin/bash \
  "$IMAGE" -c '
set -euo pipefail
gen="$(mktemp -d)"
IFS=. read -r major minor patch <<<"$OLD_VERSION"
cat >"$gen/version.h" <<EOF
#pragma once
#define PROJECT_VERSION "$OLD_VERSION"
#define PROJECT_VERSION_MAJOR ${major:-0}
#define PROJECT_VERSION_MINOR ${minor:-0}
#define PROJECT_VERSION_PATCH ${patch:-0}
EOF
# Not pkg-config --cflags libobs: it is C only (-std=gnu17 -Werror).
# deps/ for <obs-websocket-api.h>; "util/source-profiler.h" and
# "version.h" are quoted includes: /old first, then $gen.
g++ -std=c++17 -O2 -fPIC -shared -fvisibility=default \
  -Wall -Wno-unused-parameter \
  -I"$gen" -I/usr/include/obs -I/old/deps -DHAVE_OBSCONFIG_H \
  -o /out/streamwizard-obs-stats.so /old/plugin.cpp \
  -Wl,-z,defs -lobs -lobs-frontend-api
mkdir -p /out/data
cp -r /old/data/. /out/data/
nm -D --defined-only /out/streamwizard-obs-stats.so | grep -q " obs_module_post_load$"
echo "[old-stats] linked: $(ldd /out/streamwizard-obs-stats.so | grep -E "libobs|frontend" | tr -s " \t" " " | tr "\n" ";")"
'
echo "$VERSION" >"$OUT/VERSION"
echo "$SOURCE" >"$OUT/SOURCE"
echo "[old-stats] OK: $OUT/streamwizard-obs-stats.so (version $VERSION, source $SOURCE)"
