#!/usr/bin/env bash
# Backs up the database right before a release changes it. deploy-prod.yml runs
# this between the dry run and the migrations, and stops when it fails.
#
# The file is a pg_dump in custom format, encrypted with AES-256, in a private
# S3-compatible bucket under before-release/. release/restore.sh puts it back;
# docs/going-back.md says when and how.
#
# Env:
#   SUPABASE_DB_URL               the database
#   BACKUP_PASSPHRASE             encrypts the file; without it the file is lost
#   BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID,
#   BACKUP_S3_SECRET_ACCESS_KEY   where the file goes
#   BACKUP_S3_REGION              optional, default "auto"
#   SHA                           optional, the commit that is released
set -euo pipefail

source "$(dirname "$0")/lib.sh"

missing=()
for name in SUPABASE_DB_URL BACKUP_PASSPHRASE BACKUP_S3_ENDPOINT BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY; do
  if [ -z "${!name:-}" ]; then missing+=("$name"); fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "::error::No backup, so no migration. These settings are missing: ${missing[*]}. docs/going-back.md says what they are, and how to release with a backup you made yourself."
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
name="streamwizard-$(date -u +%Y-%m-%d_%H-%M)${SHA:+-${SHA:0:8}}.dump.gpg"

echo "Making the backup..."
DATABASE_URL="$SUPABASE_DB_URL" dump_encrypted "$work" "$name"
size="$(stat -c %s "$work/$name")"

echo "Storing it..."
export AWS_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-auto}"
# Not every S3-compatible store knows the checksums newer clients add.
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
key="before-release/$name"
aws s3 cp --only-show-errors --endpoint-url "$BACKUP_S3_ENDPOINT" "$work/$name" "s3://$BACKUP_S3_BUCKET/$key"
stored="$(aws s3api head-object --endpoint-url "$BACKUP_S3_ENDPOINT" --bucket "$BACKUP_S3_BUCKET" --key "$key" --query ContentLength --output text)"
if [ "$stored" != "$size" ]; then
  echo "::error::The stored backup has $stored bytes instead of $size, so no migration."
  exit 1
fi

line="Backup finished before the migrations: \`$key\`, $((size / 1024)) KB, $(date -u '+%Y-%m-%d %H:%M') UTC."
echo "$line"
echo "$line" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
