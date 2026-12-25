#!/usr/bin/env bash
# Starts the whole stack like a developer does, with made-up settings instead of
# Doppler's, and checks that every app answers. dev-stack-weekly.yml runs it.
#
# Needs what up.sh needs, but no Doppler login. It replaces the settings in
# .secrets/ and stops the stack when it is done; run up.sh again after it.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
port="${STAND_IN_PORT:-18999}"

SUPABASE_KEYS="$(supabase status -o json 2>/dev/null)" bun "$here/doppler-stand-in.ts" "$port" &
stand_in=$!
trap 'kill "$stand_in" 2>/dev/null || true; "$here/up.sh" down >/dev/null 2>&1 || true' EXIT

export DOPPLER_API_HOST="http://127.0.0.1:$port" DOPPLER_TOKEN=stand-in NO_PROXY="${NO_PROXY:+$NO_PROXY,}127.0.0.1"
for _ in $(seq 20); do curl -s -o /dev/null "$DOPPLER_API_HOST" && break; sleep 0.5; done
# Something else on this port would hand out other settings.
kill -0 "$stand_in" 2>/dev/null || { echo "The stand-in didn't start." >&2; exit 1; }
# The stand-in has no bot that can sign in to Discord. up.sh fails when any other
# service doesn't answer.
export STATUS_SKIP=discord-bot
if "$here/up.sh"; then exit 0; fi
"$here/up.sh" logs --tail 40 || true
exit 1
