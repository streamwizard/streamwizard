#!/usr/bin/env bash
# Which SELKIES_* settings entrypoint.sh fixes. Runs only its Selkies block, as
# a node that sets every one of them to something else. `selkies` is a stub that
# writes down the env it was started with.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

mkdir "$tmp/bin"
printf '#!/bin/sh\nenv >"%s/started-with"\n' "$tmp" >"$tmp/bin/selkies"
chmod +x "$tmp/bin/selkies"

{
  echo 'log() { :; }; as_app() { "$@"; }; SELKIES_PORT=8080 XDG=/tmp'
  sed -n '/^mapfile -t SELKIES_ENV /,/^SELKIES_PID=/p' "$here/entrypoint.sh"
  # shellcheck disable=SC2016 # for the block's own shell
  echo 'wait "$SELKIES_PID"'
} >"$tmp/block.sh"

env PATH="$tmp/bin:$PATH" \
  SELKIES_BASIC_AUTH_PASSWORD=made-up \
  SELKIES_ENABLE_BASIC_AUTH=false \
  SELKIES_BASIC_AUTH_USER=node \
  SELKIES_ENABLE_HTTPS=true \
  SELKIES_MODE=webrtc \
  SELKIES_USE_CPU=false \
  SELKIES_GPU_ID=0 \
  SELKIES_COMMAND_ENABLED=true \
  SELKIES_ENABLE_DUAL_MODE=true \
  SELKIES_FILE_MANAGER_PATH=/home/app/media \
  SELKIES_VIDEO_BITRATE=4000 \
  bash -u "$tmp/block.sh"

check() { # <case> <NAME=value>
  if grep -qxF -- "$2" "$tmp/started-with"; then
    echo "ok   $1"
  else
    echo "FAIL $1: expected $2, got $(grep "^${2%%=*}=" "$tmp/started-with" || echo nothing)"
    failures=$((failures + 1))
  fi
}

check "basic auth stays on" SELKIES_ENABLE_BASIC_AUTH=true
check "with the image's own user" SELKIES_BASIC_AUTH_USER=app
check "and the instance's password" SELKIES_BASIC_AUTH_PASSWORD=made-up
check "plain HTTP" SELKIES_ENABLE_HTTPS=false
check "WebSocket only" SELKIES_MODE=websockets
check "no switch to WebRTC" "SELKIES_ENABLE_DUAL_MODE=false|locked"
check "CPU encoding" "SELKIES_USE_CPU=true|locked"
check "no GPU" SELKIES_GPU_ID=-1
check "no commands from the client" "SELKIES_COMMAND_ENABLED=false|locked"
check "no folder for screen recordings" SELKIES_FILE_MANAGER_PATH=/proc/none
check "a node's other settings pass through" SELKIES_VIDEO_BITRATE=4000

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
