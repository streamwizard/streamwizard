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
area db "$ci|^supabase/|^infra/supabase-backup/release/|^packages/supabase/src/types/supabase\.ts$|^\.github/scripts/(check-migrations(\.test)?|hold-event-cleanup(\.db-test)?)\.sh$|^\.github/workflows/db-check\.yml$"
area docs "$ci|^apps/docs/|^\.github/workflows/docs-check\.yml$"

# What the browser tests of the CMS go through: the editor, what it stores, the
# pages it publishes and the scheduler. The rest is left to the nightly run.
cms="$ci|^\.github/workflows/cms-e2e\.yml$|^packages/(cms|supabase/src/(next|queries/cms))/|^supabase/(config\.toml$|migrations/.*cms)"
cms+="|^apps/web-admin/(e2e/|src/(proxy\.ts$|hooks/use-|app/auth/|(actions|lib)/auth/|lib/actions/|(.*/)?(cms|content)(/|\.ts$)))"
cms+="|^apps/web-streamwizard/src/(.*/)?(cms|blog|guides|minecraft-challenges|revalidate|\(public\)/preview)/"
cms+="|^apps/rest-api/src/(jobs|modules)/cms"
area cms "$cms"

# Files every Cargo build reads.
cargo='^(Cargo\.(toml|lock)|rust-toolchain\.toml)$'
area rust "$ci|$cargo|^crates/|^(rustfmt|deny)\.toml$|^\.config/nextest\.toml$|^scripts/dev/file-sizes\.sh$|^\.github/workflows/rust-check\.yml$"
area android "$ci|$cargo|^mobile/android/|^crates/(protocol|sender|phone-ffi)/|^scripts/android/build-native\.sh$|^\.github/workflows/android-check\.yml$"
area obs_container "$ci|^infra/obs-cloud-container/|^apps/obs-instance-manager/scripts/instance-firewall|^plugins/obs/SUPPORTED_OBS$|^\.github/workflows/obs-container-check\.yml$"
area obs_plugin "$ci|$cargo|^plugins/obs/|^crates/(protocol|feed-client|ffi|plugin-auth)/|^\.github/workflows/obs-plugin-check\.yml$"
area backup "$ci|^infra/supabase-backup/|^\.github/workflows/backup-check\.yml$"
area app_images "$ci|^infra/docker/(service|web)\.Dockerfile$|^scripts/docker/|^\.dockerignore$|^infra/dev-stack/doppler-stand-in\.ts$|^\.github/workflows/app-images-check\.yml$"
area scripts "$ci|^\.github/(scripts|workflows)/|^infra/(supabase-backup|docker/full-stack|dev-stack)/.*\.sh$|^infra/docker/full-stack/docker-compose\.yml$|^infra/telegraf/host/apps\.|^infra/loki/|^infra/docker/full-stack/logs/config\.alloy$|^apps/web-admin/src/lib/live-diagnostics/log-format\.ts$|^scripts/influx-setup\.sh$|^scripts/docker/|^\.dockerignore$|^apps/[^/]+/Dockerfile$|^infra/docker/(service|web)\.Dockerfile$|(^|/)package\.json$|^crates/[^/]+/Cargo\.toml$|^infra/dokploy/"
