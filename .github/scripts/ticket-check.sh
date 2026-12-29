#!/usr/bin/env bash
# Leaves one comment on a pull request without a ticket number (SW-123) in its
# title, branch or description (the places Pogress reads), and removes it once the
# number is there. "No ticket" in the title or the description turns the
# reminder off. Used by ticket-check.yml.
#
# Env: GH_TOKEN (pull-requests: write), GH_REPO, PR_NUMBER, PR_TITLE, PR_BRANCH,
# PR_BODY
set -euo pipefail

marker="<!-- ticket-check -->"

comment="$(gh api --paginate "repos/$GH_REPO/issues/$PR_NUMBER/comments" \
  --jq ".[] | select(.user.type == \"Bot\" and (.body | startswith(\"$marker\"))) | .id" | head -n 1)"

if grep -qiE '(^|[^a-z0-9])sw-[0-9]+' <<<"$PR_TITLE"$'\n'"$PR_BRANCH"$'\n'"${PR_BODY:-}"; then
  echo "Found a ticket number."
elif grep -qiE '(^|[^a-z])no ticket([^a-z]|$)' <<<"$PR_TITLE"$'\n'"${PR_BODY:-}"; then
  echo "Marked as \"no ticket\"."
else
  echo "No ticket number."
  if [ -z "$comment" ]; then
    gh api "repos/$GH_REPO/issues/$PR_NUMBER/comments" --silent -f body="$marker
**No ticket number yet.** Put it in the title, like \`SW-123: Fix the clip list\`, or in the description, like \`closes SW-123\`, so Pogress follows this pull request.

No ticket for this one? Write \"no ticket\" in the description. You can merge either way."
  fi
  exit 0
fi

if [ -n "$comment" ]; then
  gh api --method DELETE "repos/$GH_REPO/issues/comments/$comment" --silent
fi
