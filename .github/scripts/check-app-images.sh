#!/usr/bin/env bash
# Checks that every app is built the same way, so what CI tests is what runs:
#
#   1. one Bun version in package.json, the workflows and the Dockerfiles
#   2. the Dockerfile of an app makes the same image as the shared one that takes
#      its place: infra/docker/service.Dockerfile or infra/docker/web.Dockerfile
#
# Usage: .github/scripts/check-app-images.sh   (from the root of the repository)
set -euo pipefail

errors=0
err() { # <file> <message>
  errors=$((errors + 1))
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error file=$1::$2"; else echo "ERROR $1: $2"; fi
}

# --- One Bun version ---------------------------------------------------------
wanted="$(sed -nE 's/.*"packageManager": *"bun@([^"]+)".*/\1/p' package.json)"
[ -n "$wanted" ] || err package.json "no packageManager bun@<version>"

while IFS=: read -r file _ line; do
  version="$(sed -E 's/.*(oven\/bun:|bun-version: *"?)([^" ]+).*/\2/' <<<"$line")"
  [ "$version" = "$wanted" ] || err "$file" "uses Bun $version, package.json says $wanted"
done < <(grep -rnE '^FROM oven/bun|^ *bun-version:' --include='*Dockerfile' --include='*.yml' --exclude-dir=.secrets apps infra .github/workflows)

# setup-bun takes the newest Bun when it gets no version.
while IFS=: read -r file count; do
  [ "$count" -eq "$(grep -cE '^ *bun-version:' "$file")" ] || err "$file" "a setup-bun step has no bun-version"
done < <(grep -rcE '^ *-? *uses: oven-sh/setup-bun@' .github/workflows | grep -v ':0$')

# --- The same Dockerfile -----------------------------------------------------
# A Dockerfile without its comments and empty lines, and without the choice to
# build without Doppler: only the shared file and that of web-admin have one.
plain() { # <Dockerfile>
  sed -E -e '/^ *#/d' -e '/^$/d' -e '/^ARG SUPABASE_(URL|PUBLIC_KEY)$/d' \
    -e 's/if \[ .* \]; then (doppler run .*); else bun run build; fi$/\1/' "$1"
}
# The shared file as it is for one app: APP filled in, and the health check and
# the start command written out.
shared() { # <service|web> <app>
  local text
  text="$(plain "infra/docker/$1.Dockerfile" | sed -E -e '/^ARG APP$/d' -e '/^RUN \[ -f "apps\/[$]APP\//d' -e "s/[$]APP/$2/g" \
    -e '/^WORKDIR /{N;s/^WORKDIR \/app\/(.*)\nCMD \["bun", "server.js"\]$/CMD ["bun", "\1\/server.js"]/}')"
  echo "${text/bun run --silent health/"$(jq -r .scripts.health "apps/$2/package.json")"}"
}
same() { # <service|web> <app...>
  local kind="$1" app difference
  shift
  for app in "$@"; do
    # EXPOSE only names a port, it doesn't open one. The file of ws-server has it.
    if ! difference="$(diff <(shared "$kind" "$app") <(plain "apps/$app/Dockerfile" | sed '/^EXPOSE 8000$/d'))"; then
      err "apps/$app/Dockerfile" "differs from infra/docker/$kind.Dockerfile. Make the change in both"
      echo "$difference"
    fi
  done
}
same service rest-api ws-server streamwizard-bot discord-bot alert-worker workflow-engine
same web web-streamwizard web-overlay web-admin

if [ "$errors" -gt 0 ]; then
  echo "$errors problem(s)."
  exit 1
fi
echo "Every app is built the same way, on Bun $wanted."
