#!/usr/bin/env bash
# SWIRL-239: build the StreamWizard Live OBS plugin for the cloud OBS image
# as one artefact, named after its plugin version and OBS version.
#
# Usage: scripts/obs-plugin/build-artefact.sh [--obs-image IMAGE] [--out DIR]
#   --obs-image IMAGE  cloud OBS image to build against and for
#                      (default ghcr.io/streamwizard/obs-cloud-container:latest)
#   --out DIR          where the tarball goes (default dist/obs-plugin here)
#   SWIRL_CTEST=all|no-realtime|none  plugin ctest (default no-realtime:
#                      the wall-clock decode tests fail under load, SWIRL-215;
#                      see the Dockerfile's builder stage)
#
# The plugin builds inside IMAGE itself (Dockerfile build arg OBS_BASE), so
# its libobs headers are those of the OBS that loads it. The build fails
# before it starts when IMAGE's OBS is not the supported major.minor in
# plugins/obs/SUPPORTED_OBS.
# Output: streamwizard-live-<plugin>-obs<obs>-linux-x86_64.tar.gz, OBS's
# per-user plugin layout (streamwizard-live/bin/64bit/streamwizard-live.so,
# streamwizard-live/data/) plus streamwizard-live/BUILD-INFO. The tarball's
# path is the only line on stdout; progress goes to stderr.
# infra/docker/full-stack/up.sh uses this for the local cloud OBS. CI (SWIRL-131):
# run this script as the job when CI exists.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# The supported OBS line (SWIRL-249): plugins/obs/README.md, "Supported
# OBS versions and systems" (SWIRL-248). The plugin Dockerfile checks it too.
SUPPORTED_OBS="$(tr -d '[:space:]' < "$REPO_ROOT/plugins/obs/SUPPORTED_OBS")"
image=ghcr.io/streamwizard/obs-cloud-container:latest
out="$REPO_ROOT/dist/obs-plugin"
die() { echo "error: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --obs-image) [ $# -ge 2 ] || die "--obs-image needs a value"; image="$2"; shift 2 ;;
    --out) [ $# -ge 2 ] || die "--out needs a value"; out="$2"; shift 2 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

# One workspace version for the whole repo, read the way CMakeLists.txt does.
plugin_version="$(sed -n 's/^version = "\([0-9]*\.[0-9]*\.[0-9]*\)"$/\1/p' "$REPO_ROOT/Cargo.toml" | head -n1)"
[ -n "$plugin_version" ] || die "no workspace version in $REPO_ROOT/Cargo.toml"

obs_version="$(docker run --rm --entrypoint dpkg-query "$image" -W -f='${Version}' obs-studio)" \
  || die "no obs-studio package in $image"
obs_mm="$(echo "$obs_version" | cut -d. -f1,2)"
[ "$obs_mm" = "$SUPPORTED_OBS" ] \
  || die "$image runs OBS $obs_version; the plugin supports OBS $SUPPORTED_OBS (plugins/obs/SUPPORTED_OBS; to move OBS: plugins/obs/README.md, \"Moving to a new OBS version\")"
image_id="$(docker image inspect -f '{{.Id}}' "$image")"

commit="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
if [ "$commit" != unknown ] && [ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]; then
  commit="$commit-dirty"
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "[build-artefact] plugin $plugin_version for OBS $obs_version ($image)" >&2
docker build --target install \
  --build-arg OBS_BASE="$image" \
  --build-arg SWIRL_CTEST="${SWIRL_CTEST:-no-realtime}" \
  -f "$REPO_ROOT/plugins/obs/docker/Dockerfile" \
  --output "type=local,dest=$tmp/install" "$REPO_ROOT" >&2 \
  || die "plugin build failed"
built="$(cat "$tmp/install/obs-version")"
[ "$built" = "$obs_version" ] || die "plugin built against OBS $built, $image runs $obs_version"

stage="$tmp/stage/streamwizard-live"
install -D -m 0644 "$tmp/install/usr/lib/x86_64-linux-gnu/obs-plugins/streamwizard-live.so" \
  "$stage/bin/64bit/streamwizard-live.so"
cp -r "$tmp/install/usr/share/obs/obs-plugins/streamwizard-live" "$stage/data"
cat > "$stage/BUILD-INFO" <<EOF
plugin_version=$plugin_version
obs_version=$obs_version
obs_image=$image
obs_image_id=$image_id
git_commit=$commit
built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF

name="streamwizard-live-$plugin_version-obs${obs_version%%-*}-linux-x86_64.tar.gz"
mkdir -p "$out"
tar -C "$tmp/stage" --sort=name --owner=0 --group=0 --numeric-owner \
  -czf "$out/$name" streamwizard-live
echo "[build-artefact] $(tr '\n' ' ' < "$stage/BUILD-INFO")" >&2
echo "$(cd "$out" && pwd)/$name"
