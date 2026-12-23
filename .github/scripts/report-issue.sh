#!/usr/bin/env bash
# Tells the team about a failed scheduled run with a GitHub issue. One open
# issue per title at a time: a new failure comments on it.
#
# Usage: report-issue.sh <title> <file with the text>
# Env: GH_TOKEN (issues: write), GH_REPO, RUN_URL
set -euo pipefail

title="$1"
body="$(mktemp)"
trap 'rm "$body"' EXIT
cat "$2" >"$body"
printf '\n[Workflow run](%s)\n' "$RUN_URL" >>"$body"

number="$(gh issue list --state open --search "in:title \"$title\"" --json number,title |
  jq -r --arg title "$title" 'map(select(.title == $title)) | .[0].number // empty')"
if [ -n "$number" ]; then
  gh issue comment "$number" --body-file "$body"
else
  gh issue create --title "$title" --body-file "$body"
fi
