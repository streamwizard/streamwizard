# shellcheck shell=bash
# Sourced by release-ready.sh and release-merge.sh: main has a newer commit, and
# that one only takes the release over when it has a run of its own.

# Prints the state of deploy-prod.yml for a commit: "missing", "waiting" (or
# running), or how it ended. A run shows up a moment after the push, so it looks
# a few times before it says "missing". Env: ACTIONS_TOKEN (reads this repo's
# runs), REPO.
newer_run_state() { # <commit>
  local state
  for _ in 1 2 3 4; do
    state=$(GH_TOKEN="$ACTIONS_TOKEN" gh run list --repo "$REPO" --workflow deploy-prod.yml --branch main --commit "$1" --limit 1 \
      --json status,conclusion --jq '.[0] | if . == null then "missing" elif .status == "completed" then .conclusion else "waiting" end') || state=unknown
    if [ "$state" != missing ]; then break; fi
    sleep "${RETRY_SECONDS:-10}"
  done
  echo "$state"
}
