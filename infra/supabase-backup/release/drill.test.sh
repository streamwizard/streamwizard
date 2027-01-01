#!/usr/bin/env bash
# Walks docs/going-back.md on the local test database: back up, break it with a
# bad migration, put it back, and compare. db-check.yml runs it after the
# database tests and then runs those tests again on the result.
#
# Usage: drill.test.sh [database url]   (default: the local Supabase database)
# It only works on this machine: it deletes data.
set -euo pipefail

url="${1:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$url" in *@127.0.0.1:* | *@localhost:*) ;; *) echo "Only for a database on this machine." >&2 && exit 2 ;; esac

here="$(cd "$(dirname "$0")" && pwd)"
source "$here/lib.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
failures=0

# A stand-in for the bucket: a folder.
mkdir bin bucket
cat >bin/aws <<'AWS'
#!/usr/bin/env bash
case "$1 $2" in
  "s3 cp") mkdir -p "bucket/before-release" && cp "$6" "bucket/${7#s3://*/}" ;;
  "s3api head-object") while [ "$1" != --key ]; do shift; done; stat -c %s "bucket/$2" ;;
esac
AWS
chmod +x bin/aws
export PATH="$tmp/bin:$PATH" DATABASE_URL="$url" SUPABASE_DB_URL="$url" BACKUP_PASSPHRASE="a passphrase with spaces" SHA=abcdef1234567890
bucket=(BACKUP_S3_ENDPOINT=https://s3.invalid BACKUP_S3_BUCKET=b BACKUP_S3_ACCESS_KEY_ID=i BACKUP_S3_SECRET_ACCESS_KEY=s)

# shellcheck disable=SC2016 # expands in the container
sql() { in_tools "$tmp" 'psql "$DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1 -c "$1"' "$1"; }
# Every line of the schema, sorted: a restore writes grants in another order and
# drops brackets that mean nothing. The platform's own default rights and the
# comment on public are not in a backup.
# shellcheck disable=SC2016
schema() {
  in_tools "$tmp" 'pg_dump --schema-only "$DATABASE_URL" 2>/dev/null |
    grep -vE "^$|^--|^.(un)?restrict |FOR ROLE supabase_admin IN SCHEMA public|^COMMENT ON SCHEMA public" |
    tr -d "()" | sort'
}
jobs() { sql "SELECT jobname, schedule, command, active FROM cron.job ORDER BY 1"; }

check() { # <case> <command...>
  local name="$1"
  shift
  if "$@" >out 2>&1; then
    echo "ok   $name"
  else
    echo "FAIL $name"
    tail -30 out
    failures=$((failures + 1))
  fi
}
gives() { local got; got="$(sql "$1")" && echo "got: $got, wanted: $2" && [ "$got" = "$2" ]; }
refuses() { local text="$1"; shift; ! "$@" >refused 2>&1 && cat refused && grep -qF -- "$text" refused; }

# --- before the release: two accounts with data ---
stays=11111111-1111-4111-8111-111111111111 goes=22222222-2222-4222-8222-222222222222 comes=33333333-3333-4333-8333-333333333333
account() { # <id> <twitch id>
  sql "INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
    VALUES ('$1', 'drill-$2@example.com', '{\"provider\":\"twitch\"}', '{\"provider_id\":\"$2\",\"nickname\":\"drill_$2\"}')"
}
sql "DELETE FROM public.vods WHERE video_id IN ('drill-1', 'drill-2'); DELETE FROM auth.users WHERE id IN ('$stays', '$goes', '$comes')"
account "$stays" 9791000001
account "$goes" 9791000002
sql "INSERT INTO public.clip_folders (user_id, name, href) VALUES ('$stays', 'from before', 'a'), ('$goes', 'from before', 'b')"
# Videos hold on to their channel: the account can't go before they do.
sql "INSERT INTO public.vods (broadcaster_id, video_id) VALUES ('9791000001', 'drill-1'), ('9791000002', 'drill-2')"
schema >schema.before
jobs >jobs.before

check "no backup without its settings" refuses "These settings are missing: BACKUP_S3_ENDPOINT BACKUP_S3_BUCKET" "$here/backup.sh"
check "a backup before the migrations" env "${bucket[@]}" GITHUB_STEP_SUMMARY="$tmp/summary" "$here/backup.sh"
backup="$(echo bucket/before-release/streamwizard-*-abcdef12.dump.gpg)"
# shellcheck disable=SC2016
check "the backup is encrypted" refuses "not appear to be a valid archive" in_tools "$tmp" 'pg_restore --list "$1"' "$backup"
check "the summary names it" grep -qF "$(basename "$backup")" summary

# --- the bad release, and what people do after it ---
sql "SELECT public.delete_user_data_by_user_id('$goes');
  ALTER TABLE public.clip_folders DROP COLUMN name;
  DROP TABLE public.testimonials CASCADE;
  CREATE SCHEMA new_things; CREATE TABLE new_things.t (id int);
  DROP POLICY IF EXISTS \"Admins see who has a post open\" ON realtime.messages;
  SELECT cron.unschedule(jobid) FROM cron.job;
  SELECT cron.schedule('from-the-bad-release', '* * * * *', 'SELECT 1');
  INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('29990101000000', 'bad');
  DELETE FROM auth.users WHERE id = '$goes';" >/dev/null
account "$comes" 9791000003
schema >schema.bad

# --- the way back ---
check "a try changes nothing: it works" "$here/restore.sh" "$backup"
schema >schema.tried
check "a try changes nothing: same schema" diff schema.bad schema.tried
check "a wrong passphrase changes nothing" refuses "decryption failed" env BACKUP_PASSPHRASE=wrong "$here/restore.sh" "$backup" --apply
check "a wrong passphrase leaves no file" refuses "No such file" ls before-restore-*
check "the restore" "$here/restore.sh" "$backup" --apply
schema >schema.after
jobs >jobs.after
check "the schema is the one from before" diff schema.before schema.after
check "the cron jobs are the ones from before" diff jobs.before jobs.after
check "the migration history is the one from before" gives "SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '29990101000000'" 0
check "data from before is back" gives "SELECT name FROM public.clip_folders WHERE user_id = '$stays'" "from before"
check "an account deleted after the backup stays deleted" gives \
  "SELECT (SELECT count(*) FROM auth.users WHERE id = '$goes') + (SELECT count(*) FROM public.users WHERE id = '$goes')" 0
check "only the videos of that account are gone" gives "SELECT string_agg(broadcaster_id, ',') FROM public.vods WHERE broadcaster_id LIKE '979100000%'" 9791000001
check "an account made after the backup is gone" gives "SELECT count(*) FROM auth.users WHERE id = '$comes'" 0
check "the state from before the restore was kept" test -s "$(echo before-restore-*.dump.gpg)"

sql "SELECT public.delete_user_data_by_user_id('$stays'); DELETE FROM auth.users WHERE id = '$stays'" >/dev/null
if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
