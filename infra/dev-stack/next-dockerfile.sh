#!/usr/bin/env bash
# Prints the Dockerfile of a Next app for this stack. It is the app's own, with two
# changes to the build:
#
# - `doppler run` reads the settings from a file that up.sh downloaded, passed as
#   the build secret `doppler`, so the build needs no Doppler token.
# - The image's NODE_ENV=production wins over the dev config's
#   NODE_ENV=development, which breaks `next build`.
#
# Usage: next-dockerfile.sh <Dockerfile>
set -euo pipefail

# The file lies next to the same settings in plain text, so this is no secret.
passphrase=local
changed="$(sed -E \
  -e 's/^ARG DOPPLER_TOKEN$/ARG DOPPLER_TOKEN=offline/' \
  -e 's/^RUN (--mount=type=secret,id=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY )/RUN --mount=type=secret,id=doppler \1/' \
  -e "s|doppler run --token|doppler run --fallback-only --fallback=/run/secrets/doppler --passphrase=$passphrase --preserve-env=NODE_ENV --token|" \
  "$1")"
for part in '^ARG DOPPLER_TOKEN=offline$' '^RUN --mount=type=secret,id=doppler ' 'doppler run --fallback-only .*-- bun run build'; do
  if ! grep -qE -- "$part" <<<"$changed"; then
    echo "$1 changed: next-dockerfile.sh doesn't find the line for '$part' anymore." >&2
    exit 1
  fi
done
echo "$changed"
