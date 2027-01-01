#!/usr/bin/env bash
# Upload the function names and line numbers of the Rust sender
# (libphone_ffi.so) to Sentry, so a native crash in it can be read
# (SWIRL-519). Run it after every release build, before the release goes out:
# it reads the libraries that build left behind. They hold no source code.
#
# Usage: scripts/android/upload-symbols.sh [--check]
#   --check  only look whether the libraries are fit for it, upload nothing
#   SWIRL_JNILIBS_DIR=<dir> reads the libraries from elsewhere
#
# Needs: readelf (binutils), and for the upload bun and SENTRY_AUTH_TOKEN (an
# organization token of Sentry).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LIBS="${SWIRL_JNILIBS_DIR:-$REPO_ROOT/mobile/android/app/build/generated/jniLibs/buildRustJni}"
# The version in bun.lock.
SENTRY_CLI="@sentry/cli@2.58.6"

check_only=
case "${1:-}" in
  "") ;;
  --check) check_only=1 ;;
  -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
  *) echo "unknown argument: $1" >&2; exit 2 ;;
esac

shopt -s nullglob
libs=("$LIBS"/*/libphone_ffi.so)
if [[ ${#libs[@]} -eq 0 ]]; then
  echo "No libphone_ffi.so in $LIBS: build the release first." >&2
  exit 1
fi
if [[ -z "$check_only" && -z "${SENTRY_AUTH_TOKEN:-}" ]]; then
  echo "SENTRY_AUTH_TOKEN is not set." >&2
  exit 1
fi

for lib in "${libs[@]}"; do
  # Without the ID Sentry can't tell which build a crash is from.
  if ! readelf -n "$lib" | grep "Build ID" >/dev/null || ! readelf -SW "$lib" | grep -F .debug_line >/dev/null; then
    echo "$lib has no build ID or no line numbers." >&2
    exit 1
  fi
  echo "${lib#"$REPO_ROOT"/} is fit for Sentry"
done
if [[ -n "$check_only" ]]; then exit; fi

bunx "$SENTRY_CLI" debug-files upload --wait \
  --org streamwizard --project streamwizard-live-android "${libs[@]}"
