#!/usr/bin/env bash
# Tests changed-areas.sh in a throwaway repository: one changed file at a time,
# then the merge commits of a pull request and of the merge queue.
#
# Usage: .github/scripts/changed-areas.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

git init -q "$tmp/repo"
commit() { git -C "$tmp/repo" add -A && git -C "$tmp/repo" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q --allow-empty -m "$1"; }
commit first

# The areas of a change to one file, as "code db".
areas_of() { # <path>
  mkdir -p "$tmp/repo/$(dirname "$1")"
  echo x >>"$tmp/repo/$1"
  commit "$1"
  (cd "$tmp/repo" && "$scripts/changed-areas.sh" HEAD^ HEAD) | sed -n 's/=true$//p' | xargs
}

is() { # <path> <areas>
  local got
  got="$(areas_of "$1")"
  if [ "$got" = "$2" ]; then echo "ok   $1"; else echo "FAIL $1: wanted '$2', got '$got'" && failures=$((failures + 1)); fi
}

is README.md ""
is packages/metrics/src/buckets.ts "code"
is supabase/migrations/20260101000000_a.sql "db"
is apps/docs/guides/a.mdx "code docs"
is .github/workflows/staging-check.yml "scripts"

# check-deployed.test.sh looks in these files for the commit in the health answer.
answers="$(cd "$scripts/../.." && git grep -lF 'from "@repo/sentry/commit"' -- apps)"
for file in $answers; do is "$file" "code scripts"; done

# Merges like GitHub does: the base is the first parent, the branch the second.
in_repo() { git -C "$tmp/repo" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false "$@"; }
staging="$(in_repo rev-parse HEAD)"
branch() { # <name> <path>
  in_repo checkout -q -b "$1" "$staging"
  mkdir -p "$tmp/repo/$(dirname "$2")"
  echo x >"$tmp/repo/$2"
  commit "$1"
}
branch database supabase/migrations/20260102000000_b.sql
branch app packages/metrics/src/new.ts
in_repo checkout -q --detach "$staging"
in_repo merge -q --no-ff -m "entry 1" database
entry="$(in_repo rev-parse HEAD)"
in_repo merge -q --no-ff -m "entry 2" app

between() { # <case> <base> <head> <areas>
  local got
  got="$(cd "$tmp/repo" && "$scripts/changed-areas.sh" "$2" "$3" | sed -n 's/=true$//p' | xargs)"
  if [ "$got" = "$4" ]; then echo "ok   $1"; else echo "FAIL $1: wanted '$4', got '$got'" && failures=$((failures + 1)); fi
}
between "a pull request, against its first parent" "$entry^1" "$entry" "db"
between "the second entry in the queue, against the one before" "$entry" HEAD "code"
between "two entries in one group, against what they are merged onto" "$staging" HEAD "code db"

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
