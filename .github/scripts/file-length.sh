#!/usr/bin/env bash
# Checks that a branch adds no long TypeScript file: over 400 lines, and longer
# than it was on the branch it goes to. So a file that is long already may stay,
# or get shorter, but not grow. Tests, fixtures and generated files don't count.
# A file that is one long list, such as a schema, may say so in its first 5 lines:
#   // file-length-ok: <why it should stay in one file>
#
# Usage: .github/scripts/file-length.sh origin/staging
set -euo pipefail

base=${1:?usage: file-length.sh <base>}
max=400

# In a pull request CI checks out the merge commit, and this is its first parent.
from=$(git merge-base "$base" HEAD)

skip='\.(test|db-test|fixture|d)\.tsx?$|/(test|generated)/|/test-support\.ts$|/types/supabase\.ts$'

# lines <commit> <path>: 0 for a file that isn't there.
lines() { git show "$1:$2" 2>/dev/null | wc -l; }

failed=0
# With -M a moved file is one line, "R<score> <old> <new>"; the others have one path.
while IFS=$'\t' read -r status old new; do
  path=${new:-$old}
  [[ $path =~ \.tsx?$ && ! $path =~ $skip ]] || continue
  now=$(lines HEAD "$path")
  [ "$now" -gt "$max" ] || continue
  before=0
  [ "$status" = A ] || before=$(lines "$from" "$old")
  [ "$now" -gt "$before" ] || continue
  grep -qE 'file-length-ok: .+' <<<"$(git show "HEAD:$path" | sed -n 1,5p)" && continue
  failed=1
  message="$now lines, and $max is the most. Move a part with its own job to its own file."
  [ "$before" -le "$max" ] || message="$now lines, up from $before. A file over $max lines may not grow: move a part to its own file."
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error file=$path::$message"; else echo "$path: $message"; fi
done < <(git diff --name-status -M --diff-filter=AMR "$from" HEAD -- apps packages)

[ "$failed" -eq 1 ] || echo "No file over $max lines was added or grew."
exit "$failed"
