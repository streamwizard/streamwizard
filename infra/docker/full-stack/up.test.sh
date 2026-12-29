#!/usr/bin/env bash
# Which storage up.sh accepts, and whether this stack can still build and start
# the Next apps from infra/docker/web.Dockerfile. Starts nothing: docker, infisical,
# curl, ss and mc are stubs that write down that they were called.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

mkdir -p "$tmp/bin" "$tmp/root/obs-instance-manager"
for command in docker infisical curl ss mc; do
  printf '#!/bin/sh\necho "%s $*" >>"%s/calls"\n' "$command" "$tmp" >"$tmp/bin/$command"
done
# The first step past the check fails, so the script ends there.
echo 'exit 1' >>"$tmp/bin/curl"
echo 'echo "192.0.2.7 172.17.0.1 "' >"$tmp/bin/hostname"
chmod +x "$tmp/bin/"*
touch "$tmp/ingest.env"

up() { # <storage address> [args]
  printf 'LOCAL_DATA_DIR=/x\nS3_ENDPOINT=%s\nS3_BUCKET=b\nS3_ACCESS_KEY=k\nS3_SECRET_KEY=s\n' "$1" >"$tmp/root/obs-instance-manager/.env.local"
  shift
  : >"$tmp/calls"
  ! PATH="$tmp/bin:$PATH" SW_ROOT="$tmp/root" SWL_INGEST_ENV_FILE="$tmp/ingest.env" "$here/up.sh" "$@" >"$tmp/out" 2>&1
}
passes() { up "$@" && grep -q "local Supabase is not up" "$tmp/out"; }
# Nothing ran but the clean-up of an old local container.
stops() { up "$@" && grep -q "is $1, not this computer" "$tmp/out" && ! grep -qvE '^docker (ps|rm) ' "$tmp/calls"; }

check() { # <case> <command...>
  local name="$1"
  shift
  if "$@"; then
    echo "ok   $name"
  else
    echo "FAIL $name"
    cat "$tmp/out" "$tmp/calls"
    failures=$((failures + 1))
  fi
}

for address in http://localhost:9000 http://localhost http://127.0.0.1:9000/ "http://[::1]:9000" http://192.0.2.7:9000; do
  check "starts with $address" passes "$address"
done
for address in https://storage.example.com http://192.0.2.8:9000 https://127.0.0.1.example.com http://localhost.example.com \
  https://localhost@storage.example.com https://storage.example.com/localhost; do
  check "stops with $address" stops "$address"
done
check "without a build it uploads nothing, so any address is fine" passes https://storage.example.com --no-build

web="$here/../web.Dockerfile"
rewrites() { "$here/../../dev-stack/next-dockerfile.sh" "$1" >"$tmp/out" 2>&1; }
# <sed expression>: a web.Dockerfile that changed like that is refused.
refuses() {
  sed -E "$1" "$web" >"$tmp/changed.Dockerfile"
  ! cmp -s "$web" "$tmp/changed.Dockerfile" && ! rewrites "$tmp/changed.Dockerfile" && grep -q "doesn't find the build step" "$tmp/out"
}
# docker-compose.yml names the command again, because it drops the entrypoint.
starts_like_the_image() {
  sed -n 's/^CMD /    command: /p' "$web" >"$tmp/out"
  [ "$(grep -cxFf "$tmp/out" "$here/docker-compose.yml")" -eq "$(grep -c '^        APP: ' "$here/docker-compose.yml")" ]
}
check "next-dockerfile.sh can read web.Dockerfile" rewrites "$web"
{ cat "$web"; seq 100000; } >"$tmp/long.Dockerfile"
check "it can read one with much more after the build step" rewrites "$tmp/long.Dockerfile"
check "it refuses a build step without its first secret" refuses 's/^RUN --mount=type=secret,id=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY .$/RUN \\/'
check "it refuses a build that starts in another way" refuses 's/bun run build; exit/bun run other; exit/'
check "it refuses a build in a step of its own" refuses 's/^    done; .$/    done\nRUN \\/'
check "docker-compose.yml starts the Next apps like web.Dockerfile" starts_like_the_image

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
