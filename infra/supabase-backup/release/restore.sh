#!/usr/bin/env bash
# Puts a database back to a backup that backup.sh made, in place. Read
# docs/going-back.md first: everything saved after the backup is lost.
#
#   restore.sh <file.dump.gpg>            tries it and takes it back again
#   restore.sh <file.dump.gpg> --apply    does it
#
# Env: DATABASE_URL (the database to change), BACKUP_PASSPHRASE.
#
# It brings back our own schemas (public, analytics, the migration history and
# any other), our triggers on auth, our policies on realtime and storage, what
# Realtime publishes, and the cron jobs. Sign-in data stays as it is now, apart
# from two groups: an account made after the backup goes, because its data is
# gone, and an account deleted after the backup is deleted again.
#
# Everything is one transaction: it happens completely, or nothing changed.
set -euo pipefail

source "$(dirname "$0")/lib.sh"

file="${1:-}" mode="${2:-}"
if [ ! -f "$file" ] || { [ -n "$mode" ] && [ "$mode" != --apply ]; }; then
  sed -n '2,8p' "$0" | cut -c3- >&2
  exit 2
fi
: "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE:?}"
export DATABASE_URL BACKUP_PASSPHRASE

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp "$file" "$work/backup.gpg"
cp "$(dirname "$0")/restore.sql.sh" "$work/"

# shellcheck disable=SC2016 # expands in the container
in_tools "$work" '
  gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt backup.gpg 3<<<"$BACKUP_PASSPHRASE" >backup.dump'

if [ "$mode" = --apply ]; then
  before="before-restore-$(date -u +%Y-%m-%d_%H-%M).dump.gpg"
  echo "Keeping the database as it is now in $before"
  dump_encrypted "$work" "$before"
  mv "$work/$before" .
fi

# shellcheck disable=SC2016
in_tools "$work" '
  bash restore.sql.sh backup.dump "$1" >restore.sql
  PGOPTIONS="--client-min-messages=warning" psql "$DATABASE_URL" -X -q -o /dev/null -v ON_ERROR_STOP=1 -f restore.sql' \
  "$([ "$mode" = --apply ] && echo COMMIT || echo ROLLBACK)"

if [ "$mode" = --apply ]; then
  echo "Done: the database is back at the backup."
else
  echo "It works. Nothing changed: run it again with --apply to do it."
fi
