#!/usr/bin/env bash
# Tests that an app image starts with its last known settings when Doppler
# doesn't answer, with a stand-in for the Doppler API. Nothing leaves this
# computer. build-check-staging.yml runs it on the images it builds.
#
# Usage: scripts/docker/doppler-fallback.test.sh <image>
set -euo pipefail

image="${1:?usage: $0 <image>}"
name="doppler-fallback-test-$$"
kept=/home/bun/.doppler/fallback
failures=0

cleanup() {
  docker rm -f "$name-api" >/dev/null 2>&1 || true
  docker volume rm -f "$name" "$name-other" >/dev/null
  docker network rm "$name" >/dev/null
}
trap cleanup EXIT
docker network create "$name" >/dev/null

# The image has Bun, so it can be the API too.
docker run -d --name "$name-api" --network "$name" --network-alias doppler-api --entrypoint bun "$image" \
  -e 'Bun.serve({ port: 8999, fetch: () => Response.json({ SETTING: "from-doppler" }) })' >/dev/null

# A new container each time, as after a deploy. The app itself is replaced by a
# command that shows its setting.
start() { # [docker run options]
  docker run --rm --network "$name" -e DOPPLER_API_HOST=http://doppler-api:8999 -e DOPPLER_TOKEN=dp.st.test.not-a-token \
    "$@" "$image" sh -c 'echo "setting: $SETTING"' 2>&1
}
expect() { # <case> <wanted text> <output>
  if grep -q -- "$2" <<<"$3"; then
    echo "ok   $1"
  else
    echo "FAIL $1: $3"
    failures=$((failures + 1))
  fi
}

if docker run --rm --entrypoint sh "$image" -c "[ -d $kept ] && [ -z \"\$(ls -A $kept)\" ]"; then
  echo "ok   the image holds no settings"
else
  echo "FAIL $kept in the image isn't there, or isn't empty"
  failures=$((failures + 1))
fi
expect "starts with the settings of Doppler" "setting: from-doppler" "$(start -v "$name:$kept")"
if docker run --rm -v "$name:$kept" --entrypoint grep "$image" -rq from-doppler "$kept"; then
  echo "FAIL the kept settings can be read as text"
  failures=$((failures + 1))
else
  echo "ok   the kept settings are encrypted"
fi
expect "Doppler wins from the container's own settings" "setting: from-doppler" "$(start -e SETTING=from-dokploy)"
expect "starts without a Doppler token, with its own settings" "setting: from-dokploy" \
  "$(start -e DOPPLER_TOKEN= -e SETTING=from-dokploy || true)"
expect "starts when it can't keep the settings" "setting: from-doppler" "$(start -v "$name-other:$kept:ro")"

docker rm -f "$name-api" >/dev/null
expect "starts without Doppler, with the kept settings" "setting: from-doppler" "$(start -v "$name:$kept" || true)"
expect "without kept settings it stops and says why" "fallback file does not exist" "$(start || true)"

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
