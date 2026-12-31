#!/usr/bin/env bash
# Tests app-paths.sh against the repository it is in, and the paths that build the
# image of obs-instance-manager again, which isn't on the Dokploy server.
#
# Usage: .github/scripts/app-paths.test.sh
set -euo pipefail

cd "$(dirname "$0")/../.."
paths=.github/scripts/app-paths.sh
kept=infra/dokploy/watch-paths.txt
failures=0

report() { # <ok?> <case> [output]
  if [ "$1" = yes ]; then
    echo "ok   $2"
  else
    echo "FAIL $2"
    printf '%s\n' "${3:-}"
    failures=$((failures + 1))
  fi
}

if difference="$(diff "$kept" <("$paths" --watch))"; then
  report yes "$kept is up to date"
else
  report no "$kept is out of date" "$difference
Run: $paths --watch > $kept
Then change the Watch Paths of these apps in Dokploy too (docs/dokploy-deploy.md)."
fi

for file in apps/*/Dockerfile; do
  app="$(basename "$(dirname "$file")")"
  # Runs on the OBS nodes, not on the Dokploy server.
  if [ "$app" = obs-instance-manager ]; then continue; fi
  if ! list="$("$paths" "$app" 2>&1)"; then
    report no "$app is a known app" "$list"
    continue
  fi

  missing=""
  while read -r path; do [ -e "$path" ] || missing+="$path "; done <<<"$list"
  if [ -z "$missing" ]; then report yes "$app: every path exists"; else report no "$app: every path exists" "$missing"; fi
done

if "$paths" no-such-app >/dev/null 2>&1; then report no "an unknown app is an error"; else report yes "an unknown app is an error"; fi

# The app, the packages its Dockerfile copies, and the root files of every install.
workflow=.github/workflows/obs-node-images.yml
mapfile -t packages < <(sed -nE 's|^COPY --from=deps /app/(packages/[^ ]+) .*|\1/**|p' apps/obs-instance-manager/Dockerfile)
if [ "${#packages[@]}" -gt 0 ]; then report yes "obs-instance-manager: its Dockerfile names the packages"; else report no "obs-instance-manager: its Dockerfile names the packages"; fi
for path in "apps/obs-instance-manager/**" "${packages[@]}" package.json bun.lock bunfig.toml .dockerignore; do
  if grep -qxF "      - \"$path\"" "$workflow"; then
    report yes "obs-instance-manager: $path builds it again"
  else
    report no "obs-instance-manager: $path builds it again" "Add it to the paths of $workflow."
  fi
done

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
