#!/usr/bin/env bash
# Lists the migrations a release would apply (deploy-prod.yml), and fails on
# out-of-order or unknown versions before anything touches production.
#
# Env: SUPABASE_DB_URL, FLAGS (for `supabase db push`). Writes
# pending=true|false to $GITHUB_OUTPUT: with migrations waiting, the next step
# makes a backup.
set -euo pipefail

# The log is public, and an error message of the database client names both.
login="${SUPABASE_DB_URL#*://}"
host="${login##*@}"
echo "::add-mask::${host%%[:/?]*}"
echo "::add-mask::${login%%[:@]*}"

log="$(mktemp)"
# shellcheck disable=SC2086 # FLAGS holds several flags
supabase db push --db-url "$SUPABASE_DB_URL" --dry-run $FLAGS 2>&1 | tee "$log"

# Only this exact line means there is nothing to do.
if grep -qxF "Remote database is up to date." "$log"; then
  echo "pending=false" >>"$GITHUB_OUTPUT"
else
  echo "pending=true" >>"$GITHUB_OUTPUT"
fi
