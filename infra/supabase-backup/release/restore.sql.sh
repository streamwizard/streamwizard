#!/usr/bin/env bash
# Writes the SQL of a restore; restore.sh runs it in the tools image.
#
# Usage: restore.sql.sh <dump in custom format> <COMMIT|ROLLBACK>
set -euo pipefail
dump="$1" ending="$2"

# A line of the list is "id; oid oid TYPE schema name owner".
pg_restore --list "$dump" | grep '^[0-9]' >all.list
entry='^[0-9]+; [0-9]+ [0-9]+'

# Our schemas: public, and all that postgres owns apart from the platform's.
platform='extensions|net|cron|auth|storage|realtime|_realtime|vault|graphql|graphql_public|pgbouncer|pgsodium|supabase_functions'
schemas="public$(sed -nE "s/$entry SCHEMA - ([^ ]+) postgres\$/\1/p" all.list | grep -vxE "public|$platform" | sed 's/^/|/' | tr -d '\n')"

# Everything in them, plus what hangs on tables of the platform. Default rights
# of the platform's own role are not ours to set.
grep -E "$entry (SCHEMA - ($schemas) |(ACL|COMMENT) - SCHEMA ($schemas) |DEFAULT ACL - |([A-Z]+ )+($schemas) |TRIGGER auth |POLICY (realtime|storage) )" all.list \
  | grep -vE ' DEFAULT ACL .* supabase_admin$' >ours.list

# The data of one table, for a temporary copy of it.
copy_of() { # <schema> <table> <temporary table>
  pg_restore --data-only --schema="$1" --table="$2" --file=- "$dump" \
    | sed -n "/^COPY $1\\.$2 /,/^\\\\\\.\$/p" | sed "1s/^COPY $1\\.$2 /COPY pg_temp.$3 /"
}

# Roles that own a function need CREATE on its schema while it is made.
owners="$(sed -nE "s/$entry FUNCTION public .* ([^ ]+)\$/\1/p" ours.list | sort -u | grep -vx postgres || true)"
grant_create() { for owner in $owners; do echo "$1 CREATE ON SCHEMA public $2 $owner;"; done; }

cat <<SQL
BEGIN;
SET LOCAL statement_timeout = 0;
SET LOCAL lock_timeout = '60s';

CREATE TEMP TABLE backup_users (LIKE auth.users);
CREATE TEMP TABLE backup_jobs (LIKE cron.job);
$(copy_of auth users backup_users)
$(copy_of cron job backup_jobs)

DO \$\$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT nspname FROM pg_namespace
    WHERE nspname = 'public' OR (pg_get_userbyid(nspowner) = 'postgres' AND nspname !~ '^(pg_.*|$platform)\$')
  LOOP
    EXECUTE format('DROP SCHEMA %I CASCADE', r.nspname);
  END LOOP;
  FOR r IN SELECT * FROM pg_policies WHERE schemaname IN ('realtime', 'storage') LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END \$\$;
-- As Postgres makes it; the dump only holds what differs from that.
CREATE SCHEMA public;
ALTER SCHEMA public OWNER TO pg_database_owner;
GRANT USAGE ON SCHEMA public TO PUBLIC;
$(grant_create GRANT TO)
-- The dump leaves out the rights of a function that still has Postgres' own
-- defaults, so those have to apply here. Our stricter default comes back at the
-- end, from the dump.
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC;

-- Accounts deleted after the backup: their data in it needs an account to
-- belong to until they are deleted again below. No trigger of ours exists now.
CREATE TEMP TABLE deleted_since AS SELECT id FROM backup_users EXCEPT SELECT id FROM auth.users;
INSERT INTO auth.users (id) SELECT id FROM deleted_since;

SQL

# The \restrict lines only guard against a dump of a server you don't trust, and
# psql then refuses the statements that follow it here.
pg_restore --use-list=ours.list --file=- "$dump" | grep -vE '^\\(un)?restrict '

cat <<SQL

$(grant_create REVOKE FROM)
SET search_path = '';
-- The way the apps do it: some tables hold on to an account, and Discord data
-- has no link to it. A backup from before 20270204100200 has an older function,
-- which stops on uploaded files.
DO \$\$
BEGIN
  IF to_regproc('public.delete_user_data_by_user_id') IS NOT NULL THEN
    PERFORM public.delete_user_data_by_user_id(id) FROM pg_temp.deleted_since;
  ELSE
    DELETE FROM public.user_assets WHERE user_id IN (SELECT id FROM pg_temp.deleted_since);
    PERFORM public.delete_user_data(twitch_user_id) FROM public.integrations_twitch
      WHERE user_id IN (SELECT id FROM pg_temp.deleted_since);
  END IF;
END \$\$;
DELETE FROM auth.users WHERE id IN (SELECT id FROM pg_temp.deleted_since);
DELETE FROM auth.users WHERE id NOT IN (SELECT id FROM pg_temp.backup_users);

SELECT cron.unschedule(jobid) FROM cron.job;
SELECT cron.alter_job(cron.schedule(jobname, schedule, command), active => active) FROM pg_temp.backup_jobs ORDER BY jobid;

NOTIFY pgrst, 'reload schema';
SELECT 'accounts: ' || (SELECT count(*) FROM auth.users)
  || ', newest migration: ' || (SELECT max(version) FROM supabase_migrations.schema_migrations) \\g (tuples_only=on format=unaligned) /dev/stdout
$ending;
SQL
