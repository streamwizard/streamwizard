#!/usr/bin/env bash
# Tests check-migrations.sh in throwaway repositories, on the branch itself, on
# the merge commit CI checks out for a pull request, and on an entry in the merge
# queue.
#
# Usage: .github/scripts/check-migrations.test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/check-migrations.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
unset GITHUB_ACTIONS
failures=0
base=staging   # the branch the cases below are checked against
branch=feature # the branch that is checked
into=""        # the branch the changes go to, when base is only a commit

migration() { # <file> <sql>
  mkdir -p supabase/migrations
  echo "$2" >"supabase/migrations/$1"
}

commit() { git add -A && git -c commit.gpgsign=false commit -qm "$1"; }

# A repo whose `staging` holds one function; `feature` is cut from it.
new_repo() {
  rm -rf "$tmp/repo" && mkdir "$tmp/repo" && cd "$tmp/repo"
  git init -q -b staging
  migration 20260101000000_first.sql 'CREATE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;'
  commit first
  git branch feature
}

merge() { git -c commit.gpgsign=false merge -q --no-ff -m merge "$1"; }

# Merges like GitHub does: the base is the first parent, the branch the second.
merge_commit() {
  git checkout -q --detach "$base"
  merge "$branch"
}

expect() { # <pass|fail> <case> [text the output must hold]
  local want=$1 name=$2 text=${3:-} out status=pass
  out="$(bash "$script" "$base" ${into:+"$into"} 2>&1)" || status=fail
  if [ "$status" = "$want" ] && grep -qF -- "$text" <<<"$out"; then
    echo "ok   $name"
  else
    echo "FAIL $name: wanted $want with '$text', got $status:"
    echo "$out"
    failures=$((failures + 1))
  fi
}

# Runs one case on the branch, then on its merge commit.
expect_both() {
  git checkout -q "$branch"
  expect "$1" "$2 (branch)" "${3:-}"
  merge_commit
  expect "$1" "$2 (merge commit)" "${3:-}"
}

new_repo
git checkout -q feature
migration 20260102000000_second.sql 'CREATE TABLE public.t (id int);'
commit second
expect_both pass "a newer migration"

new_repo
git checkout -q feature
migration 20251231000000_old.sql 'SELECT 1;'
commit old
expect_both fail "a migration older than the base's latest" "is not newer than"

new_repo
git checkout -q feature
migration 20260102_bad.sql 'SELECT 1;'
commit bad
expect_both fail "a malformed name" "Migration names must be"

new_repo
git checkout -q feature
migration 20260102126000_minute_sixty.sql 'SELECT 1;'
commit minute
expect_both fail "a timestamp with minute 60" "is not a date and time"

new_repo
git checkout -q feature
migration 20260101000000_first.sql 'SELECT 2;'
commit edit
expect_both fail "an edited migration" "already exists on"

new_repo
git checkout -q feature
migration 20260103000000_mine.sql 'CREATE OR REPLACE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 3 $$;'
commit mine
git checkout -q staging
migration 20260102000000_theirs.sql 'CREATE OR REPLACE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 2 $$;'
commit theirs
expect_both fail "a function the base redefined after the branch was cut" "Redefines public.f"

git checkout -q feature
git -c commit.gpgsign=false merge -q --no-edit staging
expect_both pass "the same function after taking in the base branch"

# A release: staging holds migrations main doesn't have yet.
release_repo() {
  new_repo
  git branch main
  git checkout -q staging
  migration 20260201000000_waiting.sql 'CREATE OR REPLACE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 2 $$;'
  migration 20260202000000_waiting_too.sql 'SELECT 1;'
  commit waiting
}

release_repo
migration 20261225126000_cms_claim_limits.sql 'SELECT 1;'
commit "the one with minute 60"
base=main branch=staging
expect_both pass "the one known file with minute 60, in a release"

git checkout -q staging
migration 20261225126000_other.sql 'SELECT 1;'
commit "another one with minute 60"
expect_both fail "another file with that same timestamp" "20261225126000_other.sql: Timestamp 20261225126000 is not a date and time"

# A database hotfix: to main first, then the same file to staging.
hotfix() { # <file> <sql>
  release_repo
  git checkout -q feature
  migration "$1" "$2"
  commit hotfix
  base=main branch=feature
}

hotfix 20260101000100_hotfix.sql 'SELECT 1;'
expect_both pass "a hotfix numbered between main and what waits on staging"
base=staging
expect_both fail "that hotfix on staging before main has it" "is not newer than"
git checkout -q main
merge feature
expect_both pass "that hotfix on staging once main has it" "with include_all on"

# More names than a pipe holds, so a reader that stops early breaks the check.
hotfix 20260101000100_hotfix.sql 'SELECT 1;'
git checkout -q staging
for ((i = 10000; i < 15000; i++)); do echo 'SELECT 1;' >"supabase/migrations/202603010$i""_waiting.sql"; done
commit "a long list that waits"
expect_both pass "a hotfix while a long list waits on staging"

# Staging takes it in through a commit of its own; then the release follows.
hotfix 20260101000100_hotfix.sql 'SELECT 1;'
git checkout -q main
merge feature
git checkout -q staging
migration 20260101000100_hotfix.sql 'SELECT 1;'
commit "the hotfix again"
base=main branch=staging
expect_both pass "the release after a hotfix"

hotfix 20260101000100_hotfix.sql 'SELECT 1;'
git checkout -q main
merge feature
git checkout -q feature
migration 20260101000100_hotfix.sql 'SELECT 2;'
commit "another body"
base=staging
expect_both fail "a hotfix that isn't the file main has" "is not newer than"

hotfix 20260201120000_hotfix.sql 'SELECT 1;'
expect_both fail "a hotfix numbered after what waits on staging" "Number a hotfix between 20260101000000 and 20260201000000"

hotfix 20260101000100_hotfix.sql 'CREATE OR REPLACE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 3 $$;'
git checkout -q main
merge feature
git checkout -q feature
merge staging
base=staging
expect_both fail "a hotfix over a newer function on staging" "staging runs this hotfix after it"
git checkout -q feature
migration 20260203000000_f_again.sql 'CREATE OR REPLACE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 2 $$;'
commit "put the newer body back"
expect_both pass "the same hotfix with the newer body put back"

# The merge queue: two pull requests that are both fine on staging. The second is
# merged onto the first, and staging doesn't have either yet.
queue_repo() { # <file> <sql of the first> <file> <sql of the second>
  release_repo
  git checkout -q -b first staging
  migration "$1" "$2"
  commit "the first"
  git checkout -q -b second staging
  migration "$3" "$4"
  commit "the second"
  base=staging branch=first
  expect_both pass "the first of the queue, as a pull request"
  first_entry="$(git rev-parse HEAD)"
  branch=second
  expect_both pass "the second of the queue, as a pull request"
  git checkout -q --detach "$first_entry"
  merge second
}

# As expect, for an entry on top of another commit than the tip of staging.
expect_entry() { # <commit it is merged onto> <pass|fail> <case> [text]
  into=staging base="$1"
  expect "$2" "$3" "${4:-}"
  into="" base=staging
}

one='SELECT 1;' other_f='CREATE OR REPLACE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 9 $$;'
queue_repo 20260301000000_first.sql "$one" 20260302000000_second.sql "$one"
expect_entry "$first_entry" pass "queue: a number newer than the entry before" "1 new migration(s)"

queue_repo 20260302000000_first.sql "$one" 20260301000000_second.sql "$one"
expect_entry "$first_entry" fail "queue: a number older than the entry before" \
  "is not newer than the latest migration on staging with the pull requests before this one in the merge queue (20260302000000)"
expect pass "queue: staging itself doesn't show that" "2 new migration(s)"

queue_repo 20260301000000_first.sql "$one" 20260301000000_second.sql "$one"
expect_entry "$first_entry" fail "queue: the same number as the entry before" "is used by more than one migration"

queue_repo 20260301000000_first.sql "$other_f" 20260302000000_second.sql "$other_f"
expect_entry "$first_entry" fail "queue: a function the entry before redefined" "Redefines public.f"

queue_repo 20260301000000_first.sql "$other_f" 20260302000000_second.sql "$other_f"
git checkout -q --detach "$first_entry"
git -c commit.gpgsign=false cherry-pick second >/dev/null
expect_entry "$first_entry" fail "queue: a squashed entry" "is no merge commit"

# A hotfix that main has goes through the queue too: main is found by the branch,
# not by the commit.
hotfix 20260101000100_hotfix.sql "$one"
git checkout -q main
merge feature
git checkout -q --detach staging
merge feature
expect_entry "$(git rev-parse HEAD^1)" pass "queue: a hotfix from main" "with include_all on"

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
