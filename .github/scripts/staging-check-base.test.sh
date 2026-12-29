#!/usr/bin/env bash
# Tests staging-check-base.sh in a throwaway repository, with a stand-in for gh.
#
# Usage: .github/scripts/staging-check-base.test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/staging-check-base.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

mkdir "$tmp/bin"
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
[ "$2" = "repos/o/r/actions/workflows/a-check.yml/runs?branch=staging&status=success&per_page=1" ] || exit 64
[ "$GREEN" != "gh fails" ] && echo "$GREEN"
GH
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH" REPO=o/r

git init -q "$tmp/repo" && cd "$tmp/repo"
git config user.email test@example.com && git config user.name test
commit() { git commit -q --allow-empty -m "$1" && git rev-parse HEAD; }
first="$(commit first)" second="$(commit second)" third="$(commit third)"
git checkout -q --detach "$first" && elsewhere="$(commit elsewhere)" && git checkout -q --detach "$third"

check() { # <case> <commit of the last green run> <wanted>
  local out
  out="$(GREEN=$2 "$script" a-check.yml 2>&1)" || out=failed
  if [ "$out" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: $out, wanted $3"
    failures=$((failures + 1))
  fi
}
check "compares with the last commit that passed, not the last merge" "$first" "$first"
check "compares with the previous merge before the first green run" "" "$second"
check "compares with the previous merge when the green commit isn't in this history" "$elsewhere" "$second"
check "compares with the previous merge when the green commit is unknown here" 1111111111111111111111111111111111111111 "$second"
check "stops when GitHub doesn't answer" "gh fails" failed

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
