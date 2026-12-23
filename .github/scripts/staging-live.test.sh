#!/usr/bin/env bash
# Tests staging-live.sh with a stand-in for gh, and that deploy-staging-db.yml
# calls it only after the migrations.
#
# Usage: .github/scripts/staging-live.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
workflow="$scripts/../workflows/deploy-staging-db.yml"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

mkdir "$tmp/bin"
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$*" in
  "api repos/o/r/git/matching-refs/heads/staging-live "*) echo "$CURRENT" ;;
  "api repos/o/r/compare/bbbbbbbbbb...aaaaaaaaaa "*) echo "$STATE" ;;
  "api --method "*) echo "gh $*" && [ "$WRITES" = yes ] ;;
  *) echo "unexpected: gh $*" >&2 && exit 64 ;;
esac
GH
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH" REPO=o/r SHA=aaaaaaaaaa

check() { # <pass|fail> <case> <current commit> <state> <writes?> <number of writes> <text>
  local out status=pass
  out="$(CURRENT=$3 STATE=$4 WRITES=$5 "$scripts/staging-live.sh" 2>&1)" || status=fail
  if [ "$status" = "$1" ] && [ "$(grep -c "^gh api --method" <<<"$out")" = "$6" ] && grep -qF -- "$7" <<<"$out"; then
    echo "ok   $2"
  else
    echo "FAIL $2: $status"$'\n'"$out"
    failures=$((failures + 1))
  fi
}
check pass "the first time makes the branch" "" "" yes 1 "--method POST repos/o/r/git/refs -f ref=refs/heads/staging-live -f sha=aaaaaaaaaa"
check pass "a newer commit moves it, without force" bbbbbbbbbb ahead yes 1 "--method PATCH repos/o/r/git/refs/heads/staging-live -f sha=aaaaaaaaaa -F force=false"
check pass "the same commit again changes nothing" bbbbbbbbbb identical yes 0 "has aaaaaaaa already"
check pass "an older run started again never moves it back" bbbbbbbbbb behind yes 0 "has aaaaaaaa already"
check fail "commits that staging doesn't have stop it" bbbbbbbbbb diverged yes 0 "::error::"
check fail "a move that GitHub refuses is red" bbbbbbbbbb ahead no 1 "--method PATCH"

live="$(awk '/^  live:/ {on = 1; next} /^  [a-z]/ {on = 0} on' "$workflow")"
holds() { # <case> <line the job must have>
  if grep -qxF -- "$2" <<<"$live"; then echo "ok   $1"; else echo "FAIL $1" && failures=$((failures + 1)); fi
}
holds "workflow: only after the migrations" "    needs: deploy"
holds "workflow: only when it is switched on, and only from staging" \
  "    if: vars.STAGING_WAITS_FOR_MIGRATION == 'true' && github.ref == 'refs/heads/staging'"

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
