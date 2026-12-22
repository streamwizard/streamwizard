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

area code "$ci|^(apps|packages)/|^(package\.json|bun\.lock|bunfig\.toml|turbo\.json|\.jscpd\.json|tsconfig[^/]*\.json)$|^\.github/workflows/pr-check\.yml$"
area packages "$ci|(^|/)package\.json$|^(bun\.lock|bunfig\.toml)$|^\.github/workflows/package-audit\.yml$"
area db "$ci|^supabase/|^\.github/scripts/check-migrations\.sh$|^\.github/workflows/db-check\.yml$"
area docs "$ci|^apps/docs/|^\.github/workflows/docs-check\.yml$"

# Files every Cargo build reads.
cargo='^(Cargo\.(toml|lock)|rust-toolchain\.toml)$'
area rust "$ci|$cargo|^crates/|^(rustfmt|deny)\.toml$|^\.config/nextest\.toml$|^scripts/dev/file-sizes\.sh$|^\.github/workflows/rust-check\.yml$"
area android "$ci|$cargo|^mobile/android/|^crates/(protocol|sender|phone-ffi)/|^scripts/android/build-native\.sh$|^\.github/workflows/android-check\.yml$"
area obs_container "$ci|^infra/obs-cloud-container/|^plugins/obs/SUPPORTED_OBS$|^\.github/workflows/obs-container-check\.yml$"
area obs_plugin "$ci|$cargo|^plugins/obs/|^crates/(protocol|feed-client|ffi|plugin-auth)/|^\.github/workflows/obs-plugin-check\.yml$"
