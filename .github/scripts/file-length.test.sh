#!/usr/bin/env bash
# Tests file-length.sh in a throwaway repository, on the branch itself and on
# the merge commit CI checks out for a pull request.
#
# Usage: .github/scripts/file-length.test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/file-length.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
unset GITHUB_ACTIONS
failures=0

file() { # <path> <lines> [first line]
  mkdir -p "$(dirname "$1")"
  { echo "${3:-// first}"; seq -f "const line%g = 1;" 2 "$2"; } >"$1"
}
commit() { git add -A && git -c commit.gpgsign=false commit -qm "$1"; }

# staging has a long file and a short one; feature is cut from it.
new_branch() {
  rm -rf "$tmp/repo" && mkdir "$tmp/repo" && cd "$tmp/repo"
  git init -q -b staging
  file apps/a/src/long.ts 500
  file apps/a/src/short.ts 400
  commit first
  git checkout -qb feature
}

expect() { # <pass|fail> <case> [text in the output]
  commit "$2"
  local where out result
  for where in branch merge; do
    if [ "$where" = merge ]; then
      git checkout -q --detach staging
      git -c commit.gpgsign=false merge -q --no-ff -m merge feature
    fi
    result=pass
    out="$(bash "$script" staging 2>&1)" || result=fail
    if [ "$result" != "$1" ] || [[ "$out" != *"${3:-}"* ]]; then
      echo "FAIL ($where): $2: expected $1 with '${3:-}', got $result:"
      echo "$out"
      failures=$((failures + 1))
    fi
  done
}

new_branch; file apps/a/src/new.ts 400
expect pass "a new file of 400 lines" "No file over 400"
new_branch; file apps/a/src/new.tsx 401
expect fail "a new file of 401 lines" "apps/a/src/new.tsx: 401 lines, and 400"
new_branch; file apps/a/src/short.ts 401
expect fail "a file that goes over the limit" "apps/a/src/short.ts: 401 lines, and 400"
new_branch; file apps/a/src/long.ts 501
expect fail "a long file that grows" "501 lines, up from 500"
new_branch; file apps/a/src/long.ts 450
expect pass "a long file that gets shorter"
new_branch; file apps/a/src/long.ts 500 "// changed"
expect pass "a long file that changes and stays as long"
new_branch; mkdir -p packages/b/src; git mv apps/a/src/long.ts packages/b/src/moved.ts
expect pass "a long file that moves"
new_branch; git rm -q apps/a/src/long.ts
expect pass "a long file that goes"
new_branch; file apps/a/src/new.test.ts 900; file packages/b/src/types/supabase.ts 900; file apps/a/src/data.json 900; file scripts/x.ts 900
expect pass "a test, generated types, another kind of file and another folder"
new_branch; file apps/a/src/list.ts 900 "// file-length-ok: one list of every event"
expect pass "a list that says why it is long"
new_branch; file apps/a/src/list.ts 900 "// file-length-ok:"
expect fail "a list that doesn't say why" "900 lines"

# The merge queue: the base is the entry before, which staging doesn't have yet.
new_branch; file apps/a/src/new.ts 401; commit "the entry before"
entry=$(git rev-parse HEAD)
git checkout -q -b second staging; file apps/a/src/other.ts 10; commit second
git checkout -q --detach "$entry"; git -c commit.gpgsign=false merge -q --no-ff -m merge second
if ! bash "$script" "$entry" >/dev/null; then
  echo "FAIL (queue): an entry has to answer for a file of the entry before"
  failures=$((failures + 1))
fi

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
echo "file-length.sh: all cases passed."
