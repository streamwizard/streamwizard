#!/usr/bin/env bash
# Lists source files over the size limits in docs/live/dev/code-structure.md.
#
#   Rust   crates/**/*.rs                target 500 lines, hard max 800
#   Kotlin mobile/android/app/src/**/*.kt  target 400 lines, hard max 600
#
# Files over the target are listed as "over target"; files over the hard max
# as "OVER MAX". Exit 1 when any file is over the hard max, unless --warn.
# Reads files only, changes nothing. CI runs it (rust-check.yml).
# Usage: scripts/dev/file-sizes.sh [--warn] [--max-only]
set -u

cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 2

warn_only=0
max_only=0
for arg in "$@"; do
  case "$arg" in
    --warn) warn_only=1 ;;
    --max-only) max_only=1 ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $arg (try --help)" >&2; exit 2 ;;
  esac
done

RS_TARGET=500
RS_MAX=800
KT_TARGET=400
KT_MAX=600

over_max=0
over_target=0

# check <target> <max> <find args...>
check() {
  local target=$1 max=$2
  shift 2
  while read -r lines path; do
    [ "$path" = "total" ] && continue
    if [ "$lines" -gt "$max" ]; then
      printf 'OVER MAX     %5d  %s (max %d)\n' "$lines" "$path" "$max"
      over_max=$((over_max + 1))
    elif [ "$lines" -gt "$target" ]; then
      over_target=$((over_target + 1))
      [ "$max_only" -eq 1 ] || printf 'over target  %5d  %s (target %d)\n' "$lines" "$path" "$target"
    fi
  done < <(find "$@" -print0 2>/dev/null | xargs -0 -r wc -l | sort -rn)
}

check "$RS_TARGET" "$RS_MAX" crates \( -name target -o -name build \) -prune -o -name '*.rs' -type f
check "$KT_TARGET" "$KT_MAX" mobile/android/app/src \( -name build -o -name generated \) -prune -o -name '*.kt' -type f

echo "summary: $over_max over hard max, $over_target over target"
if [ "$over_max" -gt 0 ] && [ "$warn_only" -eq 0 ]; then
  exit 1
fi
exit 0
