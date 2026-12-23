#!/usr/bin/env bash
# Last step of deploy-staging-db.yml: moves the branch staging-live to the
# commit whose migrations are on staging now. Dokploy can deploy the staging
# apps from that branch (docs/dokploy-deploy.md).
#
# Env: GH_TOKEN (contents: write), REPO, SHA
set -euo pipefail

branch=staging-live
current=$(gh api "repos/$REPO/git/matching-refs/heads/$branch" \
  --jq "map(select(.ref == \"refs/heads/$branch\")) | .[0].object.sha // empty")

if [ -z "$current" ]; then
  gh api --method POST "repos/$REPO/git/refs" -f "ref=refs/heads/$branch" -f "sha=$SHA" --silent
  echo "Made $branch at ${SHA:0:8}."
  exit 0
fi

# A run that is started again can hold an older commit. That never moves back.
state=$(gh api "repos/$REPO/compare/$current...$SHA" --jq '.status')
case "$state" in
  identical | behind)
    echo "$branch is at ${current:0:8}, which has ${SHA:0:8} already."
    ;;
  ahead)
    gh api --method PATCH "repos/$REPO/git/refs/heads/$branch" -f "sha=$SHA" -F force=false --silent
    echo "Moved $branch from ${current:0:8} to ${SHA:0:8}."
    ;;
  *)
    echo "::error::$branch holds commits that staging doesn't have ($state). Only this workflow may move it: set it back to a commit of staging and run this job again."
    exit 1
    ;;
esac
