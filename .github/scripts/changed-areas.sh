#!/usr/bin/env bash
# Prints which areas of the repo differ between two commits, one `area=true`
# or `area=false` per line, for ci.yml to decide which checks to run.
#
# Usage: changed-areas.sh <base> <head>
set -euo pipefail

files=$(git diff --name-only --no-renames "$1" "$2")

area() {
  local name=$1 pattern=$2
  if grep -qE "$pattern" <<<"$files"; then echo "$name=true"; else echo "$name=false"; fi
}

# A change to the CI setup itself runs everything.
ci='^\.github/workflows/ci\.yml$|^\.github/scripts/changed-areas\.sh$'

area code "$ci|^(apps|packages)/|^(package\.json|bun\.lock|turbo\.json|\.jscpd\.json|tsconfig[^/]*\.json)$|^\.github/workflows/pr-check\.yml$"
area db "$ci|^supabase/|^\.github/scripts/check-migrations\.sh$|^\.github/workflows/db-check\.yml$"
area docs "$ci|^apps/docs/|^\.github/workflows/docs-check\.yml$"
