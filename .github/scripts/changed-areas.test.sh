#!/usr/bin/env bash
# Tests changed-areas.sh in a throwaway repository, one changed file at a time.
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

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
