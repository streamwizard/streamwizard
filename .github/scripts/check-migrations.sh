#!/usr/bin/env bash
# Checks the migrations a branch adds against its base branch, before merge.
# Catches what makes the deploy-*-db workflows fail or silently undo work:
#
#   1. a new migration older than the newest one on the base branch
#      (`supabase db push` refuses it), or a hotfix on main with a number that
#      would block the next release
#   2. a malformed name, a timestamp that is no date and time, or one used
#      twice
#   3. an edit to a migration that already exists on the base branch
#      (it never runs again remotely)
#   4. a CREATE FUNCTION for a function the base branch redefined after this
#      branch was cut (the old body would overwrite the newer one)
#
# A database hotfix goes to main first and to staging after it, as the same file:
# see "Database hotfixes" in .claude/rules/architecture/database.md.
#
# Usage: .github/scripts/check-migrations.sh [base] [branch]
#   base    what to compare with (default origin/staging)
#   branch  the branch the changes go to, when base is only a commit: an entry in
#           the merge queue comes after staging and the entries before it
# Only committed changes are checked. Run `git fetch origin` first.
set -euo pipefail

BASE="${1:-origin/staging}"
INTO="${2:-$BASE}"
# What the messages call the base.
base_name="$INTO"
if [ "$INTO" != "$BASE" ]; then base_name="$INTO with the pull requests before this one in the merge queue"; fi
DIR="supabase/migrations"
# Minute 60, on staging since before the date check. Databases have run it under
# this name, so it keeps it.
ODD_TIMESTAMP="20261225126000_cms_claim_limits.sql"
errors=0

err() {
  local file="$1" msg="$2"
  errors=$((errors + 1))
  if [ -n "${GITHUB_ACTIONS:-}" ]; then
    echo "::error file=${file}::${msg}"
  else
    echo "ERROR ${file}: ${msg}"
  fi
}

if ! git rev-parse --verify -q "$BASE" >/dev/null; then
  echo "Base ref $BASE not found. Run: git fetch origin" >&2
  exit 2
fi

# A squashed or rebased entry doesn't show which commits are the PR's own, and
# check 4 would compare with nothing.
if [ "$INTO" != "$BASE" ] && ! git rev-parse --verify -q HEAD^2 >/dev/null; then
  echo "This entry of the merge queue is no merge commit. Set the queue's merge method to \"merge commit\"." >&2
  exit 2
fi

# CI checks out the PR's merge commit, whose merge base with the base branch is
# simply that branch's tip. The branch itself is the second parent.
branch=HEAD
if git rev-parse --verify -q HEAD^2 >/dev/null && git merge-base --is-ancestor HEAD^1 "$BASE"; then
  branch=HEAD^2
fi
merge_base="$(git merge-base "$BASE" "$branch")"

# The branch a hotfix also has to fit: staging for a PR to main, and main for a
# PR to staging.
case "$INTO" in
  *staging) other="${INTO%staging}main" ;;
  *main) other="${INTO%main}staging" ;;
  *) other="" ;;
esac
if [ -n "$other" ] && ! git rev-parse --verify -q "$other" >/dev/null; then other=""; fi

# True when a file is the same at two revisions.
same_file() {
  local a b
  a="$(git rev-parse --verify -q "$1:$3")" && b="$(git rev-parse --verify -q "$2:$3")" && [ "$a" = "$b" ]
}

# Migration timestamps at a revision, oldest first.
timestamps_at() {
  git ls-tree --name-only "$1" "$DIR/" | sed 's#.*/##' | grep -oE '^[0-9]{14}' | sort || true
}

# Function names defined in a file at a given revision, normalised to
# schema.name (public when unqualified), one per line.
functions_in() {
  local rev="$1" file="$2"
  git show "${rev}:${file}" 2>/dev/null \
    | grep -oiE 'create[[:space:]]+(or[[:space:]]+replace[[:space:]]+)?function[[:space:]]+[a-z0-9_."]+' \
    | awk '{print tolower($NF)}' \
    | tr -d '"' \
    | awk '{ if (index($0, ".") == 0) print "public." $0; else print $0 }' \
    | sort -u || true
}

# True when a 14-digit timestamp is a real date and time (YYYYMMDDHHMMSS).
is_date_time() {
  local ts="$1"
  local month=$((10#${ts:4:2})) day=$((10#${ts:6:2})) hour=$((10#${ts:8:2})) minute=$((10#${ts:10:2})) second=$((10#${ts:12:2}))
  [ "$month" -ge 1 ] && [ "$month" -le 12 ] && [ "$day" -ge 1 ] && [ "$day" -le 31 ] \
    && [ "$hour" -le 23 ] && [ "$minute" -le 59 ] && [ "$second" -le 59 ]
}

latest_base="$(timestamps_at "$BASE" | tail -1)"

# A hotfix reaches both branches through its own commits, so a file can look new
# here while the base already has it.
added=""
for f in $(git diff --name-only --diff-filter=A "$BASE"...HEAD -- "$DIR" | grep '\.sql$' || true); do
  same_file "$BASE" HEAD "$f" || added="$added$f"$'\n'
done
changed="$(git diff --name-only --diff-filter=MDR "$BASE"...HEAD -- "$DIR" | grep '\.sql$' || true)"

# The oldest migration staging still has to release and this branch doesn't hold.
first_waiting=""
if [[ "$other" == *staging ]]; then
  # Not `head`: it stops reading, and with pipefail that ends the script.
  first_waiting="$(comm -13 <(timestamps_at HEAD) <(timestamps_at "$other") | sed -n 1p)"
fi

# True for a hotfix that main already has, on its way to staging.
from_main() { [[ "$other" == *main ]] && same_file "$other" HEAD "$1"; }

# 1 + 2: names and order of new migrations.
for f in $added; do
  name="$(basename "$f")"
  if ! [[ "$name" =~ ^[0-9]{14}_[a-z0-9_]+\.sql$ ]]; then
    err "$f" "Migration names must be <14-digit timestamp>_<snake_case>.sql."
    continue
  fi
  ts="${name:0:14}"
  if [ "$name" != "$ODD_TIMESTAMP" ] && ! is_date_time "$ts"; then
    err "$f" "Timestamp $ts is not a date and time (YYYYMMDDHHMMSS)."
  fi
  if [ -n "$latest_base" ] && [ "$ts" -le "$latest_base" ]; then
    if from_main "$f"; then
      echo "Hotfix from main: $name. After the merge, run the staging migration workflow by hand with include_all on."
    else
      err "$f" "Timestamp $ts is not newer than the latest migration on $base_name ($latest_base). Rename it to a newer timestamp, or the deploy workflow refuses it."
    fi
  elif [ -n "$first_waiting" ] && [ "$ts" -ge "$first_waiting" ]; then
    err "$f" "Timestamp $ts is not older than the migrations that wait on $other for the next release (from $first_waiting), so that release would be refused. Number a hotfix between $latest_base and $first_waiting."
  fi
done

dupes="$(timestamps_at HEAD | uniq -d)"
for ts in $dupes; do
  err "$DIR" "Timestamp $ts is used by more than one migration."
done

# 3: existing migrations must never change.
for f in $changed; do
  err "$f" "This migration already exists on $base_name. Editing, renaming or deleting it has no effect on databases that already ran it. Add a new migration instead."
done

# 4: functions the base branch redefined after this branch was cut.
functions_in_all() { # <rev> <files>
  local file
  for file in $2; do functions_in "$1" "$file"; done | sort -u
}
base_since="$(git diff --name-only --diff-filter=AM "$merge_base" "$BASE" -- "$DIR" | grep '\.sql$' || true)"
base_funcs="$(functions_in_all "$BASE" "$base_since")"
for f in $added; do
  funcs="$(functions_in HEAD "$f")"
  if [ -z "$funcs" ]; then continue; fi
  if ! from_main "$f"; then
    for fn in $(comm -12 <(echo "$funcs") <(echo "$base_funcs")); do
      err "$f" "Redefines $fn, which $base_name also changed after this branch was cut. Rebase on $INTO and start from the latest body of $fn, or this migration undoes that change."
    done
    continue
  fi
  # Staging runs this hotfix after all it has already. A newer body there is
  # lost, unless this branch puts it back in a migration of its own.
  newer="$(functions_in_all "$BASE" "$(git ls-tree --name-only "$BASE" "$DIR/" | awk -v f="$f" '$0 > f')")"
  restored="$(functions_in_all HEAD "$(awk -v f="$f" '$0 > f' <<<"$added")")"
  for fn in $(comm -12 <(echo "$funcs") <(comm -23 <(echo "$newer") <(echo "$restored"))); do
    err "$f" "Redefines $fn, which a newer migration on $base_name defines too, and staging runs this hotfix after it. Add a migration with the latest body of $fn."
  done
done

count="$(echo "$added" | grep -c . || true)"
if [ "$errors" -gt 0 ]; then
  echo "Migration check failed: $errors problem(s) in $count new migration(s) against $base_name."
  exit 1
fi
echo "Migration check passed: $count new migration(s) against $base_name (latest there: ${latest_base:-none})."
