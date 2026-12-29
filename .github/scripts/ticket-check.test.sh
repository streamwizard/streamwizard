#!/usr/bin/env bash
# Tests ticket-check.sh with a stand-in for gh.
#
# Usage: .github/scripts/ticket-check.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

# Runs the real --jq filter on $COMMENTS, and writes down every change.
mkdir "$tmp/bin"
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
if [ "$2" = "--paginate" ]; then jq -r "$5" <<<"$COMMENTS"; exit; fi
case "$*" in
  *"--method DELETE"*) echo "delete ${4##*/}" >>"$LOG" ;;
  *) echo "comment" >>"$LOG" ;;
esac
GH
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH" LOG="$tmp/log" GH_REPO=owner/repo PR_NUMBER=1

none='[]'
ours='[{"id":5,"user":{"type":"User"},"body":"<!-- ticket-check --> quoted"},{"id":7,"user":{"type":"Bot"},"body":"<!-- ticket-check -->\nNo ticket"}]'

check() { # <case> <expected change> <comments> <title> <branch> <text>
  local got
  : >"$LOG"
  COMMENTS="$3" PR_TITLE="$4" PR_BRANCH="$5" PR_BODY="$6" "$scripts/ticket-check.sh" >/dev/null
  got="$(cat "$LOG")"
  if [ "$got" = "$2" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$2', got '$got'" && failures=$((failures + 1)); fi
}

check "number in the title" "" "$none" "SW-12: Fix clips" "fix/clips" ""
check "number in the branch" "" "$none" "Fix clips" "fix/sw-12-clips" ""
check "no number" "comment" "$none" "Fix clips" "fix/clips" "Some text"
check "no number and no text" "comment" "$none" "Fix clips" "fix/clips" ""
check "number only in the description" "" "$none" "Fix clips" "fix/clips" $'What changed\nSW-12, SW-13'
check "removes the reminder when the description gets the number" "delete 7" "$ours" "Fix clips" "fix/clips" "SW-12"
check "a number of the old project doesn't count" "comment" "$none" "SWIRL-12: Fix clips" "fix/swirl-12" ""
check "letters before the number don't count" "comment" "$none" "Fix nsw-12" "fix/clips" ""
check "no ticket in the text" "" "$none" "Fix clips" "fix/clips" $'What changed\nNo ticket.'
check "reminds only once" "" "$ours" "Fix clips" "fix/clips" ""
check "removes the reminder when the number is added" "delete 7" "$ours" "SW-12: Fix clips" "fix/clips" ""
check "removes the reminder for no ticket" "delete 7" "$ours" "Fix clips" "fix/clips" "no ticket"
# shellcheck disable=SC2016
check "text is never run" "comment" "$none" '$(touch pwned) `id`' "fix/clips" '"; exit 1'

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
