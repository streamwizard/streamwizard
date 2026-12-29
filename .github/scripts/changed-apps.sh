#!/usr/bin/env bash
# Prints which of these apps changed between two commits, as a JSON list for the
# matrix of build-check-staging.yml: ["rest-api","web-admin"]. An app changed when a
# file its image is made of did (app-paths.sh). A change to the check itself
# counts for every app.
#
# Usage: changed-apps.sh <base> <head> <app...>
# Env: ALL=true prints every app.
set -euo pipefail

base="${1:?}" head="${2:?}"
shift 2
scripts="$(cd "$(dirname "$0")" && pwd)"

check=(
  .github/workflows/build-check-staging.yml
  .github/scripts/{changed-apps,app-paths,staging-check-base}.sh
  scripts/docker/doppler-fallback.test.sh
)

# git says 0 for the same, 1 for different, and more when it can't compare.
differs() { # <path...>
  local status=0
  git diff --quiet "$base" "$head" -- "$@" || status=$?
  if [ "$status" -gt 1 ]; then exit "$status"; fi
  [ "$status" = 1 ]
}

everything="${ALL:-}"
if differs "${check[@]}"; then everything=true; fi

changed=()
for app in "$@"; do
  # Not in a pipe or <(): then a mistake in the name of an app would go unseen.
  list="$("$scripts/app-paths.sh" "$app")"
  mapfile -t paths <<<"$list"
  if [ "$everything" = true ] || differs "${paths[@]}"; then changed+=("$app"); fi
done
jq -nc '$ARGS.positional' --args -- "${changed[@]}"
