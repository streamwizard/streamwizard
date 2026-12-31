#!/usr/bin/env bash
# Checks that ci.yml, and what it calls, also works in GitHub's merge queue.
# There is no pull request then: github.base_ref and github.event.pull_request are
# empty, and a check that uses only those compares with nothing. What the scripts
# do with an entry of the queue is in their own tests.
#
# Usage: .github/scripts/merge-queue.test.sh
set -euo pipefail
cd "$(dirname "$0")/../workflows"
failures=0

report() { # <case> <what is wrong, or nothing>
  if [ -z "$2" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1:"
    echo "$2"
    failures=$((failures + 1))
  fi
}
# Prints the text when the file doesn't hold it.
lacks() { grep -qF -- "$2" "$1" || echo "$1 has no: $2"; }

mapfile -t called < <(sed -nE 's#^ +uses: \./\.github/workflows/(.+\.yml)$#\1#p' ci.yml | sort -u)
if [ "${#called[@]}" -eq 0 ]; then report "finds the workflows ci.yml calls" "none"; fi

report "ci.yml runs for the merge queue" "$(lacks ci.yml "  merge_group:"; lacks ci.yml "    types: [checks_requested]")"
report "the base is the commit an entry is merged onto" \
  "$(lacks ci.yml "QUEUE_BASE: \${{ github.event.merge_group.base_sha }}"; lacks ci.yml "echo \"base=\$QUEUE_BASE\""; lacks ci.yml "base: \${{ steps.areas.outputs.base }}")"
report "the areas and the secret scan start at that base" \
  "$(lacks ci.yml "changed-areas.sh \"\${QUEUE_BASE:-HEAD^1}\" HEAD"; lacks ci.yml "\${QUEUE_BASE:-HEAD^1}..HEAD")"
report "the checks compare with the base they get" \
  "$(lacks db-check.yml "check-migrations.sh \"\${BASE:-\$branch}\""; lacks pr-check.yml "BASE: \${{ inputs.base ||"; lacks pr-check.yml "file-length.sh \"\$BASE\"")"
report "no called check is only for pull requests" \
  "$(grep -nE "event_name *[!=]= *'|GITHUB_(BASE|HEAD)_REF" "${called[@]}" || true)"
report "every entry has its own concurrency group" \
  "$(lacks ci.yml "group: ci-\${{ github.event.pull_request.number || github.event.merge_group.head_sha }}")"
report "every use of the pull request has another value for the queue" \
  "$(grep -nE 'github\.(base_ref|head_ref|event\.pull_request)' ci.yml "${called[@]}" | grep -vE '\|\| *github\.event\.merge_group\.|inputs\.base \|\|' || true)"
report "no cache is saved for everything that isn't a pull request" \
  "$(grep -nE "save-if:.*event_name" ci.yml "${called[@]}" || true)"

# ci.yml has to pass the base on, or the check compares with origin/ and nothing.
for workflow in "${called[@]}"; do
  grep -qE '^      base:$' "$workflow" || continue
  report "ci.yml gives $workflow the base" \
    "$(grep -qF "base: \${{ needs.changes.outputs.base }}" <<<"$(grep -A3 -F "uses: ./.github/workflows/$workflow" ci.yml)" || echo "no base")"
done

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
