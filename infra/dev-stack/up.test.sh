#!/usr/bin/env bash
# Starts the whole stack like a developer does, with made-up settings instead of
# the ones in Infisical, and checks that every app answers. dev-stack-weekly.yml runs it.
#
# Needs what up.sh needs, but no Infisical login. It replaces the settings in
# .secrets/ and stops the stack when it is done; run up.sh again after it.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
export STAND_IN_PORT="${STAND_IN_PORT:-18999}"

SUPABASE_KEYS="$(supabase status -o json 2>/dev/null)" bun "$here/doppler-stand-in.ts" "$STAND_IN_PORT" &
stand_in=$!
bin="$(mktemp -d)"
trap 'kill "$stand_in" 2>/dev/null || true; "$here/up.sh" down >/dev/null 2>&1 || true; rm -rf "$bin"' EXIT

export NO_PROXY="${NO_PROXY:+$NO_PROXY,}127.0.0.1"
for _ in $(seq 20); do curl -s -o /dev/null "http://127.0.0.1:$STAND_IN_PORT" && break; sleep 0.5; done
# Something else on this port would hand out other settings.
kill -0 "$stand_in" 2>/dev/null || { echo "The stand-in didn't start." >&2; exit 1; }
# up.sh asks the Infisical CLI for the settings in a folder. This one asks the stand-in.
cat > "$bin/infisical" <<'CLI'
#!/usr/bin/env bash
set -euo pipefail
while [ "$1" != --path ]; do shift; done
app="${2#/}"
curl -fsS "http://127.0.0.1:$STAND_IN_PORT/v3/configs/config/secrets/download?config=dev_${app//-/_}" | jq to_entries
CLI
chmod +x "$bin/infisical"
export PATH="$bin:$PATH"
# The stand-in has no bot that can sign in to Discord. up.sh fails when any other
# service doesn't answer.
export STATUS_SKIP=discord-bot
if "$here/up.sh"; then exit 0; fi
"$here/up.sh" logs --tail 40 || true
exit 1
