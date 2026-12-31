#!/usr/bin/env bash
# The TypeScript tests that read a file outside their own app or package, such as
# a migration, a page of the docs or a screen of the phone app. Turbo only follows
# the dependencies in package.json, so it skips them when only that other file
# changes. They are quick, so cross-folder-check.yml always runs them.
#
# A test counts when it, or a file it imports, holds a relative path that ends
# outside its app or package.
#
# Usage: cross-folder-tests.sh        one test file per line
#        cross-folder-tests.sh --run  runs them
set -euo pipefail
cd "$(dirname "$0")/../.."

# The TypeScript files with a path that goes up further than their own workspace.
reads_outside() {
  git grep -F '..' -- 'apps/*.ts' 'apps/*.tsx' 'packages/*.ts' 'packages/*.tsx' | awk '
    {
      file = substr($0, 1, index($0, ":") - 1)
      line = substr($0, length(file) + 2)
      # join(dir, "..", "..") is the same as join(dir, "../..").
      gsub(/["'\''], *["'\'']/, "/", line)
      folders = split(file, parts, "/") - 3
      while (match(line, /(^|[^A-Za-z0-9_.\/-]\/?)\.\.(\/\.\.)*/)) {
        path = substr(line, RSTART, RLENGTH)
        line = substr(line, RSTART + RLENGTH)
        if (gsub(/\.\./, "", path) > folders) { print file; break }
      }
    }' | sort -u
}

# The files of the same workspace that import this one.
importers() { # <file>
  local name
  name="$(basename "$1")"
  git grep -lE "/${name%.*}(\.tsx?)?[\"']" -- "$(cut -d/ -f1,2 <<<"$1")/*.ts" "$(cut -d/ -f1,2 <<<"$1")/*.tsx" || true
}

tests() {
  local seen=$'\n' file
  local queue=()
  mapfile -t queue < <(reads_outside)
  while [ "${#queue[@]}" -gt 0 ]; do
    file="${queue[0]}"
    queue=("${queue[@]:1}")
    if [[ "$seen" == *$'\n'"$file"$'\n'* ]]; then continue; fi
    seen+="$file"$'\n'
    if [[ "$file" =~ \.test\.tsx?$ ]]; then
      echo "$file"
    else
      mapfile -t -O "${#queue[@]}" queue < <(importers "$file")
    fi
  done | sort
}

list="$(tests)"
if [ -z "$list" ]; then
  echo "::error::Found no test that reads outside its own folder." >&2
  exit 1
fi
if [ "${1:-}" != --run ]; then echo "$list" && exit 0; fi

root="$PWD"
status=0
mapfile -t workspaces < <(cut -d/ -f1,2 <<<"$list" | sort -u)
for workspace in "${workspaces[@]}"; do
  mapfile -t files < <(grep "^$workspace/" <<<"$list" | sed "s|^$workspace/|./|")
  echo "== $workspace"
  (cd "$root/$workspace" && SKIP_ENV_VALIDATION=1 bun test --isolate "${files[@]}") || status=1
done
exit "$status"
