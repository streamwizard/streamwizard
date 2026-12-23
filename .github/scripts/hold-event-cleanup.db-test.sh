#!/usr/bin/env bash
# Tests hold-event-cleanup.sh on the local test database: a release that stops
# after the migration that schedules the clean-up, and one that completes.
# db-check.yml runs it after the database tests, which cover the 180 days.
#
# Usage: hold-event-cleanup.db-test.sh [database url]   (default: the local Supabase database)
# It only works on this machine: it changes the migration history and puts it back.
set -euo pipefail

url="${1:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
case "$url" in *@127.0.0.1:* | *@localhost:*) ;; *) echo "Only for a database on this machine." >&2 && exit 2 ;; esac

here="$(cd "$(dirname "$0")" && pwd)"
migrations="$here/../../supabase/migrations"
scheduled="$migrations/20261216210100_stream_events_retention.sql"
tmp="$(mktemp -d)"
failures=0
user=81600000-0000-4000-8000-0000000000a1

db() { PGOPTIONS='-c client_min_messages=warning' psql "$url" -X -q -At -v ON_ERROR_STOP=1 "$@"; }
hold() { SUPABASE_DB_URL="$url" bash "$here/hold-event-cleanup.sh"; }

put_back() {
  db -c "SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'purge-stream-events'" \
    -c "DROP FUNCTION IF EXISTS public.purge_old_stream_events()" \
    -c "DELETE FROM public.vods WHERE stream_id = 'hold-stream'" \
    -c "DELETE FROM auth.users WHERE id = '$user'" >/dev/null 2>&1 || true
  if [ -s "$tmp/history" ]; then
    db -c "TRUNCATE supabase_migrations.schema_migrations" -c "\\copy supabase_migrations.schema_migrations FROM '$tmp/history'"
  fi
  rm -rf "$tmp"
}
trap put_back EXIT

gives() { # <case> <sql> <wanted>
  local got
  got="$(db -c "$2" 2>&1)" || true
  if [ "$got" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: wanted '$3', got '$got'"
    failures=$((failures + 1))
  fi
}
job="SELECT active, command LIKE '%purge_old_stream_events%' FROM cron.job WHERE jobname = 'purge-stream-events'"
event="SELECT count(*) FROM public.stream_events WHERE event_type = 'hold.test'"

# Lets the scheduler itself have a go: the job is due every second for a while.
let_it_run() {
  db -c "SELECT cron.alter_job(jobid, schedule := '1 seconds') FROM cron.job WHERE jobname = 'purge-stream-events'" >/dev/null
  sleep 4
  db -c "SELECT cron.alter_job(jobid, schedule := '33 4 * * *') FROM cron.job WHERE jobname = 'purge-stream-events'" >/dev/null
}
event_of_120_days() {
  db -c "INSERT INTO public.stream_events (broadcaster_id, stream_id, provider, event_type, created_at)
    VALUES ('9816000001', 'hold-stream', 'twitch', 'hold.test', now() - interval '120 days')"
}

# --- production has everything ---
hold >"$tmp/out"
gives "a database that has the 180 days gets no job" "SELECT count(*) FROM cron.job WHERE jobname = 'purge-stream-events'" 0

# --- before the release ---
db -c "\\copy supabase_migrations.schema_migrations TO '$tmp/history'"
db -c "DELETE FROM supabase_migrations.schema_migrations WHERE version >= '20261216210100'"
db -c "INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  VALUES ('$user', 'hold@example.com', '{\"provider\":\"twitch\"}', '{\"provider_id\":\"9816000001\",\"nickname\":\"hold\"}');
  INSERT INTO public.vods (broadcaster_id, stream_id) VALUES ('9816000001', 'hold-stream')"

# What the job does when nothing holds it, so the cases below prove something.
db -f "$scheduled" >/dev/null
event_of_120_days
let_it_run
gives "without the hold, the job runs in between" "$event" 0
db -c "SELECT cron.unschedule('purge-stream-events')" -c "DROP FUNCTION public.purge_old_stream_events()" >/dev/null

# --- the release stops halfway ---
hold >"$tmp/out"
hold >"$tmp/out" # a second try of the same release
db -f "$scheduled" >/dev/null
gives "the migration sets the command, the job stays off" "$job" "f|t"
event_of_120_days
let_it_run
gives "an event of 120 days stays" "$event" 1

# A release that stopped here before the hold existed.
db -c "SELECT cron.alter_job(jobid, active := true) FROM cron.job WHERE jobname = 'purge-stream-events'" >/dev/null
hold >"$tmp/out"
gives "a job that is on already is switched off" "$job" "f|t"

# --- the release completes (later migrations changed these functions, so this is taken back) ---
gives "the full release removes the job" "BEGIN;
  $(cat "$migrations/20261222152000_stream_events_180_days.sql" "$migrations/20261222181000_data_retention_more_tables.sql")
  SELECT count(*) FROM cron.job WHERE jobname = 'purge-stream-events';
  ROLLBACK;" 0

# --- no connection ---
if out="$(SUPABASE_DB_URL="postgresql://nobody:secret@127.0.0.1:1/none" bash "$here/hold-event-cleanup.sh" 2>&1)"; then
  echo "FAIL without a connection the release stops"
  failures=$((failures + 1))
elif grep -qE '127\.0\.0\.1|nobody|secret' <<<"$out"; then
  echo "FAIL the error names no server: $out"
  failures=$((failures + 1))
else
  echo "ok   without a connection the release stops, and the log names no server"
fi

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
