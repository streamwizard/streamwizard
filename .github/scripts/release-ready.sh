#!/usr/bin/env bash
# First step of a release (deploy-prod.yml), before anything changes: does the
# token of the release app work, is this commit still the newest one on main,
# and does main hold everything that production has?
#
# Env: GH_TOKEN (of the release app), ACTIONS_TOKEN (reads this repo's runs),
# REPO, SHA. Writes newest=true|false to $GITHUB_OUTPUT.
set -euo pipefail

if [ -z "${GH_TOKEN:-}" ]; then
  echo "::error::There is no token of the release app. Nothing was migrated or merged."
  exit 1
fi

if ! main_sha=$(gh api "repos/$REPO/commits/main" --jq '.sha'); then
  echo "::error::GitHub refused the token of the release app. Is the app still installed on this repository? Nothing was migrated or merged."
  exit 1
fi

if [ "$main_sha" = "$SHA" ]; then
  # A rollback changes files on production only. Merging main on top of it would
  # bring back half of the new code.
  only_there=$(gh api "repos/$REPO/compare/main...production" --jq '.files | length')
  if [ "$only_there" != "0" ]; then
    echo "::error::production has changes to $only_there file(s) that main doesn't have, such as a rollback. Nothing was migrated or merged. docs/going-back.md says how to release again."
    exit 1
  fi
  echo "Releasing ${SHA:0:8}, the newest commit on main."
  echo "newest=true" >>"$GITHUB_OUTPUT"
  exit 0
fi

# A newer commit ships this one too, but only when it has a run of its own.
state=$(GH_TOKEN="$ACTIONS_TOKEN" gh run list --repo "$REPO" --workflow deploy-prod.yml --branch main --commit "$main_sha" --limit 1 \
  --json status,conclusion --jq '.[0] | if . == null then "missing" elif .status == "completed" then .conclusion else "waiting" end')
case "$state" in
  waiting | success)
    echo "::notice::main is at ${main_sha:0:8}, not ${SHA:0:8}. The run for that commit does this release."
    echo "newest=false" >>"$GITHUB_OUTPUT"
    ;;
  *)
    echo "::error::main is at ${main_sha:0:8}, not ${SHA:0:8}, and the run for that commit is: $state. Nothing was migrated or merged. Start this workflow by hand on main."
    exit 1
    ;;
esac
