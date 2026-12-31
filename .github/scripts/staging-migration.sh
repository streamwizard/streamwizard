#!/usr/bin/env bash
# Waits until the migrations of a commit are on staging. app-image.sh calls it
# before it deploys an app, so new code never meets the old database. When they
# aren't there it prints why, in one line, and fails.
#
# deploy-staging-db.yml runs them. Of all its runs for the commit, the one that
# started last counts: a red one can be started again, by hand with include_all
# too. A waiting run is dropped when a newer commit comes in, so after "cancelled"
# the caller has to look whether there is one.
#
# Env: SHA, BRANCH, REPO, GH_TOKEN (actions: read). POLL_SECONDS: the time between
# two looks (default 20).
set -euo pipefail

# Fifteen minutes. Each look is one request, and ten apps can be waiting: GitHub
# gives all the workflows together a thousand an hour.
looks=46
# Two minutes: a run shows up a moment after the push.
looks_without_a_run=7

short="${SHA:0:8}"
runs="repos/$REPO/actions/workflows/deploy-staging-db.yml/runs?branch=$BRANCH&head_sha=$SHA&per_page=20"

for ((look = 1; look <= looks; look++)); do
  if [ "$look" -gt 1 ]; then sleep "${POLL_SECONDS:-20}"; fi
  # Without an answer it asks again. The error of gh is in the log.
  run="$(gh api "$runs" --jq '.workflow_runs | max_by(.run_started_at) |
    if . then "\(.status) \(.conclusion) \(.html_url)" else "missing" end')" || run=""
  read -r status conclusion url <<<"$run"
  case "$status:$conclusion" in
    completed:success)
      echo "The migrations of $short are on staging." >&2
      exit 0
      ;;
    completed:*)
      echo "The migrations of $short aren't on staging, their run ended with $conclusion: $url"
      exit 1
      ;;
    missing:*)
      if [ "$look" -ge "$looks_without_a_run" ]; then
        echo "The migrations of $short never ran. Start \"Deploy Staging Database Migrations\" by hand on $BRANCH."
        exit 1
      fi
      ;;
  esac
  echo "Waiting for the migrations of $short ($look of $looks): ${run:-no answer from GitHub}" >&2
done
echo "The migrations of $short still weren't done after $(((looks - 1) * ${POLL_SECONDS:-20} / 60)) minutes: ${url:-${run:-no answer from GitHub}}"
exit 1
