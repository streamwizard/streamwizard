#!/usr/bin/env bash
# Tests changed-apps.sh in a small repository, with the real app-paths.sh.
#
# Usage: .github/scripts/changed-apps.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
workflow="$scripts/../workflows/build-check-staging.yml"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

repo="$tmp/repo"
mkdir -p "$repo"/{.github/{scripts,workflows},scripts/docker,packages/{logger,ui},apps/{rest-api,ws-server,web-admin}}
cp "$scripts"/{changed-apps,app-paths}.sh "$repo/.github/scripts/"
cd "$repo"
echo '{"dependencies":{"@repo/logger":"*"}}' | tee apps/rest-api/package.json >apps/ws-server/package.json
echo '{"devDependencies":{"@repo/ui":"*"}}' >apps/web-admin/package.json
echo '{}' | tee packages/logger/package.json >packages/ui/package.json
echo x | tee bun.lock README.md scripts/docker/doppler-fallback.test.sh >.github/workflows/build-check-staging.yml
git init -q
git config user.email test@example.com && git config user.name test && git config commit.gpgsign false
git add -A && git commit -qm first
first="$(git rev-parse HEAD)"

is() { # <case> <got> <wanted>
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: $2, wanted $3" && failures=$((failures + 1)); fi
}
apps=(rest-api ws-server web-admin)
every='["rest-api","ws-server","web-admin"]'
changed() { .github/scripts/changed-apps.sh "$first" HEAD "${apps[@]}" 2>/dev/null || echo failed; }
after() { # <case> <wanted> <file to change>
  git reset -q --hard "$first"
  echo changed >"$3" && git add -A && git commit -qm "$1"
  is "$1" "$(changed)" "$2"
}

is "nothing changed" "$(changed)" '[]'
after "a file no image has" '[]' README.md
after "one app" '["ws-server"]' apps/ws-server/index.ts
after "a package builds the apps that use it" '["rest-api","ws-server"]' packages/logger/index.ts
after "a package only used while building" '["web-admin"]' packages/ui/index.ts
after "the lockfile" "$every" bun.lock
after "the workflow itself" "$every" .github/workflows/build-check-staging.yml
after "the test it runs on each image" "$every" scripts/docker/doppler-fallback.test.sh

git reset -q --hard "$first"
is "asked for all of them" "$(ALL=true changed)" "$every"
echo changed >apps/rest-api/index.ts && git add -A && git commit -qm one
echo changed >apps/web-admin/index.ts && git add -A && git commit -qm two
is "every merge since the base counts" "$(changed)" '["rest-api","web-admin"]'
git rm -q apps/rest-api/index.ts && git commit -qm undone
is "a change that was undone doesn't" "$(changed)" '["web-admin"]'

apps=(rest-api no-such-app)
is "stops on an unknown app" "$(changed)" failed
first=1111111111111111111111111111111111111111 apps=(rest-api)
is "stops on an unknown commit" "$(changed)" failed

# The apps in the workflow are ones app-paths.sh knows, and have a Dockerfile.
names="$(sed -nE 's/^ +APPS: (.+)$/\1/p' "$workflow")"
is "workflow: it has the apps" "$([ "$(wc -w <<<"$names")" -ge 6 ] && echo yes)" yes
for app in $names; do
  is "workflow: $app" "$("$scripts/app-paths.sh" "$app" >/dev/null 2>&1 && [ -f "$scripts/../../apps/$app/Dockerfile" ] && echo yes)" yes
done

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
