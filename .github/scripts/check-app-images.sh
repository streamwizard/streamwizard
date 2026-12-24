#!/usr/bin/env bash
# Checks that every app is built the same way, so what CI tests is what runs:
#
#   1. one Bun version in package.json, the workflows and the Dockerfiles
#   2. the Dockerfiles of the services are the same, and so are those of the web
#      apps, but for the app's name and the address of its health check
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
done < <(grep -rnE '^FROM oven/bun|^ *bun-version:' --include=Dockerfile --include='*.yml' apps infra .github/workflows)

# setup-bun takes the newest Bun when it gets no version.
while IFS=: read -r file count; do
  [ "$count" -eq "$(grep -cE '^ *bun-version:' "$file")" ] || err "$file" "a setup-bun step has no bun-version"
done < <(grep -rcE '^ *-? *uses: oven-sh/setup-bun@' .github/workflows | grep -v ':0$')

# --- The same Dockerfile -----------------------------------------------------
# What is left of a Dockerfile without its comments and what may differ. An image
# of web-admin can also be built without Doppler, for a local stack.
normal() { # <app>
  sed -E -e "s/$1/<app>/g" -e '/^ *#/d' -e '/^$/d' -e '/^EXPOSE /d' -e '/^ +CMD curl .*\/health" \|\| exit 1$/d' \
    -e '/^ARG SUPABASE_(URL|PUBLIC_KEY)$/d' \
    -e 's/if \[ -n "[$]DOPPLER_TOKEN" \]; then (doppler run .*); else bun run build; fi$/\1/' "apps/$1/Dockerfile"
}
same() { # <app the others are compared with> <app...>
  local first="$1" app difference
  shift
  for app in "$@"; do
    if ! difference="$(diff <(normal "$first") <(normal "$app"))"; then
      err "apps/$app/Dockerfile" "differs from apps/$first/Dockerfile. Make the change in both"
      echo "$difference"
    fi
  done
}
same rest-api ws-server streamwizard-bot discord-bot alert-worker workflow-engine
same web-streamwizard web-overlay web-admin

if [ "$errors" -gt 0 ]; then
  echo "$errors problem(s)."
  exit 1
fi
echo "Every app is built the same way, on Bun $wanted."
