#!/usr/bin/env bash
# Prints the Dockerfile of the Next apps for this stack. It is the shared
# infra/docker/web.Dockerfile, with two changes to the build:
#
# - The Doppler token comes in as the build secret `doppler_token`, not as a build
#   argument: a new token per run would bust the build cache and stay in the image
#   history.
# - The image's NODE_ENV=production wins over the dev config's
#   NODE_ENV=development, which breaks `next build`.
#
# Usage: next-dockerfile.sh <Dockerfile>
set -euo pipefail

secret=type=secret,id=doppler_token,env=DOPPLER_TOKEN
changed="$(sed -E \
  -e "s/^RUN (--mount=type=secret,id=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY )/RUN --mount=$secret \1/" \
  -e 's/doppler run --token/doppler run --preserve-env=NODE_ENV --token/' \
  "$1")"
# In one and the same step: the build is the only one that gets the token. Not in a
# pipe: grep -q stops at the step, and then sed fails on what it can't write anymore.
steps="$(sed -e ':a' -e '/\\$/{N;s/\\\n//;ba' -e '}' <<<"$changed")"
if ! grep -qE -- "^RUN --mount=$secret .*doppler run --preserve-env=NODE_ENV --token .* -- bun run build" <<<"$steps"; then
  echo "$1 changed: next-dockerfile.sh doesn't find the build step it changes anymore." >&2
  exit 1
fi
echo "$changed"
