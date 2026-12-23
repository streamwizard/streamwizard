#!/usr/bin/env bash
# Build and start the local StreamWizard stack (docker-compose.yml here) from
# this checkout: web app, overlays, rest-api, ws-server, bot, workflow engine,
# Redis and InfluxDB. Supabase stays the local `supabase start` stack.
#
#   infra/dev-stack/up.sh             fetch env, build, start
#   infra/dev-stack/up.sh --no-build  start with the images as they are
#   infra/dev-stack/up.sh down        stop and remove it (volumes stay)
#   infra/dev-stack/up.sh <args>      any other `docker compose` command, e.g.
#     up.sh run --rm send-test-event --user <uuid> --broadcaster <twitch id>
#     up.sh logs -f workflow-engine
#
# Event flow: Twitch -> bot -> workflow-redis -> engine; the engine reaches
# ws-server (overlays, Try it progress, the control feed) with its own local
# service key, made once in .secrets/.
#
# Needs: `supabase start` (with the migrations of this branch applied),
# `doppler login` and bun on the host. Local Supabase on other ports: SUPABASE_PORT and
# SUPABASE_DB_PORT (default 54321/54322). Host ports default to the dev ports
# (3000 web, 3001 overlay, 8000 ws, 8080 rest-api, 8030 bot, 8040 engine,
# 6381 Redis, 8087 InfluxDB); override with WEB_PORT, OVERLAY_PORT, WS_PORT,
# REST_API_PORT, BOT_PORT, ENGINE_PORT, REDIS_PORT, INFLUX_PORT. The Next apps
# link to localhost:3000/3001 in the browser, so change those two only for checks.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
compose() { docker compose -f "$here/docker-compose.yml" "$@"; }
die() { echo "dev-stack: $*" >&2; exit 1; }

case "${1:-}" in
  ""|--no-build) ;;
  down) compose --profile '*' "$@"; exit ;;
  *) compose "$@"; exit ;;
esac

# The port overrides of this start, kept in .env, which every later `docker
# compose` here reads: an `up.sh run ...` without them would recreate `net`
# with the default ports and cut the apps off.
env_file="$here/.env"
: > "$env_file"
for v in SUPABASE_PORT SUPABASE_DB_PORT WEB_PORT OVERLAY_PORT WS_PORT REST_API_PORT BOT_PORT ENGINE_PORT REDIS_PORT INFLUX_PORT; do
  if [ -n "${!v:-}" ]; then echo "$v=${!v}" >> "$env_file"; fi
done

supabase_port="${SUPABASE_PORT:-54321}"
curl -fs -o /dev/null --max-time 3 "http://127.0.0.1:$supabase_port/auth/v1/health" \
  || die "local Supabase is not up on port $supabase_port (supabase start, or set SUPABASE_PORT)"

# A dev process or another stack on one of our host ports would shadow us.
if [ -z "$(compose ps -q --status running net 2>/dev/null)" ]; then
  busy=""
  for p in "${WEB_PORT:-3000}" "${OVERLAY_PORT:-3001}" "${WS_PORT:-8000}" "${REST_API_PORT:-8080}" \
           "${BOT_PORT:-8030}" "${ENGINE_PORT:-8040}" "${REDIS_PORT:-6381}" "${INFLUX_PORT:-8087}"; do
    if ss -lntH "sport = :$p" | grep -q . || docker ps --format '{{.Ports}}' | grep -qE ":$p->"; then busy+=" $p"; fi
  done
  [ -z "$busy" ] || die "host ports in use:$busy (stop that, or set the *_PORT vars)"
fi

# Doppler dev configs, the same `bun run dev` uses. Git-ignored, owner-only.
# Written to a temp file first: a failed download never leaves an empty .env.
umask 077
mkdir -p "$here/.secrets"
chmod 700 "$here/.secrets"
for c in dev_rest_api dev_ws_server dev_streamwizard_bot dev_web_streamwizard dev_web_overlay; do
  doppler secrets download --no-file --format docker --project streamwizard --config "$c" \
    > "$here/.secrets/$c.env.tmp" || die "doppler download of $c failed"
  mv "$here/.secrets/$c.env.tmp" "$here/.secrets/$c.env"
done

# The engine runs on the bot's config, whose ws-server key may not broadcast:
# give it a local key of its own, and ws-server the matching public key on top
# of its Doppler list (workflow_engine.env, ws_server_keys.env).
repo="$(cd "$here/../.." && pwd)"
(cd "$repo/packages/service-token" && bun scripts/dev-stack-engine-key.ts "$here/.secrets") \
  || die "workflow engine key failed"

# The Next Dockerfiles as they are, except: the image's NODE_ENV=production
# wins over the dev config's NODE_ENV=development (which breaks `next build`),
# and the Doppler token comes in as a build secret, not a build arg (a new
# token per run would bust the build cache and stay in the image history).
for app in web-streamwizard web-overlay; do
  sed 's/^RUN doppler run --token/RUN --mount=type=secret,id=doppler_token,env=DOPPLER_TOKEN doppler run --preserve-env="NODE_ENV" --token/' \
    "$repo/apps/$app/Dockerfile" > "$here/.secrets/$app.Dockerfile"
  grep -q 'id=doppler_token' "$here/.secrets/$app.Dockerfile" || die "apps/$app/Dockerfile changed; fix the sed"
done

if [ "${1:-}" = "--no-build" ]; then
  compose up -d --no-build
else
  # `next build` reads its env through Doppler: a read-only service token
  # that expires after an hour, passed as a build secret.
  token() {
    doppler configs tokens create --project streamwizard --config "$1" \
      --max-age 1h --plain "sw-dev-stack-$(date +%s)"
  }
  WEB_DOPPLER_TOKEN="$(token dev_web_streamwizard)"
  OVERLAY_DOPPLER_TOKEN="$(token dev_web_overlay)"
  export WEB_DOPPLER_TOKEN OVERLAY_DOPPLER_TOKEN
  # One image at a time: parallel Next builds starve the local Supabase DB of
  # memory, and Bake builds every target of one `compose build` at once.
  for s in rest-api ws-server streamwizard-bot workflow-engine web web-overlay; do
    compose build "$s"
  done
  compose up -d
fi
compose ps --format 'table {{.Service}}\t{{.Status}}'
echo "web http://localhost:${WEB_PORT:-3000}  overlay http://localhost:${OVERLAY_PORT:-3001}  engine http://localhost:${ENGINE_PORT:-8040}/health"
