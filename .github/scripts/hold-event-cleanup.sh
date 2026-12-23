#!/usr/bin/env bash
# Keeps the nightly clean-up of stream events off until a release has reached
# the migration that sets its period to 180 days. Runs right before the
# migrations are pushed to production.
#
# 20261216210100 schedules the job `purge-stream-events` with 90 days,
# 20261222152000 makes that 180, and 20261222181000 hands the work to another
# job and removes this one. All three are part of the same release. This makes
# the job first, switched off: scheduling a job that exists changes its time and
# its command, never its switch. So wherever the release stops, the job doesn't
# run, also when the machine that runs the release is gone by then. The last of
# the three removes it, so nothing has to be switched on again.
#
# Once production has 20261222152000 this changes nothing, and it can go.
#
# Env: SUPABASE_DB_URL
set -euo pipefail

# The migrations run as postgres, and a job name belongs to one role.
if ! out="$(psql "$SUPABASE_DB_URL" -X -q -At -v ON_ERROR_STOP=1 2>&1 <<'SQL'
SET ROLE postgres;
DO $$
DECLARE
  v_job bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261222152000') THEN
    RETURN;
  END IF;
  SELECT jobid INTO v_job FROM cron.job WHERE jobname = 'purge-stream-events' AND username = current_user;
  IF v_job IS NULL THEN
    v_job := cron.schedule('purge-stream-events', '33 4 * * *', 'SELECT 1');
  END IF;
  PERFORM cron.alter_job(v_job, active := false);
END;
$$;
SELECT CASE WHEN EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-stream-events' AND NOT active)
  THEN 'The clean-up of stream events is off until this release is complete.'
  ELSE 'The clean-up of stream events already keeps 180 days. Nothing to do.' END;
SQL
)"; then
  # The log is public, and a connection error names the server.
  grep -E '^(psql:[^ ]* )?ERROR:' <<<"$out" || true
  echo "::error::Couldn't switch off the clean-up of stream events, so no migration."
  exit 1
fi
echo "$out"
