#!/usr/bin/env bash
# Prints the Dockerfile of a Next app for a local stack (up.sh here and the one in
# infra/docker/full-stack). It is the app's own, with one change: the build reads its
# settings from the file that save_build_settings made (settings.sh), passed as the
# build secret `settings`. Without that it wants them as build arguments.
#
# Usage: next-dockerfile.sh <Dockerfile>
set -euo pipefail

# shellcheck disable=SC2016 # The Dockerfile has these variables, not this script.
changed="$(sed -E \
  -e 's/^RUN (--mount=type=secret,id=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY )/RUN --mount=type=secret,id=settings \1/' \
  -e 's|if \[ -n "\$DOPPLER_TOKEN" \]; then doppler run --token "\$DOPPLER_TOKEN" -- bun run build; exit; fi;|. /run/secrets/settings; bun run build; exit;|' \
  "$1")"
# In one and the same step: the build is the only one that gets the settings. Not in a
# pipe: grep -q stops at the step, and then sed fails on what it can't write anymore.
steps="$(sed -e ':a' -e '/\\$/{N;s/\\\n//;ba' -e '}' <<<"$changed")"
if ! grep -qE -- '^RUN --mount=type=secret,id=settings .*\. /run/secrets/settings; bun run build; exit;' <<<"$steps"; then
  echo "$1 changed: next-dockerfile.sh doesn't find the build step it changes anymore." >&2
  exit 1
fi
echo "$changed"
