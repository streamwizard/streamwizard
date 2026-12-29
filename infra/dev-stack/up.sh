#!/usr/bin/env bash
# Starts all of StreamWizard on this computer (docker-compose.yml here), from this
# checkout. README.md here says what runs where.
#
#   infra/dev-stack/up.sh --hot       run the apps from the source: a saved file shows right away
#   infra/dev-stack/up.sh             build the apps and run them like in production
#   infra/dev-stack/up.sh --no-build  start with the images as they are
#   infra/dev-stack/up.sh --obs       with Cloud OBS too (needs an NVIDIA GPU); goes with the others
#   infra/dev-stack/up.sh --reset-db  empty the local database first, after a backup; goes with the others
#   infra/dev-stack/up.sh rebuild <service>   build one service again and restart it
#   infra/dev-stack/up.sh down        stop and remove it (volumes stay)
#   infra/dev-stack/up.sh <args>      any other `docker compose` command, e.g.
#     up.sh logs -f rest-api
#     up.sh run --rm send-test-event --user <uuid> --broadcaster <twitch id>
#
# Needs Docker, the Supabase CLI, bun, jq and `doppler login`. It starts Supabase when
# that isn't up, and adds new migrations to the local database.
#
# Local Supabase on other ports: SUPABASE_PORT, SUPABASE_DB_PORT (default 54321/54322) and
# SUPABASE_DB_CONTAINER. Host ports default to the dev ports; override with WEB_PORT,
# OVERLAY_PORT, ADMIN_PORT, WS_PORT, REST_API_PORT, BOT_PORT, ENGINE_PORT, REDIS_PORT,
# INFLUX_PORT, OIM_PORT, INGEST_PHONE_PORT, INGEST_SRT_PORT, INGEST_SRT_INPUT_PORT,
# INGEST_SRTLA_PORT. The Next apps link to localhost:3000/3001 in the browser, so change
# those two only for checks.
#
# INGEST_HOST=<this computer's address on the network> lets a phone reach the ingest server.
# Without it only this computer does.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
env_file="$here/.env"
die() { echo "dev-stack: $*" >&2; exit 1; }
note() { echo "dev-stack: $*"; }

# The last start wrote down whether it was a hot one.
compose() {
  local files=(-f "$here/docker-compose.yml")
  if grep -qs '^STACK_HOT=1$' "$env_file"; then files+=(-f "$here/docker-compose.hot.yml"); fi
  docker compose "${files[@]}" "$@"
}

hot="" build=1 obs="" reset_db=""
while [ $# -gt 0 ]; do
  case "$1" in
    --hot) hot=1 ;;
    --no-build) build="" ;;
    --obs) obs=1 ;;
    --reset-db) reset_db=1 ;;
    down) compose --profile '*' "$@"; exit ;;
    rebuild)
      [ -n "${2:-}" ] || die "which service? up.sh rebuild <service>"
      compose --profile '*' build "$2" && compose --profile '*' up -d --no-deps "$2"
      exit ;;
    *) compose "$@"; exit ;;
  esac
  shift
done

supabase_port="${SUPABASE_PORT:-54321}"
db_port="${SUPABASE_DB_PORT:-54322}"
# The name in docker-compose.yml.
project="${COMPOSE_PROJECT_NAME:-sw-dev}"
db_container="${SUPABASE_DB_CONTAINER:-supabase_db_streamwizard}"
sql() { docker exec -i "$db_container" psql -U postgres -v ON_ERROR_STOP=1 -tAq "$@"; }

for tool in docker supabase doppler bun jq; do
  command -v "$tool" >/dev/null || die "$tool is not installed"
done
if [ -n "$obs" ] && ! command -v nvidia-smi >/dev/null; then die "--obs needs an NVIDIA GPU (no nvidia-smi here)"; fi

# The settings of this start, kept in .env, which every later `docker compose` here
# reads: an `up.sh run ...` without them would recreate `net` with the default ports and
# cut the apps off.
{
  echo "REPO_DIR=$repo"
  echo "HOST_UID=$(id -u)"
  echo "HOST_GID=$(id -g)"
  if [ -n "$hot" ]; then echo "STACK_HOT=1"; fi
  if [ -n "${INGEST_HOST:-}" ]; then echo "INGEST_PUBLISH_IP=0.0.0.0"; fi
  for v in COMPOSE_PROJECT_NAME SUPABASE_PORT SUPABASE_DB_PORT WEB_PORT OVERLAY_PORT ADMIN_PORT WS_PORT REST_API_PORT \
    BOT_PORT ENGINE_PORT REDIS_PORT INFLUX_PORT OIM_PORT INGEST_PHONE_PORT INGEST_SRT_PORT INGEST_SRT_INPUT_PORT \
    INGEST_SRTLA_PORT SWITCHER_DRY_RUN SWL_RECORD CARGO_BUILD_JOBS; do
    if [ -n "${!v:-}" ]; then echo "$v=${!v}"; fi
  done
} > "$env_file"

# A dev process or another stack on one of our host ports would shadow us.
running_net="$(compose ps -q --status running net)"
if [ -z "$running_net" ]; then
  busy=""
  published="$(docker ps --format '{{.Ports}}')"
  for p in "${WEB_PORT:-3000}" "${OVERLAY_PORT:-3001}" "${ADMIN_PORT:-3003}" "${WS_PORT:-8000}" "${REST_API_PORT:-8080}" \
    "${BOT_PORT:-8030}" "${ENGINE_PORT:-8040}" "${REDIS_PORT:-6381}" "${INFLUX_PORT:-8087}" "${INGEST_PHONE_PORT:-7000}" \
    "${INGEST_SRT_PORT:-9000}" "${INGEST_SRT_INPUT_PORT:-8888}" "${INGEST_SRTLA_PORT:-5000}" ${obs:+"${OIM_PORT:-3100}"}; do
    if [ -n "$(ss -lntuH "sport = :$p")" ] || grep -qE ":$p->" <<<"$published"; then busy+=" $p"; fi
  done
  [ -z "$busy" ] || die "host ports in use:$busy (stop that, or set the *_PORT vars)"
else
  from="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$running_net")"
  [ "$from" = "$here" ] || note "this takes the place of the stack that runs from $from"
fi

# --- Database ---

if ! curl -fs -o /dev/null --max-time 3 "http://127.0.0.1:$supabase_port/auth/v1/health"; then
  [ -z "${SUPABASE_PORT:-}" ] || die "local Supabase is not up on port $supabase_port"
  note "starting Supabase"
  (cd "$repo" && supabase start) || die "Supabase doesn't start"
fi

if [ -n "$reset_db" ]; then
  [ "$db_port" = 54322 ] || die "--reset-db only knows the Supabase of this repository, on port 54322"
  # Nothing may run on an empty database that was made for a full one: rest-api removes
  # files that have no row anymore. Queued workflow steps are about rows that go too.
  compose --profile '*' down --remove-orphans
  docker volume rm "${project}_redis" >/dev/null 2>&1 || true
  mkdir -p "$here/.secrets"
  chmod 700 "$here/.secrets"
  backup="$here/.secrets/database-$(date +%Y%m%d-%H%M%S).dump"
  (umask 077 && docker exec "$db_container" pg_dump -U postgres -Fc postgres > "$backup") || die "the backup failed, so nothing was emptied"
  note "backup of the old database: $backup"
  (cd "$repo" && supabase db reset --local) || die "supabase db reset failed"
fi

# Migrations the database has and this checkout doesn't mean it was made by another
# branch. Adding ours on top would fail halfway.
applied="$(sql -c 'select version from supabase_migrations.schema_migrations' | sort)" || die "can't read the database in $db_container"
wanted="$(find "$repo/supabase/migrations" -name '*.sql' -printf '%f\n' | cut -d_ -f1 | sort)"
unknown="$(comm -23 <(echo "$applied") <(echo "$wanted") | grep -c . || true)"
missing="$(comm -13 <(echo "$applied") <(echo "$wanted") | grep -c . || true)"
[ "$unknown" = 0 ] || die "the local database has $unknown migrations that this checkout doesn't have, so it comes from another branch.
  Start again with an empty one (this makes a backup, and you sign in again after it):
    $0${hot:+ --hot}${obs:+ --obs} --reset-db"
if [ "$missing" != 0 ]; then
  # `--local` is the Supabase of this repository, whatever SUPABASE_DB_PORT says.
  [ "$db_port" = 54322 ] || die "the database on port $db_port misses $missing migrations; add them there first"
  note "adding $missing new migrations to the local database"
  (cd "$repo" && supabase migration up --local --include-all) || die "a migration failed"
fi

# --- Settings ---

# Doppler dev configs, the same `bun run dev` uses. Git-ignored, owner-only.
# Written to a temp file first: a failed download never leaves an empty .env.
umask 077
mkdir -p "$here/.secrets"
chmod 700 "$here/.secrets"
for c in dev_rest_api dev_ws_server dev_streamwizard_bot dev_web_streamwizard dev_web_overlay dev_web_admin dev_discord_bot; do
  doppler secrets download --no-file --format docker --project streamwizard --config "$c" \
    > "$here/.secrets/$c.env.tmp" || die "doppler download of $c failed"
  mv "$here/.secrets/$c.env.tmp" "$here/.secrets/$c.env"
done
# Only the database for the alert worker, so it can't send anything.
grep -E '^(SUPABASE_URL|SUPABASE_SECRET_KEY)=' "$here/.secrets/dev_rest_api.env" > "$here/.secrets/alert_worker.env" \
  || die "no SUPABASE_URL and SUPABASE_SECRET_KEY in dev_rest_api"
# The token of the Discord bot, for the workflow steps in a streamer's Discord server.
grep -E '^DISCORD_BOT_TOKEN=' "$here/.secrets/dev_discord_bot.env" > "$here/.secrets/workflow_engine_discord.env" \
  || die "no DISCORD_BOT_TOKEN in dev_discord_bot"
# What the Discord bot needs to ask Twitch something for a chat command.
grep -E '^(TWITCH_CLIENT_ID|TWITCH_CLIENT_SECRET|TOKEN_ENCRYPTION_KEY)=' "$here/.secrets/dev_streamwizard_bot.env" > "$here/.secrets/discord_bot_twitch.env" \
  || die "no TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in dev_streamwizard_bot"

# The keys the services know each other by.
bun "$repo/packages/service-token/scripts/dev-stack-keys.ts" "$here/.secrets" || die "making the service keys failed"

# The ingest server signs in to rest-api with this key. Its row goes in again on every
# start, for a database that was emptied.
if [ ! -s "$here/.secrets/ingest.env" ]; then
  echo "SWL_NODE_API_KEY=$(openssl rand -hex 32)" > "$here/.secrets/ingest.env"
fi
key_hash="$(cut -d= -f2 "$here/.secrets/ingest.env" | tr -d '\n' | sha256sum | cut -d' ' -f1)"
sql -v hash="$key_hash" -v host="${INGEST_HOST:-127.0.0.1}" -v port="${INGEST_PHONE_PORT:-7000}" \
  -v plugin="$project-ingest-1" < "$here/ingest-node.sql" || die "registering the ingest server failed"

docker network inspect obs-net >/dev/null 2>&1 || docker network create obs-net >/dev/null

# --- Start ---

if [ -z "$hot" ]; then
  # What `next build` needs: the app's Dockerfile, a little changed, and its
  # settings in one file (both explained in next-dockerfile.sh).
  for app in web-streamwizard web-overlay web-admin; do
    "$here/next-dockerfile.sh" "$repo/apps/$app/Dockerfile" > "$here/.secrets/$app.Dockerfile"
    rm -f "$here/.secrets/$app.doppler"
    doppler secrets download "$here/.secrets/$app.doppler" --no-fallback --passphrase local \
      --project streamwizard --config "dev_${app//-/_}" > /dev/null || die "doppler download for $app failed"
  done
  images="rest-api ws-server streamwizard-bot discord-bot alert-worker workflow-engine ingest switcher web web-overlay web-admin"
else
  images="ingest switcher"
fi
if [ -n "$build" ]; then
  # One image at a time: parallel Next builds starve the local Supabase DB of
  # memory, and Bake builds every target of one `compose build` at once.
  for s in $images ${obs:+obs-instance-manager}; do
    note "building $s"
    compose --profile obs build "$s"
  done
fi
# What is still missing here is a --no-build without an image: say so, don't build it.
compose up -d --no-build --remove-orphans

if [ -n "$obs" ]; then
  oim="$repo/apps/obs-instance-manager"
  node_id="$(grep -s '^NODE_ID=' "$oim/.env.local" | cut -d= -f2 || true)"
  known=""
  if [[ "$node_id" =~ ^[0-9a-f-]{36}$ ]]; then known="$(sql -c "select 1 from obs_nodes where id = '$node_id'")"; fi
  if [ -z "$known" ]; then
    # The settings of a node that the database doesn't know: kept, but out of the way.
    if [ -f "$oim/.env.local" ]; then mv "$oim/.env.local" "$here/.secrets/obs-node-$(date +%Y%m%d-%H%M%S).env"; fi
    curl -fsS --retry 60 --retry-delay 2 --retry-all-errors -o /dev/null "http://127.0.0.1:${REST_API_PORT:-8080}/health" 2>/dev/null \
      || die "rest-api doesn't answer, so this computer can't be linked for Cloud OBS. up.sh logs rest-api"
    REST_API_URL_HOST="http://localhost:${REST_API_PORT:-8080}" SUPABASE_DB_CONTAINER="$db_container" API_HOST_PORT="${OIM_PORT:-3100}" \
      "$oim/scripts/local/register-node.sh" || die "linking this computer for Cloud OBS failed"
  fi
  compose --profile obs up -d --no-build
  image="$(grep '^OBS_INSTANCE_IMAGE=' "$oim/.env.local" | cut -d= -f2-)"
  docker image inspect "$image" >/dev/null 2>&1 \
    || note "Cloud OBS can't start an OBS yet: there is no image $image (apps/obs-instance-manager/README.md)"
fi

"$here/status.sh"
