#!/usr/bin/env bash
# Build and start the full StreamWizard Live stack (docker-compose.yml here).
#
#   infra/docker/full-stack/up.sh            fetch env, build, start
#   infra/docker/full-stack/up.sh --no-build start with the images as they are
#   infra/docker/full-stack/up.sh down       stop and remove it, tunnel and node B too (volumes stay)
#   infra/docker/full-stack/up.sh <args>     any other `docker compose` command
#
# Needs: `supabase start` in this repository, `doppler login`,
# separate obs-instance-manager and obs-cloud-container checkouts next to this
# repository (not apps/obs-instance-manager and infra/obs-cloud-container in it),
# ../obs-instance-manager/.env.local (its scripts/local/register-node.sh; add
# S3_ACCESS_KEY and S3_SECRET_KEY by hand if it has none),
# infra/docker/ingest/.env.local (SWL_NODE_API_KEY) and the MinIO client `mc`
# (installs the OBS plugin in the manager's S3 bucket, SWIRL-31). That bucket
# has to be on this computer: the installed plugin replaces the one in it.
#
# Services: net, rest-api, ws-server, streamwizard-bot, web, web-overlay, web-admin,
# alert-worker (the apps), switcher (the auto scene switcher, switches for
# real unless SWITCHER_DRY_RUN=1; profile switcher, on when its key was found),
# ingest (+ ingest-b, profile node-b),
# obs-instance-manager, cadvisor, influxdb, loki, alloy,
# cloudflared (profile tunnel). InfluxDB and the alert-worker (SWIRL-424): org
# streamwizard-dev, local dev token in docker-compose.yml; alerts land in
# the local Supabase's alert_events only (ALERT_ENV=dev). Loki and Alloy
# (SWIRL-498): the container logs of ingest, ingest-b, switcher,
# obs-instance-manager, rest-api and ws-server, label `service`, kept 30 days;
# query on 127.0.0.1:3102 (e.g. curl -G localhost:3102/loki/api/v1/query_range
# --data-urlencode 'query={service="ingest"} |= "<user uuid>"').
#
# Host ports default to the dev ports (3000 web, 3001 overlay, 3003 admin, 8000 ws,
# 8080 rest-api, 8030 bot, 7000/9000 UDP ingest, 8888 UDP SRT input, 5000 UDP
# SRTLA (the ingest's built-in receiver), 3100 manager, 127.0.0.1:8086 influxdb,
# 127.0.0.1:3102 loki).
# Override with WEB_PORT, OVERLAY_PORT, ADMIN_PORT, WS_PORT, REST_API_PORT, BOT_PORT,
# INGEST_PHONE_PORT, INGEST_SRT_PORT, INGEST_SRT_INPUT_PORT,
# INGEST_SRTLA_PUBLIC_PORT, OIM_PORT, INFLUX_PORT, LOKI_PORT. The Next apps link to
# localhost:3000/3001 in the browser, so change those two only for checks.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export FULL_STACK_DIR="$here"
worktree="$(git -C "$here" rev-parse --show-toplevel)"
repo="$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)"
export SW_ROOT="${SW_ROOT:-$(dirname "$(dirname "$repo")")}"
# Git-ignored, so it lives in the main checkout even when this runs in a worktree.
export SWL_INGEST_ENV_FILE="${SWL_INGEST_ENV_FILE:-$(dirname "$repo")/infra/docker/ingest/.env.local}"
# The second node (COMPOSE_PROFILES=node-b, SWIRL-418); node-b.sh writes it.
export SWL_INGEST_B_ENV_FILE="${SWL_INGEST_B_ENV_FILE:-$(dirname "$repo")/infra/docker/ingest/.env.local-b}"
# The checkout to build the five apps from: this one, unless an integration
# worktree with Live backend work that is not on staging yet exists next to it.
# TODO(SWIRL-490): drop that default once it is all on staging.
live_tree="$SW_ROOT/sw-full-stack-live"
[ -d "$live_tree" ] || live_tree="$worktree"
export SW_APP_DIR="${SW_APP_DIR:-$live_tree}"
# Same for the manager and the cloud OBS image: their SWL work merges locally
# into local/full-stack-live, checked out in the
# <repo>-full-live worktrees. Each falls back to the plain checkout.
full_live() { [ -d "$SW_ROOT/$1-full-live" ] && echo "$SW_ROOT/$1-full-live" || echo "$SW_ROOT/$1"; }
export SW_OIM_DIR="${SW_OIM_DIR:-$(full_live obs-instance-manager)}"
export SW_CLOUD_OBS_DIR="${SW_CLOUD_OBS_DIR:-$(full_live obs-cloud-container)}"
oim_env="$SW_ROOT/obs-instance-manager/.env.local"
compose() { docker compose -f "$here/docker-compose.yml" "$@"; }
die() { echo "full-stack: $*" >&2; exit 1; }
oim_var() { grep "^$1=" "$oim_env" | cut -d= -f2- | grep . || die "no $1= in $oim_env (its scripts/local/register-node.sh)"; }
LOCAL_DATA_DIR="$(oim_var LOCAL_DATA_DIR)"
export LOCAL_DATA_DIR

# A stack from before SWIRL-473 still runs BELABOX srtla_rec on UDP 5000,
# which the ingest now takes itself (and it would block `down`'s network).
rm_old_srtla() {
  docker ps -aq --filter label=com.docker.compose.project=swl-full \
    --filter label=com.docker.compose.service=srtla-receiver | xargs -r docker rm -f >/dev/null
}

case "${1:-}" in
  ""|--no-build) rm_old_srtla ;;
  # Every profile, or cloudflared (tunnel) and ingest-b (node-b) outlive the
  # stack and the tunnel serves the next one without tunnel.sh's checks (SWIRL-445).
  down)
    rm_old_srtla
    [ -z "$(docker ps -q --filter name='^ingest-b$')" ] \
      || echo "full-stack: node B goes down too; its row stays live: infra/docker/full-stack/node-b.sh park" >&2
    compose --profile '*' "$@"; exit ;;
  *) compose "$@"; exit ;;
esac

# Whether an http(s) address points at this computer.
is_this_computer() {
  local host="${1#*://}"
  host="${host%%/*}"
  case "$host" in
    localhost | localhost:* | "[::1]" | "[::1]":*) return 0 ;;
  esac
  host="${host%:*}"
  [[ "$host" =~ ^127(\.[0-9]{1,3}){3}$ ]] || grep -qxF -- "$host" < <(hostname -I | tr ' ' '\n' | grep .)
}

# install_obs_plugin below writes to the bucket and deletes what else is in the
# plugin's folder. Every cloud OBS that uses the bucket loads from there.
if [ "${1:-}" != "--no-build" ]; then
  endpoint="$(oim_var S3_ENDPOINT)"
  is_this_computer "$endpoint" || die "S3_ENDPOINT in $oim_env is $endpoint, not this computer. This script replaces the OBS plugin in that bucket, so it only starts with local storage: point S3_ENDPOINT, S3_BUCKET and the keys at a MinIO here."
fi

[ -f "$SWL_INGEST_ENV_FILE" ] || die "no $SWL_INGEST_ENV_FILE (SWL_NODE_API_KEY)"
curl -fs -o /dev/null --max-time 3 http://127.0.0.1:54321/auth/v1/health \
  || die "local Supabase is not up (cd $SW_ROOT/streamwizard && supabase start)"

# A dev process or another stack on one of our host ports would shadow us.
busy=""
used="$(docker ps --format '{{.Names}} {{.Ports}}' | grep -vE '^(net|rest-api|ws-server|streamwizard-bot|web|web-overlay|web-admin|ingest|switcher|obs-instance-manager|cadvisor|swl-influxdb|swl-loki|swl-alloy) ' || true)"
for p in "${WEB_PORT:-3000}" "${OVERLAY_PORT:-3001}" "${ADMIN_PORT:-3003}" "${WS_PORT:-8000}" "${REST_API_PORT:-8080}" \
         "${BOT_PORT:-8030}" "${OIM_PORT:-3100}" "${INGEST_PHONE_PORT:-7000}" "${INGEST_SRT_PORT:-9000}" \
         "${INGEST_SRT_INPUT_PORT:-8888}" "${INGEST_SRTLA_PUBLIC_PORT:-5000}" \
         "${INFLUX_PORT:-8086}" "${LOKI_PORT:-3102}"; do
  if ss -lntuH "sport = :$p" | grep -q . || grep -qE ":$p->" <<<"$used"; then busy+=" $p"; fi
done
# Our own running stack holds them too (a rebuild): then nothing to check.
[ -n "$(compose ps -q --status running net 2>/dev/null)" ] && busy=""
[ -z "$busy" ] || die "host ports in use:$busy (stop that, or set the *_PORT vars)"

# Doppler dev configs, the same `bun run dev` uses. Git-ignored, owner-only.
# Written to a temp file first: a failed download never leaves an empty .env.
umask 077
mkdir -p "$here/.secrets"
chmod 700 "$here/.secrets"
for c in dev_rest_api dev_ws_server dev_streamwizard_bot dev_web_streamwizard dev_web_overlay dev_web_admin; do
  doppler secrets download --no-file --format docker --project streamwizard --config "$c" \
    > "$here/.secrets/$c.env.tmp" || die "doppler download of $c failed"
  chmod 600 "$here/.secrets/$c.env.tmp"
  mv "$here/.secrets/$c.env.tmp" "$here/.secrets/$c.env"
done
# The alert-worker gets only the local Supabase from the rest-api config: no
# Doppler config of its own, so no Discord, Telegram or Healthchecks secret.
grep -E '^(SUPABASE_URL|SUPABASE_SECRET_KEY)=' "$here/.secrets/dev_rest_api.env" \
  > "$here/.secrets/alert_worker.env.tmp" || true
[ "$(wc -l < "$here/.secrets/alert_worker.env.tmp")" -eq 2 ] \
  || die "no SUPABASE_URL and SUPABASE_SECRET_KEY in dev_rest_api for the alert-worker"
mv "$here/.secrets/alert_worker.env.tmp" "$here/.secrets/alert_worker.env"
# The switcher gets only obs-auto-switcher's signing key (its service
# tokens for ws-server and rest-api): no Supabase, Twitch or node key.
# Never printed: grep writes the one line to the owner-only file. Without
# the config or the key the stack starts without the switcher (profile
# `switcher` stays off); other sessions use this script too.
rm -f "$here/.secrets/switcher.env"
if doppler secrets download --no-file --format docker --project streamwizard --config dev_obs_auto_switcher \
     > "$here/.secrets/obs_auto_switcher.env.tmp" 2>/dev/null \
   && grep -E '^WS_SERVICE_SIGNING_JWK=.' "$here/.secrets/obs_auto_switcher.env.tmp" \
     > "$here/.secrets/switcher.env.tmp"; then
  mv "$here/.secrets/switcher.env.tmp" "$here/.secrets/switcher.env"
  export COMPOSE_PROFILES="${COMPOSE_PROFILES:+$COMPOSE_PROFILES,}switcher"
else
  echo "full-stack: warning: no WS_SERVICE_SIGNING_JWK from Doppler dev_obs_auto_switcher; starting without the switcher" >&2
fi
rm -f "$here/.secrets/obs_auto_switcher.env.tmp" "$here/.secrets/switcher.env.tmp"

# The Next Dockerfiles as they are, except: the image's NODE_ENV=production
# wins over the dev config's NODE_ENV=development (which breaks `next build`),
# and the Doppler token comes in as a build secret, not a build arg (a new
# token per run would bust the build cache and stay in the image history).
# web-admin's RUN is `RUN if [ -n "$DOPPLER_TOKEN" ]; then doppler run --token ...`.
for app in web-streamwizard web-overlay web-admin; do
  sed -e 's/^RUN doppler run --token/RUN --mount=type=secret,id=doppler_token,env=DOPPLER_TOKEN doppler run --preserve-env="NODE_ENV" --token/' \
    -e 's/^RUN if \[ -n "\$DOPPLER_TOKEN" \]; then doppler run --token/RUN --mount=type=secret,id=doppler_token,env=DOPPLER_TOKEN if [ -n "$DOPPLER_TOKEN" ]; then doppler run --preserve-env="NODE_ENV" --token/' \
    "$SW_APP_DIR/apps/$app/Dockerfile" > "$here/.secrets/$app.Dockerfile"
  grep -q 'id=doppler_token' "$here/.secrets/$app.Dockerfile" || die "apps/$app/Dockerfile changed; fix the sed"
done

docker network inspect obs-net >/dev/null 2>&1 || docker network create obs-net >/dev/null

# The StreamWizard OBS plugin from this worktree (SWIRL-31). The manager
# mirrors the bucket's plugins/ into every cloud OBS instance it creates or
# starts, so uploading it there installs it. Also removes the old
# streamwizard-obs-stats plugin: it registers the same obs-websocket vendor.
install_obs_plugin() {
  local tgz stage ep key secret dst
  # Global, not local: the EXIT trap runs after the function has returned.
  out="$(mktemp -d)"
  trap 'rm -rf "$out"' EXIT
  # Builds inside the cloud image and fails when its OBS is not the supported
  # one (SWIRL-239). No ctest: this runs on every stack start.
  tgz="$(SWIRL_CTEST=none "$worktree/scripts/obs-plugin/build-artefact.sh" \
    --obs-image "$1" --out "$out")" || die "OBS plugin did not build"
  tar -xzf "$tgz" -C "$out"
  # OBS's per-user plugin layout: <name>/bin/64bit/<name>.so and <name>/data/.
  stage="$out/streamwizard-live"
  ep="$(oim_var S3_ENDPOINT)"
  key="$(oim_var S3_ACCESS_KEY)"
  secret="$(oim_var S3_SECRET_KEY)"
  dst="swlobs/$(oim_var S3_BUCKET)/plugins"
  # mc takes the credentials from this variable, so they stay out of argv.
  export MC_HOST_swlobs="${ep%%://*}://$key:$secret@${ep#*://}"
  mc mirror --overwrite --remove --quiet "$stage" "$dst/streamwizard-live" >/dev/null \
    || die "OBS plugin upload to $dst failed"
  if mc ls "$dst/streamwizard-obs-stats/" 2>/dev/null | grep -q .; then
    mc rm --recursive --force "$dst/streamwizard-obs-stats/" >/dev/null \
      || die "could not remove the old streamwizard-obs-stats plugin from $dst"
  fi
  unset MC_HOST_swlobs
  echo "OBS plugin $(basename "$tgz" .tar.gz) installed to $dst"
}

if [ "${1:-}" = "--no-build" ]; then
  compose up -d --no-build
else
  # `next build` reads its env through Doppler: a read-only service token
  # that expires after an hour, passed as a build secret.
  token() {
    doppler configs tokens create --project streamwizard --config "$1" \
      --max-age 1h --plain "swl-full-stack-$(date +%s)"
  }
  WEB_DOPPLER_TOKEN="$(token dev_web_streamwizard)"
  OVERLAY_DOPPLER_TOKEN="$(token dev_web_overlay)"
  ADMIN_DOPPLER_TOKEN="$(token dev_web_admin)"
  export WEB_DOPPLER_TOKEN OVERLAY_DOPPLER_TOKEN ADMIN_DOPPLER_TOKEN
  img="$(oim_var OBS_INSTANCE_IMAGE)"
  # Always (cached): a changed local/entrypoint.sh must reach new instances.
  compose --profile build build cloud-obs-image \
    || die "cloud OBS image $img did not build; the manager cannot start OBS instances"
  install_obs_plugin "$img"
  # One image at a time: parallel Next builds starved the local Supabase DB of
  # memory, and Bake builds every target of one `compose build` at once.
  apps="rest-api ws-server streamwizard-bot web web-overlay web-admin alert-worker ingest obs-instance-manager"
  [ -f "$here/.secrets/switcher.env" ] && apps="$apps switcher"
  for s in $apps; do
    compose build "$s"
  done
  compose up -d
fi
compose ps --format 'table {{.Service}}\t{{.Status}}'
echo "web http://localhost:${WEB_PORT:-3000}  overlay http://localhost:${OVERLAY_PORT:-3001}  admin http://localhost:${ADMIN_PORT:-3003}  manager http://localhost:${OIM_PORT:-3100}/health"
