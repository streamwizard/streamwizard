#!/usr/bin/env bash
# jscpd (bun run check:dupes) leaves out a file over its maxLines or maxSize
# without a word. Fails when a file it should compare is over one of them.
#
# Usage: .github/scripts/dupes-limits.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

# What isn't set in .jscpd.json has jscpd's own limit.
max_lines="$(jq -r '.maxLines // 1000' .jscpd.json)"
max_size="$(jq -r '.maxSize // "100kb"' .jscpd.json)"
max_bytes="$(tr '[:lower:]' '[:upper:]' <<<"${max_size%b}" | numfmt --from=iec)"

mapfile -t paths < <(jq -r '(.path[] | ":(glob)\(.)/**/*.ts", ":(glob)\(.)/**/*.tsx"), (.ignore[] | ":(glob,exclude)\(.)")' .jscpd.json)
mapfile -t files < <(git ls-files -- "${paths[@]}")
if [ "${#files[@]}" = 0 ]; then
  echo "::error::Found no files to compare. Look at the paths in .jscpd.json."
  exit 1
fi

# jscpd counts one line more than wc: what follows the last line break.
left_out="$(wc -lc -- "${files[@]}" | awk -v lines="$max_lines" -v bytes="$max_bytes" '$3 != "total" && ($1 >= lines || $2 > bytes)')"
if [ -n "$left_out" ]; then
  echo "::error::The duplicate-code check leaves out these files (lines, bytes, file). The limits in .jscpd.json are $max_lines lines and $max_size:"
  echo "$left_out"
  exit 1
fi
echo "The duplicate-code check compares all ${#files[@]} files."
