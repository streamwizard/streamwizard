#!/usr/bin/env bash
# Tests check-app-images.sh on a copy of the files it reads.
#
# Usage: .github/scripts/check-app-images.test.sh
set -euo pipefail

# On GitHub the check writes its problems as annotations. The cases read the plain text.
unset GITHUB_ACTIONS

root="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

check() { # <case> <text in the output, or "fine"> <file to change> <sed expression>
  rm -rf "$tmp/repo" && mkdir -p "$tmp/repo" && cd "$tmp/repo"
  (cd "$root" && tar -cf - package.json .github/workflows apps/*/{Dockerfile,package.json} infra/docker/*.Dockerfile) | tar -xf -
  sed -i -E "$4" "$3"
  local out status=0
  out="$("$root/.github/scripts/check-app-images.sh" 2>&1)" || status=$?
  if [ "$2" = fine ] && [ "$status" -eq 0 ]; then
    echo "ok   $1"
  elif [ "$2" != fine ] && [ "$status" -eq 1 ] && grep -qF -- "$2" <<<"$out"; then
    echo "ok   $1"
  else
    echo "FAIL $1 (exit $status): $out"
    failures=$((failures + 1))
  fi
}

check "this repository is fine" fine package.json ''
check "another Bun in package.json" 'uses Bun' package.json 's/bun@[0-9.]+/bun@9.9.9/'
check "another Bun in one stage of a service" 'ERROR apps/ws-server/Dockerfile: uses Bun 9.9.9' apps/ws-server/Dockerfile 's/^(FROM oven.bun:)[0-9.]+( AS runner)/\19.9.9\2/'
check "another Bun on an OBS node" 'ERROR apps/obs-instance-manager/Dockerfile: uses Bun 9.9.9' apps/obs-instance-manager/Dockerfile 's/^(FROM oven.bun:)[0-9.]+$/\19.9.9/'
check "another Bun in a shared Dockerfile" 'ERROR infra/docker/web.Dockerfile: uses Bun 9.9.9' infra/docker/web.Dockerfile 's/^(FROM oven.bun:)[0-9.]+( AS runner)/\19.9.9\2/'
check "another Bun in a workflow" 'ERROR .github/workflows/pr-check.yml: uses Bun 9.9.9' .github/workflows/pr-check.yml 's/(bun-version: )"[0-9.]+"/\1"9.9.9"/'
check "a workflow without a Bun version" 'ERROR .github/workflows/package-audit.yml: a setup-bun step has no bun-version' .github/workflows/package-audit.yml '/bun-version:/d'
check "a repair in one service only" 'ERROR apps/discord-bot/Dockerfile: differs' apps/discord-bot/Dockerfile 's/--retry 3/--retry 5/'
check "a repair in one web app only" 'ERROR apps/web-admin/Dockerfile: differs' apps/web-admin/Dockerfile 's/^USER bun$/USER root/'
check "a health check that isn't there" 'ERROR apps/alert-worker/Dockerfile: differs' apps/alert-worker/Dockerfile '/^HEALTHCHECK/d'
check "a health check on another port" 'ERROR apps/streamwizard-bot/Dockerfile: differs' apps/streamwizard-bot/package.json 's/PORT:-8030/PORT:-9000/'
check "a repair in the shared file of the services only" 'ERROR apps/rest-api/Dockerfile: differs from infra/docker/service.Dockerfile' infra/docker/service.Dockerfile 's/--retry 3/--retry 5/'
check "a repair in the shared file of the web apps only" 'ERROR apps/web-overlay/Dockerfile: differs from infra/docker/web.Dockerfile' infra/docker/web.Dockerfile 's/"server.js"/"other.js"/'
check "comments may differ" fine apps/streamwizard-bot/Dockerfile 's/^# Dokploy.*/# Something else/'

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
