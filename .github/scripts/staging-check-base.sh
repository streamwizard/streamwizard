#!/usr/bin/env bash
# Prints the commit staging-check.yml compares staging with: the newest one it
# passed on. So a run also covers the merges before it whose run was replaced by
# a newer push or went red. Before the first green run: the previous merge.
#
# Env: GH_TOKEN (actions: read), REPO
set -euo pipefail

base="$(gh api "repos/$REPO/actions/workflows/staging-check.yml/runs?branch=staging&status=success&per_page=1" \
  --jq '.workflow_runs[0].head_sha // empty')"
if [ -z "$base" ] || ! git merge-base --is-ancestor "$base" HEAD 2>/dev/null; then
  base="$(git rev-parse HEAD^1)"
fi
echo "$base"
