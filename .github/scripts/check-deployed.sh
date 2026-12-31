#!/usr/bin/env bash
# After a push that Dokploy deploys (check-deploy.yml): waits until every app
# answers its health check with that commit or a newer one. An older commit is
# fine too when nothing of the app changed since: App Images doesn't build such an
# app again, and Dokploy doesn't either when its watch paths are set (app-paths.sh).
# After going back, that is the image from before. Fails with the names of the apps
# that keep running something older, and when it could check none at all.
#
# The log is public, so it names apps and never prints an address.
#
# Env: BRANCH, SHA (the pushed commit), REPO, GH_TOKEN (reads the repo), ROUNDS
# and PAUSE (seconds between rounds). Optional, for apps whose address is not
# here, one "name url" per line: PRODUCTION_HEALTH_URLS and STAGING_HEALTH_URLS.
set -euo pipefail

all_apps="site overlay admin rest-api ws-server streamwizard-bot discord-bot alert-worker workflow-engine obs-auto-switcher"
case "$BRANCH" in
  production)
    apps="site https://streamwizard.org/api/health
overlay https://overlay.streamwizard.org/api/health
admin https://admin.streamwizard.org/api/health
${PRODUCTION_HEALTH_URLS:-}"
    ;;
  staging)
    apps="site https://staging.streamwizard.org/api/health
admin https://admin-staging.streamwizard.org/api/health
${STAGING_HEALTH_URLS:-}"
    ;;
  *)
    echo "::error::Nothing is deployed from $BRANCH. Choose production or staging."
    exit 1
    ;;
esac

declare -A url last contains
while read -r name address; do
  if [ -z "$name" ]; then continue; fi
  if [ -z "$address" ] || [[ " $all_apps " != *" $name "* ]]; then
    echo "::warning::A line in the secret with health addresses was skipped. Write a name, a space and the address; the names are: $all_apps."
    continue
  fi
  url[$name]="$address"
done <<<"$apps"

# The commit an app says it runs, "unknown", or "none" for an answer without
# one. Nothing when it doesn't answer, or something else does, such as a page of
# the proxy in front of it.
commit_of() { # <url>
  local body
  body="$(curl -fsS --max-time 10 "$1" 2>/dev/null)" || return 0
  jq -r '.commit // "none" | if test("^([0-9a-f]{40}|unknown)$") then . else "none" end' <<<"$body" 2>/dev/null || true
}

# A newer commit holds this one too. What GitHub answered is remembered.
holds_it() { # <commit>
  if [ "$1" = "$SHA" ]; then return 0; fi
  if [ -z "${contains[$1]:-}" ]; then
    contains[$1]="$(gh api "repos/$REPO/compare/$SHA...$1" --jq '.status' 2>/dev/null || true)"
  fi
  [ "${contains[$1]}" = ahead ]
}

# True when the commit an app runs holds the same app as the pushed one. Needs the
# history: a commit that isn't in this checkout counts as different.
same_app() { # <name> <commit>
  local app="$1" paths
  case "$app" in
    site) app=web-streamwizard ;;
    overlay) app=web-overlay ;;
    admin) app=web-admin ;;
  esac
  mapfile -t paths < <("$(dirname "$0")/app-paths.sh" "$app")
  [ "${#paths[@]}" -gt 0 ] && git diff --quiet "$2" "$SHA" -- "${paths[@]}" 2>/dev/null
}

echo "Waiting for ${SHA:0:8}."
waiting=("${!url[@]}")
checked=0
# An hour at most, also when apps that don't answer make each round longer.
for ((round = 1; round <= ${ROUNDS:-120} && SECONDS < 3600; round++)); do
  still=()
  for name in "${waiting[@]}"; do
    running="$(commit_of "${url[$name]}")"
    if [ -n "$running" ]; then
      last[$name]="$running"
    elif [ -n "${last[$name]:-}" ]; then
      last[$name]=stopped
    fi
    if [ "$running" = unknown ]; then
      echo "::warning::$name doesn't know which commit it runs: its image was built without git data. Not checked."
    elif [[ "$running" =~ ^[0-9a-f]{40}$ ]] && holds_it "$running"; then
      echo "$name runs ${running:0:8}."
      checked=$((checked + 1))
    elif [[ "$running" =~ ^[0-9a-f]{40}$ ]] && same_app "$name" "$running"; then
      echo "$name runs ${running:0:8}. Nothing of it changed since."
      checked=$((checked + 1))
    else
      still+=("$name")
    fi
  done
  waiting=("${still[@]}")
  if [ "${#waiting[@]}" = 0 ]; then break; fi
  sleep "${PAUSE:-30}"
done

behind=0
for name in "${waiting[@]}"; do
  case "${last[$name]:-}" in
    "")
      echo "::warning::$name never answered from here. Not checked."
      continue
      ;;
    stopped) echo "::error::$name stopped answering during the deploy." ;;
    none) echo "::error::$name is behind: it still runs a version that doesn't say its commit." ;;
    *) echo "::error::$name is behind: it still runs ${last[$name]:0:8}, not ${SHA:0:8}." ;;
  esac
  behind=$((behind + 1))
done

unlisted=()
for name in $all_apps; do
  if [ -z "${url[$name]:-}" ]; then unlisted+=("$name"); fi
done
if [ "${#unlisted[@]}" -gt 0 ]; then
  echo "::notice::Not checked, no address given: ${unlisted[*]}. See docs/dokploy-deploy.md."
fi

if [ "$behind" -gt 0 ]; then
  echo "Look at each app named above: its job in App Images if its image comes from GitHub, and its last deploy in Dokploy."
  exit 1
fi
if [ "$checked" = 0 ]; then
  echo "::error::Not one app could be checked, so it isn't known if the new version runs. The warnings above say why. Open the apps yourself."
  exit 1
fi
