#!/usr/bin/env bash
# SWIRL-214: a test rig per session. One Docker Compose project per rig,
# swl-rig-<id> (infra/docker/rig/docker-compose.yml, image swl-rig:<id> built from
# this worktree's code), with its own ingest, fake phone and local test
# user. No fixed host port: inside the rig network the ingest keeps the
# plugin test stack's ports (UDP 7100 phone, 9100 SRT output, 7001 plugin),
# on the host each is an ephemeral port on 127.0.0.1. So several rigs run
# side by side and need none of the `stack`, `user-a` or `user-b` locks.
# The regular stacks (swl-ingest-local, swl-plugin-test) are never touched.
#
# Usage: scripts/dev/rig.sh [--id <id>] <command> [args]
#   up [--no-build]   build swl-rig:<id> from this worktree and start the
#                     ingest (--no-build: use the image as it is)
#   down [--purge]    stop and remove this rig's containers (the OBS too) and
#                     network; --purge also removes its secrets dir (with the
#                     OBS recordings) and its images (swl-rig:<id>,
#                     swl-obs-rig:<id>)
#   status            this rig's containers, host ports and OBS CPU block
#   logs [args]       the ingest log (docker compose logs args, e.g. -f)
#   id                the ingest container's id (for
#                     scripts/av-sync/link-shape.sh --container)
#   name              the rig id itself (from --id, SWL_RIG_ID or the branch)
#   ports             the ephemeral host ports (127.0.0.1) of 7100, 9100, 7001
#   user              make sure the rig's test user exists in the LOCAL
#                     Supabase (rig-<id>@local.test, with a cloud_obs plan, an
#                     active stream key and output key); prints its name only
#   phone [args...]   run the fake phone once in the rig network
#                     (fake-phone args; default --to ingest:7100 and the sync
#                     fixture, mounted at /fixture). Credentials: the caller's
#                     SWL_ACCESS_TOKEN and SWL_STREAM_KEY when both are set,
#                     else fresh ones of the rig user
#   smoke [--down]    up (when not up), user, the fake phone streams a 24 s
#                     clip, then a 10 s SRT pull with the rig user's output
#                     key, both inside the rig network. PASS when: the ingest
#                     logged `session started` and `SRT output: caller
#                     connected` for the phone's session, the fake phone
#                     exited 0 with its `done:` line, and the pull got
#                     >= 100000 bytes of clean MPEG-TS (every 188-byte packet
#                     starts with 0x47) with a PAT and >= 150 video and
#                     >= 150 audio PES starts. Exit 0 on PASS, 1 on FAIL.
#                     Leaves the rig up unless --down
#   list              every running rig on this machine (all worktrees), with
#                     the CPU block of each rig OBS
#
# The rig emulator (SWIRL-299, scripts/dev/rig-emu.sh, its header has the
# details): an own Android emulator per rig, at most 1 at once
# (SWL_RIG_EMU_MAX), -read-only instances of the rig AVD irl_pixel_36_rig;
# never emulator-5554 (AVD irl_pixel_36, for manual use) or the S24:
#   emu up | install | login | serial | down   boot it (window on Windows,
#                     port 5556..5584), install the debug app with the
#                     ingest override 10.0.2.2:<rig's 7100 host port>, sign
#                     the rig user in (debug login token field, a fresh
#                     magic-link token hash), print its serial,
#                     kill it (`down` kills it too)
#   emu smoke [--down]  all of that, then a stream from the app (Stream
#                     test, software encoder) and a 10 s SRT pull: PASS with
#                     >= 150 video PES
#
# The rig OBS (SWIRL-215; service `obs`, profile `obs`: `up` does not start
# it; research note rig-obs):
#   obs build         build swl-obs-rig:<id> from this worktree
#                     (plugins/obs/docker/Dockerfile --target rig, build
#                     args SWIRL_CTEST=no-realtime: no real-time decode
#                     ctest, and SWIRL_TARGET_CACHE=swl-obs-rig-target-<id>:
#                     a cargo cache of this rig's own)
#   obs up [--no-build]  needs the rig up. Build (unless --no-build), then a
#                     fresh one-shot dev plugin session for the rig user's
#                     output key (scripts/obs-plugin/dev-plugin-session.py:
#                     the ingest's plugin-sessions.json, the plugin's
#                     dev-connection.json -> ingest:7001), a new random
#                     websocket password and the SRT URL in obs/obs.env, a
#                     free block of 6 CPUs (below), then a new OBS container
#                     (a fresh OBS config every time), wait until
#                     obs-websocket answers, and give the OBS real-time
#                     scheduling on its CPUs (SWL_RIG_OBS_RT=0: not)
#   obs up --exchange  (SWIRL-223) the same OBS, but the plugin gets its
#                     session from the local rest-api's exchange instead of
#                     a dev session: needs the local rest-api up. Makes sure
#                     the rig user exists, revokes this rig's previous plugin
#                     token (if any), makes a new one with the local token
#                     script (`obs token create`), writes NO dev session (the
#                     ingest's plugin-sessions.json is `[]`, there is no
#                     dev-connection.json) and starts the OBS with
#                     SWL_API_URL (SWL_RIG_REST_API_URL, as the container
#                     sees it), SWL_PLUGIN_ALLOW_HTTP=1,
#                     SWL_PLUGIN_TOKEN_FILE=/run/swirl-auth/plugin-token
#                     (the token file mounted read-only) and a UDP relay in
#                     the container, 127.0.0.1:7001 -> ingest:7001: the
#                     local rest-api answers the fixed ingest endpoint
#                     127.0.0.1:7001 (LIVE_PLUGIN_INGEST_ENDPOINTS), the OBS
#                     reaches its ingest as ingest:7001. The ingest looks the
#                     session up at the rest-api (SWIRL-222)
#   obs up --relay    the default dev session, but its dev-connection.json
#                     points at 127.0.0.1:7001 through the same relay (a
#                     check of the relay with the plugin as it is)
#   obs token create | revoke | list   (SWIRL-223) the rig's plugin token,
#                     with the local token script: create = a new instance
#                     for the rig user, the token into auth/plugin-token
#                     (0600; the previous instance is revoked first); revoke
#                     = revoke that instance (its token gets 401, its
#                     sessions end) and delete the file; list = the rig
#                     user's instances. `obs down` and `down` revoke too, so
#                     no test instance stays behind. revoke --keep-file: the
#                     dead token stays in the file (for a 401 test)
#   obs dev-session   a new one-shot dev plugin session for the running OBS
#                     (default or --relay mode; both files, and the plugin's
#                     copy in the OBS config): what plugin-test-stack.sh
#                     `session` is for the plugin test stack, e.g. after an
#                     ingest restart
#   obs down          stop and remove the OBS container (recordings stay)
#   obs logs [--tail N]  the OBS log, every secret and streamid= redacted
#                     (the driver's `rig logs`)
#   obs exec <args...>  the driver in the OBS container (`rig <args>`: ready,
#                     scene, wait-live, record, stats, logs, gpu-info; chain
#                     with +), e.g. obs exec scene + wait-live + record 30
# CPU block: each rig OBS gets its own --cpuset-cpus block of
# SWL_RIG_OBS_CPUS (default 6) CPUs. Blocks start after the first
# SWL_RIG_OBS_RESERVED_CPUS (default 8; kept for the host) and fill `nproc`
# (32 here: 8-13, 14-19, 20-25, 26-31, so at most 4 rig OBS at once). A
# block is free when no running OBS container of another swl-rig-* project
# overlaps it (docker inspect); the pick and the start run under a flock in
# the git common dir, so two rigs starting together never get the same
# block. None free: `obs up` fails and names the rigs holding them.
# The OBS reaches the ingest as ingest:7001 (plugin) and ingest:9100 (SRT
# Media Source, srt://ingest:9100?streamid=<output key>&latency=<us>, the
# Windows A/V sync test's parameters: SWL_SRT_EGRESS_LATENCY_MS, default
# 300, and SWL_SRT_BUFFERING_MB, default 1). Session latency:
# SWL_PLUGIN_SESSION_LATENCY_MS (100..2000, default 300).
#
# Rig id: --id <id>, else SWL_RIG_ID, else from the current branch
# (swirl-214-test-rig -> swirl-214; another branch: its whole name).
# Sanitised to [a-z0-9-], at most 40 characters; an empty id is refused.
# Two worktrees must not use the same id (one image, one cargo cache).
#
# Per rig:
#   infra/docker/rig/.secrets/<id>/          0700, git-ignored (SWL_RIG_SECRETS_ROOT)
#     ingest/plugin-sessions.json      0600, `[]`, the ingest's
#                                      SWL_PLUGIN_DEV_SESSIONS (read-only)
#     smoke/                           logs and the TS of the last smoke run
#     obs/                             0700, the rig OBS (SWIRL-215)
#       obs.env                        0600, websocket password, output key,
#                                      SRT URL (the obs service's env_file)
#       conn/dev-connection.json       0600, mounted read-only
#       rec/                           recordings (/rec in the container)
#       mode.env                       0600, --exchange / --relay only: the
#                                      plugin's SWL_* settings and the relay
#       auth/plugin-token              0600, --exchange only, mounted
#                                      read-only at /run/swirl-auth
#       exchange-instance              the token's instance id (to revoke it)
#   cargo target caches swl-rig-target-<id> and swl-obs-rig-target-<id>
#   (BuildKit cache mounts; not removed by --purge: `docker builder prune` or
#   BuildKit's own GC)
# The containers run as the WSL user (SWL_UID/SWL_GID), the OBS too (HOME
# /home/obs for uid 1000, the image's obs user, else /tmp/swl-obs-home):
# they read the 0600 files and the recordings belong to the caller.
#
#   SWL_INGEST_ENV_FILE    file with SWL_NODE_API_KEY, read only (default: this
#                          checkout's infra/docker/ingest/.env.local, else the main
#                          worktree's)
#   SWL_RIG_REST_API_URL   the rest-api as the containers see it (default
#                          http://host.docker.internal:8080; host must be
#                          host.docker.internal, localhost or 127.0.0.1)
#   SWL_RIG_FIXTURE_DIR    directory mounted at /fixture for `phone` (default:
#                          make-sync-fixture.sh's 1920x1080 160 s fixture;
#                          `smoke` uses its own 1280x720 24 s one)
#   CARGO_BUILD_JOBS       cargo jobs inside the image build; unset: all cores
#   SWL_RIG_PHONE_NAME     `phone`: the tool container's name (must start
#                          with swl-rig-<id>-), so a caller can stop it
#   SWL_RIG_TRACE          1 at `up`: the ingest writes its packet traces
#                          (SWL_TRACE_DIR) to /trace = infra/docker/rig/.secrets/
#                          <id>/trace (0700, removed by down --purge); the
#                          phone has /trace too, for `phone --trace-dir
#                          /trace` (SWIRL-279). Default: no traces
#   SWL_RESTAPI_DIR        the checkout whose apps/rest-api has the local
#                          token script src/dev/local-plugin-token.ts and
#                          .env.swirl-local (default: the main worktree)
#   SWL_BUN                the bun binary (default: bun on PATH, else
#                          ~/.bun/bin/bun)
#
#   SWL_RIG_OBS_CPUS, SWL_RIG_OBS_RESERVED_CPUS   see "CPU block" above
#   SWL_RIG_OBS_RT         1 (default): `obs up` gives the OBS process
#                          SCHED_RR priority 1, so load from other sessions
#                          on its CPUs cannot take frames from it; 0: off
#
# Local only: the test user lives in the local Supabase (scripts/dev/
# rig-user.py refuses a non-local API URL), credentials come from
# scripts/av-sync/local-fake-phone-auth.py. Never prints a secret, a token or
# a key (at most a 4-character prefix); credentials reach the containers
# only through the environment (`docker compose run -e NAME`).
#
# Test hooks: SWL_RIG_DOCKER (docker command), SWL_RIG_BRANCH (branch name
# instead of git's), SWL_RIG_LOCK_SH (lock.sh), SWL_RIG_SECRETS_ROOT,
# SWL_RIG_USER_PY (rig-user.py), SWL_RIG_NPROC (instead of nproc),
# SWL_RIG_CPU_LOCK_DIR (instead of the git common dir).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/infra/docker/rig/docker-compose.yml"
DOCKER="${SWL_RIG_DOCKER:-docker}"
LOCK_SH="${SWL_RIG_LOCK_SH:-$REPO_ROOT/scripts/dev/lock.sh}"
AUTH="$REPO_ROOT/scripts/av-sync/local-fake-phone-auth.py"
RIG_USER="${SWL_RIG_USER_PY:-$REPO_ROOT/scripts/dev/rig-user.py}"
SESSION_HELPER="$REPO_ROOT/scripts/obs-plugin/dev-plugin-session.py"
FIXTURE="$REPO_ROOT/scripts/av-sync/make-sync-fixture.sh"
SECRETS_ROOT="${SWL_RIG_SECRETS_ROOT:-$REPO_ROOT/infra/docker/rig/.secrets}"

log() { echo "[rig] $*"; }
die() {
  echo "[rig] FAIL: $*" >&2
  exit 1
}
usage_die() {
  echo "[rig] $*" >&2
  exit 2
}

# --- rig id ----------------------------------------------------------------

# sanitize_id <raw>: lower case, [a-z0-9-] only, no leading/trailing or
# double dashes, at most 40 characters.
sanitize_id() {
  local s
  s="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -e 's/[^a-z0-9-]/-/g' -e 's/--*/-/g' -e 's/^-//')"
  s="${s:0:40}"
  s="${s%-}"
  printf '%s' "$s"
}

# id_from_branch <branch>: swirl-<n>-anything -> swirl-<n>, else the branch.
id_from_branch() {
  local b
  b="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  if [[ "$b" =~ ^swirl-([0-9]+)($|[^0-9]) ]]; then
    printf 'swirl-%s' "${BASH_REMATCH[1]}"
  else
    printf '%s' "$b"
  fi
}

raw_id=""
while [ $# -gt 0 ]; do
  case "$1" in
    --id)
      [ $# -ge 2 ] || usage_die "--id needs a value"
      raw_id="$2"
      shift 2
      ;;
    --id=*) raw_id="${1#--id=}"; shift ;;
    -h | --help) awk 'NR > 1 && /^#/ { print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    -*) usage_die "unknown option $1 (see --help)" ;;
    *) break ;;
  esac
done
[ $# -ge 1 ] || usage_die "no command (up | down | status | logs | id | ports | user | phone | smoke | list | obs | emu); see --help"
CMD="$1"
shift

if [ -z "$raw_id" ] && [ -n "${SWL_RIG_ID:-}" ]; then raw_id="$SWL_RIG_ID"; fi
if [ -z "$raw_id" ] && [ "$CMD" != list ]; then
  branch="${SWL_RIG_BRANCH-$(git -C "$REPO_ROOT" symbolic-ref --short -q HEAD 2>/dev/null || true)}"
  [ -n "$branch" ] || usage_die "no branch (detached HEAD?): give --id <id>"
  raw_id="$(id_from_branch "$branch")"
fi
ID="$(sanitize_id "$raw_id")"
if [ "$CMD" != list ]; then
  [ -n "$ID" ] || usage_die "the rig id is empty after sanitising '$raw_id': give --id <id> with [a-z0-9-]"
fi
PROJECT="swl-rig-$ID"
IMAGE="swl-rig:$ID"
OBS_IMAGE="swl-obs-rig:$ID"
RIG_DIR="$SECRETS_ROOT/$ID"
RUN_DIR="$RIG_DIR/ingest"
OBS_DIR="$RIG_DIR/obs"
USER_NAME="rig-$ID@local.test"
TOKEN_FILE="$OBS_DIR/auth/plugin-token"
INSTANCE_FILE="$OBS_DIR/exchange-instance"
MODE_ENV="$OBS_DIR/mode.env"
# The endpoint the local rest-api answers for plugin sessions
# (LIVE_PLUGIN_INGEST_ENDPOINTS); the relay listens there in the OBS.
RELAY_SPEC="127.0.0.1:7001=ingest:7001"

# --- environment for the compose file --------------------------------------

if [ -z "${SWL_INGEST_ENV_FILE:-}" ]; then
  SWL_INGEST_ENV_FILE="$REPO_ROOT/infra/docker/ingest/.env.local"
  if [ ! -f "$SWL_INGEST_ENV_FILE" ]; then
    main="$(git -C "$REPO_ROOT" worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')"
    [ -z "$main" ] || SWL_INGEST_ENV_FILE="$main/infra/docker/ingest/.env.local"
  fi
fi
REST_URL="${SWL_RIG_REST_API_URL:-http://host.docker.internal:8080}"
rest_host="$(printf '%s' "$REST_URL" | sed -E 's#^[a-z]+://(\[[^]]*\]|[^/:]*).*#\1#')"
case "$rest_host" in
  host.docker.internal | localhost | 127.0.0.1) ;;
  *) die "SWL_RIG_REST_API_URL must point at the local rest-api (host.docker.internal, localhost or 127.0.0.1)" ;;
esac
export SWL_INGEST_ENV_FILE SWL_RIG_REST_API_URL="$REST_URL"
export SWL_RIG_ID="$ID" SWL_RIG_PROJECT="$PROJECT" SWL_RIG_RUN_DIR="$RUN_DIR"
export SWL_RIG_FIXTURE_DIR="${SWL_RIG_FIXTURE_DIR:-$RIG_DIR/no-fixture}"
SWL_UID="$(id -u)"
SWL_GID="$(id -g)"
export SWL_UID SWL_GID
export SWL_RIG_OBS_DIR="$OBS_DIR"
export SWL_RIG_TRACE_HOST="$RIG_DIR/trace"
if [ "${SWL_RIG_TRACE:-0}" = 1 ]; then SWL_RIG_TRACE_DIR=/trace; else SWL_RIG_TRACE_DIR=; fi
export SWL_RIG_TRACE_DIR
# uid 1000 is the image's obs user (home /home/obs); another uid has no home
# in the image.
if [ "$SWL_UID" = 1000 ]; then SWL_RIG_OBS_HOME=/home/obs; else SWL_RIG_OBS_HOME=/tmp/swl-obs-home; fi
# The host's time zone name for the OBS container (its log times).
if [ -z "${SWL_RIG_TZ:-}" ]; then
  SWL_RIG_TZ="$(cat /etc/timezone 2>/dev/null || readlink /etc/localtime 2>/dev/null | sed -n 's#^.*/zoneinfo/##p' || true)"
fi
export SWL_RIG_OBS_HOME SWL_RIG_TZ="${SWL_RIG_TZ:-UTC}"
NPROC="${SWL_RIG_NPROC:-$(nproc)}"
[[ "$NPROC" =~ ^[1-9][0-9]*$ ]] || die "SWL_RIG_NPROC must be a whole number"

# Every compose command names this rig's project and file: nothing here ever
# reaches another project.
compose() { "$DOCKER" compose -p "$PROJECT" -f "$COMPOSE_FILE" "$@"; }

ingest_cid() { compose ps -q ingest 2>/dev/null || true; }
running() { [ -n "$(compose ps -q --status running ingest 2>/dev/null || true)" ]; }

ensure_dirs() {
  mkdir -p "$RUN_DIR" "$SWL_RIG_TRACE_HOST"
  chmod 0700 "$SECRETS_ROOT" "$RIG_DIR" "$RUN_DIR" "$SWL_RIG_TRACE_HOST"
  # The ingest refuses a sessions file others can read.
  if [ ! -f "$RUN_DIR/plugin-sessions.json" ]; then
    (umask 077 && echo '[]' >"$RUN_DIR/plugin-sessions.json")
  fi
  chmod 0600 "$RUN_DIR/plugin-sessions.json"
}

# --- commands --------------------------------------------------------------

wait_listening() {
  for _ in $(seq 1 120); do
    if compose logs --no-color ingest 2>&1 | grep -q "plugin connections listening"; then
      return 0
    fi
    if ! running; then
      compose logs --no-color ingest 2>&1 | tail -n 20 | sed 's/\x1b\[[0-9;]*m//g'
      die "the ingest of $PROJECT stopped during start"
    fi
    sleep 0.5
  done
  compose logs --no-color ingest 2>&1 | tail -n 20 | sed 's/\x1b\[[0-9;]*m//g'
  die "the ingest of $PROJECT did not come up"
}

cmd_up() {
  local build=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --no-build) build=0; shift ;;
      *) usage_die "up: unknown argument $1" ;;
    esac
  done
  [ -f "$SWL_INGEST_ENV_FILE" ] || die "no env file $SWL_INGEST_ENV_FILE (set SWL_INGEST_ENV_FILE)"
  ensure_dirs
  if [ "$build" = 1 ]; then
    export SWL_RIG_CARGO_JOBS="${CARGO_BUILD_JOBS:-}"
    log "building $IMAGE from $REPO_ROOT"
    local t0=$SECONDS
    "$DOCKER" compose -p "$PROJECT" -f "$COMPOSE_FILE" build ingest
    log "build took $((SECONDS - t0)) s"
  else
    "$DOCKER" image inspect "$IMAGE" >/dev/null 2>&1 || die "no image $IMAGE: run up without --no-build"
  fi
  log "starting $PROJECT"
  compose up -d --no-build ingest
  wait_listening
  log "$PROJECT is up"
  cmd_ports
}

cmd_down() {
  local purge=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --purge) purge=1; shift ;;
      *) usage_die "down: unknown argument $1" ;;
    esac
  done
  # --profile obs: the OBS container too (a service outside the active
  # profiles is not part of `down`). Its timeout lets OBS finalize a
  # running recording.
  # This rig's emulator only (SWIRL-299; nothing when it has none).
  local emu_ok=1
  ( emu_down ) || { emu_ok=0; log "emulator cleanup failed, continuing"; }
  compose --profile obs down --remove-orphans --timeout 40
  # The exchange mode's plugin token (SWIRL-223): no test instance stays.
  token_revoke || true
  if [ "$purge" = 1 ]; then
    local img
    for img in "$IMAGE" "$OBS_IMAGE"; do
      if "$DOCKER" image inspect "$img" >/dev/null 2>&1; then
        "$DOCKER" image rm "$img" >/dev/null
        log "removed image $img"
      fi
    done
    case "$RIG_DIR" in
      "$SECRETS_ROOT"/?*) ;;
      *) die "refusing to remove $RIG_DIR" ;;
    esac
    if [ "$emu_ok" = 1 ]; then
      rm -rf -- "$RIG_DIR"
    else
      # The emulator record must outlive the purge, or its emulator is orphaned.
      find "$RIG_DIR" -mindepth 1 -maxdepth 1 ! -name emu -exec rm -rf -- {} +
      log "kept $RIG_DIR/emu: its emulator record is still needed (rig.sh emu down, then down --purge again)"
    fi
    log "removed $RIG_DIR with its OBS recordings (the test user $USER_NAME stays in the local Supabase)"
  fi
}

cmd_status() {
  compose --profile obs ps -a
  if running; then cmd_ports; fi
  local cid cpus
  cid="$(obs_cid)"
  if [ -n "$cid" ]; then
    cpus="$("$DOCKER" inspect --format '{{.HostConfig.CpusetCpus}}' "$cid" 2>/dev/null || true)"
    echo "obs     cpus ${cpus:--}"
  fi
}

cmd_logs() { compose logs --no-color "$@" ingest; }

cmd_id() {
  local cid
  cid="$(ingest_cid)"
  [ -n "$cid" ] || die "$PROJECT has no ingest container (up first)"
  echo "$cid"
}

cmd_ports() {
  local p addr
  for p in 7100 9100 7001; do
    addr="$(compose port --protocol udp ingest "$p" 2>/dev/null || true)"
    case "$p" in
      7100) echo "phone   udp $p -> ${addr:--}" ;;
      9100) echo "srt     udp $p -> ${addr:--}" ;;
      7001) echo "plugin  udp $p -> ${addr:--}" ;;
    esac
  done
}

# ensure_user: the rig's test user in the local Supabase; prints its name.
ensure_user() {
  mkdir -p "$RIG_DIR"
  chmod 0700 "$SECRETS_ROOT" "$RIG_DIR"
  # One run per rig at a time (two runs could both add a stream key).
  (umask 077 && flock "$RIG_DIR/.user.lock" python3 -I "$RIG_USER" --name "$USER_NAME")
}

cmd_user() {
  [ $# = 0 ] || usage_die "user takes no arguments"
  ensure_user
}

# phone_creds: export lines (SWL_ACCESS_TOKEN, SWL_STREAM_KEY) of the rig user,
# for eval in a subshell only. Never printed.
phone_creds() {
  env -u SWL_REST_API_URL python3 -I "$AUTH" --user "$USER_NAME" --export-fd 3 3>&1 >/dev/null
}

# ensure_fixture <size> <seconds>: the cached sync fixture dir (built once,
# under a lock: rigs share the cache).
ensure_fixture() {
  local cache="${XDG_CACHE_HOME:-$HOME/.cache}/swl-av-sync" out flog
  mkdir -p "$cache"
  flog="$(mktemp "${TMPDIR:-/tmp}/swl-rig-fixture.XXXXXX")"
  if ! out="$(flock "$cache/.rig-fixture.lock" "$FIXTURE" --size "$1" --duration "$2" 2>"$flog" |
    sed -n 's/^video=//p' | tail -n 1)"; then
    tail -n 5 "$flog" >&2
    rm -f "$flog"
    die "make-sync-fixture.sh failed"
  fi
  rm -f "$flog"
  [ -n "$out" ] && [ -f "$out" ] || die "make-sync-fixture.sh gave no video"
  dirname "$out"
}

# phone_args <args...>: the fake-phone args with the rig's defaults.
PHONE_ARGS=()
phone_args() {
  local has_to=0 has_video=0 a
  for a in "$@"; do
    case "$a" in
      --to) has_to=1 ;;
      --video) has_video=1 ;;
    esac
  done
  PHONE_ARGS=()
  [ "$has_to" = 1 ] || PHONE_ARGS+=(--to ingest:7100)
  [ "$has_video" = 1 ] || PHONE_ARGS+=(--video /fixture/sync.h264 --audio /fixture/sync.aac)
  PHONE_ARGS+=("$@")
}

cmd_phone() {
  { set +x; } 2>/dev/null # credentials below: never traced
  running || die "$PROJECT is not up (rig.sh up)"
  if [ "$SWL_RIG_FIXTURE_DIR" = "$RIG_DIR/no-fixture" ]; then
    SWL_RIG_FIXTURE_DIR="$(ensure_fixture 1920x1080 160)"
    export SWL_RIG_FIXTURE_DIR
  fi
  [ -d "$SWL_RIG_FIXTURE_DIR" ] || die "no fixture dir $SWL_RIG_FIXTURE_DIR"
  phone_args "$@"
  local name=()
  if [ -n "${SWL_RIG_PHONE_NAME:-}" ]; then
    case "$SWL_RIG_PHONE_NAME" in
      "$PROJECT"-?*) ;;
      *) die "SWL_RIG_PHONE_NAME must start with $PROJECT-" ;;
    esac
    [[ "$SWL_RIG_PHONE_NAME" =~ ^[a-z0-9-]+$ ]] || die "SWL_RIG_PHONE_NAME: [a-z0-9-] only"
    name=(--name "$SWL_RIG_PHONE_NAME")
  fi
  if [ -n "${SWL_ACCESS_TOKEN:-}" ] && [ -n "${SWL_STREAM_KEY:-}" ]; then
    log "fake phone with the caller's SWL_ACCESS_TOKEN / SWL_STREAM_KEY"
    compose run --rm -T --no-deps ${name[@]+"${name[@]}"} -e SWL_ACCESS_TOKEN -e SWL_STREAM_KEY phone "${PHONE_ARGS[@]}"
    return
  fi
  ensure_user >/dev/null
  local creds
  creds="$(phone_creds)" || die "no fake-phone credentials for $USER_NAME"
  log "fake phone as $USER_NAME, fixture $SWL_RIG_FIXTURE_DIR"
  (
    { set +x; } 2>/dev/null # no trace of the credentials
    eval "$creds"
    unset SWL_REST_API_URL
    exec "$DOCKER" compose -p "$PROJECT" -f "$COMPOSE_FILE" run --rm -T --no-deps ${name[@]+"${name[@]}"} \
      -e SWL_ACCESS_TOKEN -e SWL_STREAM_KEY phone "${PHONE_ARGS[@]}"
  )
}

# rest_api_check: the local rest-api answers on this host (the containers
# reach the same port through host.docker.internal). rig.sh never starts it.
rest_api_check() {
  local port code
  port="$(printf '%s' "$REST_URL" | sed -nE 's#^[a-z]+://[^/:]+:([0-9]+).*#\1#p')"
  port="${port:-80}"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:$port/" || true)"
  [ -n "$code" ] && [ "$code" != 000 ] ||
    die "the local rest-api does not answer on 127.0.0.1:$port; start it first (rig.sh does not)"
}

# ts_check <file>: one line "bytes packets bad_sync pat video_pes audio_pes".
ts_check() {
  python3 -I - "$1" <<'PY'
import sys

data = open(sys.argv[1], "rb").read()
n = len(data) // 188
bad = sum(1 for i in range(n) if data[i * 188] != 0x47) + (1 if len(data) % 188 else 0)
pat = video = audio = 0
for i in range(n):
    p = data[i * 188:(i + 1) * 188]
    if p[0] != 0x47:
        continue
    pid = ((p[1] & 0x1F) << 8) | p[2]
    pusi = p[1] & 0x40
    afc = (p[3] >> 4) & 3
    if pid == 0:
        pat += 1
    if not pusi or not afc & 1:
        continue
    off = 4 + (1 + p[4] if afc & 2 else 0)
    if off + 4 <= 188 and p[off:off + 3] == b"\x00\x00\x01":
        sid = p[off + 3]
        if 0xE0 <= sid <= 0xEF:
            video += 1
        elif 0xC0 <= sid <= 0xDF or sid == 0xBD:
            audio += 1
print(len(data), n, bad, pat, video, audio)
PY
}

cmd_smoke() {
  { set +x; } 2>/dev/null # credentials below: never traced
  local down=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --down) down=1; shift ;;
      *) usage_die "smoke: unknown argument $1" ;;
    esac
  done
  local t_start=$SECONDS
  rest_api_check
  if running; then log "$PROJECT is already up"; else cmd_up; fi
  ensure_user >/dev/null
  SWL_RIG_FIXTURE_DIR="$(ensure_fixture 1280x720 24)"
  export SWL_RIG_FIXTURE_DIR
  local out="$RIG_DIR/smoke"
  rm -rf -- "$out"
  mkdir -p "$out"
  chmod 0700 "$out"

  local creds keyx
  creds="$(phone_creds)" || die "no fake-phone credentials for $USER_NAME"
  keyx="$(flock "$RIG_DIR/.user.lock" python3 -I "$RIG_USER" --name "$USER_NAME" --export-fd 3 3>&1 >/dev/null)" ||
    die "no output key for $USER_NAME"

  local phone_name="$PROJECT-smoke-phone" pull_name="$PROJECT-smoke-pull"
  # A killed run leaves no tool container behind (both names are this rig's).
  trap '"$DOCKER" rm -f "'"$phone_name"'" "'"$pull_name"'" >/dev/null 2>&1 || true' EXIT
  "$DOCKER" rm -f "$phone_name" "$pull_name" >/dev/null 2>&1 || true

  phone_args --loop 1
  log "fake phone -> ingest:7100 in $PROJECT (24 s clip, log: $out/phone.log)"
  (
    { set +x; } 2>/dev/null # no trace of the credentials
    eval "$creds"
    unset SWL_REST_API_URL
    exec "$DOCKER" compose -p "$PROJECT" -f "$COMPOSE_FILE" run --rm -T --no-deps --name "$phone_name" \
      -e SWL_ACCESS_TOKEN -e SWL_STREAM_KEY phone "${PHONE_ARGS[@]}"
  ) >"$out/phone.log" 2>&1 &
  local phone_pid=$!
  creds=""

  # The session id the fake phone got from the rest-api.
  local sid="" i
  for i in $(seq 1 60); do
    sid="$(sed -n 's/^session \([0-9a-f]*\) (protocol.*/\1/p' "$out/phone.log" | head -n 1)"
    [ -z "$sid" ] || break
    kill -0 "$phone_pid" 2>/dev/null || break
    sleep 0.5
  done
  local started=0 caller=0 line="" latency_ms=2000
  if [ -n "$sid" ]; then
    for i in $(seq 1 30); do
      line="$(compose logs --no-color ingest 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep "session started" |
        grep "session=$sid " | tail -n 1 || true)"
      if [ -n "$line" ]; then
        started=1
        break
      fi
      sleep 0.5
    done
  fi
  local pull_rc=1
  if [ "$started" = 1 ]; then
    # The SRT output starts one latency budget after the first frame, at a
    # keyframe, plus the caller lead (800 ms): pull once it flows, or
    # srt-dump's 2 s receive timeout ends the pull before the first byte.
    [[ "$line" =~ latency_ms=([0-9]+) ]] && latency_ms="${BASH_REMATCH[1]}"
    sleep "$((latency_ms / 1000 + 2))"
    log "session $sid started (latency budget $latency_ms ms); SRT pull for 10 s (log: $out/pull.log)"
    set +e
    (
      { set +x; } 2>/dev/null # no trace of the credentials
      eval "$keyx"
      exec "$DOCKER" compose -p "$PROJECT" -f "$COMPOSE_FILE" run --rm -T --no-deps --name "$pull_name" \
        -e SWL_OUTPUT_KEY srt-pull 10
    ) >"$out/pull.ts" 2>"$out/pull.log"
    pull_rc=$?
    set -e
  fi
  keyx=""
  # The fake phone ends by itself after the clip (about 24 s); 60 s at most.
  for i in $(seq 1 120); do
    kill -0 "$phone_pid" 2>/dev/null || break
    sleep 0.5
  done
  if kill -0 "$phone_pid" 2>/dev/null; then
    "$DOCKER" rm -f "$phone_name" >/dev/null 2>&1 || true
  fi
  local phone_rc=0
  wait "$phone_pid" || phone_rc=$?
  compose logs --no-color ingest 2>&1 | sed 's/\x1b\[[0-9;]*m//g' >"$out/ingest.log" || true
  if [ -n "$sid" ] && grep "SRT output: caller connected" "$out/ingest.log" | grep -q "session=$sid"; then caller=1; fi

  local bytes=0 packets=0 badsync=0 pat=0 vpes=0 apes=0
  [ -f "$out/pull.ts" ] && read -r bytes packets badsync pat vpes apes < <(ts_check "$out/pull.ts")
  local done_line
  done_line="$(grep -E '^done: ' "$out/phone.log" | head -n 1 | cut -c1-110 || true)"

  local fails=()
  [ -n "$sid" ] || fails+=("the fake phone got no session")
  [ "$started" = 1 ] || fails+=("the ingest did not log 'session started' for the session")
  [ "$phone_rc" = 0 ] && [ -n "$done_line" ] || fails+=("the fake phone did not end cleanly (exit $phone_rc)")
  [ "$caller" = 1 ] || fails+=("the ingest did not log 'SRT output: caller connected' for the session")
  [ "$pull_rc" = 0 ] || fails+=("the SRT pull failed (exit $pull_rc)")
  [ "$bytes" -ge 100000 ] || fails+=("the SRT pull got $bytes bytes (want >= 100000)")
  [ "$badsync" = 0 ] && [ "$packets" -gt 0 ] || fails+=("the SRT pull is not clean MPEG-TS ($badsync bad of $packets packets)")
  # A 10 s pull of 30 fps video and 46.9 AAC frames/s: at least 5 s of each.
  [ "$pat" -gt 0 ] && [ "$vpes" -ge 150 ] && [ "$apes" -ge 150 ] ||
    fails+=("the SRT pull lacks PAT/video/audio (PAT $pat, video PES $vpes, audio PES $apes; want >= 150 each)")

  echo "[rig] smoke $PROJECT: session ${sid:--}, ingest started it: $([ "$started" = 1 ] && echo yes || echo no)," \
    "SRT caller connected: $([ "$caller" = 1 ] && echo yes || echo no)"
  echo "[rig] smoke $PROJECT: fake phone exit $phone_rc; ${done_line:-no done line}"
  [ -z "$sid" ] || grep -E "^  session $sid: " "$out/phone.log" | head -n 1 | sed "s/^ */[rig] smoke $PROJECT: fake phone /" || true
  echo "[rig] smoke $PROJECT: SRT pull exit $pull_rc, $bytes bytes, $packets TS packets ($badsync bad sync)," \
    "PAT $pat, video PES $vpes, audio PES $apes; $(tail -n 1 "$out/pull.log" 2>/dev/null || true)"
  if [ "$down" = 1 ]; then cmd_down; fi
  if [ ${#fails[@]} = 0 ]; then
    echo "[rig] smoke $PROJECT: PASS in $((SECONDS - t_start)) s (logs: $out)"
    return 0
  fi
  local f
  for f in "${fails[@]}"; do echo "[rig] smoke $PROJECT: FAIL: $f"; done
  echo "[rig] smoke $PROJECT: FAIL (logs: $out)"
  return 1
}

cmd_list() {
  [ $# = 0 ] || usage_die "list takes no arguments"
  local rows out="" proj name status ports svc cid cpus
  rows="$("$DOCKER" ps --filter label=com.docker.compose.project \
    --format '{{.Label "com.docker.compose.project"}}|{{.Names}}|{{.Status}}|{{.Ports}}|{{.Label "com.docker.compose.service"}}|{{.ID}}' |
    awk -F '|' 'index($1, "swl-rig-") == 1' | sort)"
  if [ -z "$rows" ]; then
    log "no running rigs"
    return 0
  fi
  # '|', not a tab: read would merge the empty PORTS field of an OBS row.
  while IFS='|' read -r proj name status ports svc cid; do
    cpus=-
    if [ "$svc" = obs ] && [ -n "$cid" ]; then
      cpus="$("$DOCKER" inspect --format '{{.HostConfig.CpusetCpus}}' "$cid" 2>/dev/null || true)"
      cpus="${cpus:-all}"
    fi
    out+="$proj"$'\t'"$name"$'\t'"$status"$'\t'"$ports"$'\t'"$cpus"$'\n'
  done <<<"$rows"
  printf 'PROJECT\tCONTAINER\tSTATUS\tPORTS\tCPUS\n%s' "$out"
}

# --- the rig OBS (SWIRL-215) -------------------------------------------------

obs_cid() { compose --profile obs ps -q obs 2>/dev/null || true; }
obs_running() { [ -n "$(compose --profile obs ps -q --status running obs 2>/dev/null || true)" ]; }

# cpu_ids <cpuset>: "8-13,20" -> 8 9 10 11 12 13 20, one per line.
cpu_ids() {
  local part a b
  local IFS=,
  for part in $1; do
    if [[ "$part" =~ ^([0-9]+)-([0-9]+)$ ]]; then
      a="${BASH_REMATCH[1]}"
      b="${BASH_REMATCH[2]}"
      while [ "$a" -le "$b" ]; do echo "$a"; a=$((a + 1)); done
    elif [[ "$part" =~ ^[0-9]+$ ]]; then
      echo "$part"
    fi
  done
}

# obs_cpus_taken: "<project>\t<cpuset>" of every running OBS container of
# another swl-rig-* project (one without a cpuset holds every CPU).
obs_cpus_taken() {
  local cid line proj cpus
  for cid in $("$DOCKER" ps -q --filter label=com.docker.compose.service=obs --filter label=com.docker.compose.project); do
    line="$("$DOCKER" inspect --format '{{index .Config.Labels "com.docker.compose.project"}}|{{.HostConfig.CpusetCpus}}' "$cid" 2>/dev/null)" || continue
    proj="${line%%|*}"
    cpus="${line#*|}"
    case "$proj" in swl-rig-?*) ;; *) continue ;; esac
    [ "$proj" != "$PROJECT" ] || continue
    printf '%s\t%s\n' "$proj" "${cpus:-0-$((NPROC - 1))}"
  done
}

# pick_obs_block: sets OBS_CPUSET to the first free block (see the header),
# or fails naming the rigs that hold the blocks. Run it under the CPU lock.
OBS_CPUSET=""
pick_obs_block() {
  local size="${SWL_RIG_OBS_CPUS:-6}" reserved="${SWL_RIG_OBS_RESERVED_CPUS:-8}"
  [[ "$size" =~ ^[1-9][0-9]*$ && "$reserved" =~ ^[0-9]+$ ]] ||
    die "SWL_RIG_OBS_CPUS must be >= 1 and SWL_RIG_OBS_RESERVED_CPUS >= 0 (whole numbers)"
  local taken used="" proj cpus start end c busy blocks=0
  taken="$(obs_cpus_taken)"
  while IFS=$'\t' read -r proj cpus; do
    [ -n "$proj" ] || continue
    used+=" $(cpu_ids "$cpus" | tr '\n' ' ')"
  done <<<"$taken"
  start="$reserved"
  while [ $((start + size)) -le "$NPROC" ]; do
    blocks=$((blocks + 1))
    end=$((start + size - 1))
    busy=0
    for c in $(seq "$start" "$end"); do
      case " $used " in *" $c "*) busy=1; break ;; esac
    done
    if [ "$busy" = 0 ]; then
      OBS_CPUSET="$start-$end"
      return 0
    fi
    start=$((end + 1))
  done
  [ "$blocks" -gt 0 ] ||
    die "no block of $size CPUs fits after the first $reserved of $NPROC CPUs (SWL_RIG_OBS_CPUS / SWL_RIG_OBS_RESERVED_CPUS)"
  local holders
  holders="$(printf '%s\n' "$taken" | awk -F '\t' 'NF == 2 { printf "%s%s (CPUs %s)", sep, $1, $2; sep = ", " }')"
  die "no free block of $size CPUs for the OBS of $PROJECT: the $blocks blocks after the first $reserved CPUs are held by $holders; wait, or ask that session to run rig.sh obs down"
}

cpu_lock_file() {
  local dir="${SWL_RIG_CPU_LOCK_DIR:-}"
  if [ -z "$dir" ]; then
    dir="$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" ||
      die "no git common dir for the CPU lock (set SWL_RIG_CPU_LOCK_DIR)"
  fi
  printf '%s/swl-rig-obs-cpus.lock' "$dir"
}

cmd_obs_build() {
  log "building $OBS_IMAGE from $REPO_ROOT (SWIRL_CTEST=no-realtime, cargo cache swl-obs-rig-target-$ID)"
  local t0=$SECONDS
  compose --profile obs build obs
  log "OBS image build took $((SECONDS - t0)) s"
}

ensure_obs_dirs() {
  mkdir -p "$OBS_DIR/conn" "$OBS_DIR/rec" "$OBS_DIR/auth"
  chmod 0700 "$SECRETS_ROOT" "$RIG_DIR" "$OBS_DIR" "$OBS_DIR/conn" "$OBS_DIR/rec" "$OBS_DIR/auth"
}

# --- the plugin token of the exchange mode (SWIRL-223) ----------------------

restapi_dir() {
  local dir="${SWL_RESTAPI_DIR:-}" main
  if [ -z "$dir" ]; then
    main="$(git -C "$REPO_ROOT" worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')"
    dir="${main:-$REPO_ROOT}"
  fi
  printf '%s' "$dir"
}

# token_script <args...>: the local token script (local-plugin-token.ts) in
# the rest-api checkout, with its local env file only. Returns 1 with a
# message (no exit) when bun or the checkout is missing.
token_script() {
  local dir bun
  dir="$(restapi_dir)"
  if [ ! -f "$dir/apps/rest-api/src/dev/local-plugin-token.ts" ] || [ ! -f "$dir/apps/rest-api/.env.swirl-local" ]; then
    echo "[rig] no local token script: $dir/apps/rest-api needs src/dev/local-plugin-token.ts and .env.swirl-local (set SWL_RESTAPI_DIR)" >&2
    return 1
  fi
  bun="${SWL_BUN:-$(command -v bun 2>/dev/null || true)}"
  if [ -z "$bun" ] && [ -x "$HOME/.bun/bin/bun" ]; then bun="$HOME/.bun/bin/bun"; fi
  if [ -z "$bun" ] || [ ! -x "$bun" ]; then
    echo "[rig] bun not found (not on PATH, not in ~/.bun/bin; set SWL_BUN)" >&2
    return 1
  fi
  # A clean environment: the script reads the local env file only.
  (cd "$dir/apps/rest-api" && exec env -i HOME="$HOME" PATH="$PATH" "$bun" --env-file=.env.swirl-local \
    src/dev/local-plugin-token.ts "$@")
}

# token_revoke: revoke this rig's plugin token instance (if any) and delete
# the token file. A failure is a warning: the instance id stays in
# exchange-instance for the next try (down --purge removes it anyway).
token_revoke() {
  # --keep-file: the dead token stays in the file (a test of the plugin's
  # 401 path); down / obs down delete it.
  [ "${1:-}" = --keep-file ] || rm -f -- "$TOKEN_FILE"
  [ -f "$INSTANCE_FILE" ] || return 0
  local id out
  id="$(cat "$INSTANCE_FILE")"
  if [[ ! "$id" =~ ^[0-9a-f-]{36}$ ]]; then
    log "WARNING: $INSTANCE_FILE holds no instance id; removed"
    rm -f -- "$INSTANCE_FILE"
    return 0
  fi
  if out="$(token_script revoke --instance "$id" 2>&1 </dev/null)"; then
    rm -f -- "$INSTANCE_FILE"
    log "plugin token instance $id revoked"
  elif grep -q 'no such instance' <<<"$out"; then
    rm -f -- "$INSTANCE_FILE"
    log "plugin token instance $id is gone already"
  else
    printf '%s\n' "$out" | sed 's/^/[rig]   /' >&2
    log "WARNING: could not revoke plugin token instance $id; by hand: (cd \$SWL_RESTAPI_DIR/apps/rest-api && bun --env-file=.env.swirl-local src/dev/local-plugin-token.ts revoke --instance $id)"
    return 1
  fi
}

# token_create: a new plugin token for the rig user into $TOKEN_FILE (0600,
# never shown), its instance id into $INSTANCE_FILE. Revokes the previous one.
token_create() {
  rest_api_check
  ensure_user >/dev/null
  ensure_dirs
  ensure_obs_dirs
  token_revoke || die "the previous plugin token instance of $PROJECT could not be revoked"
  local err id
  err="$(mktemp "$OBS_DIR/.token-create.XXXXXX")"
  # stdout to /dev/null: with --out the token goes only into the file.
  if ! (umask 077 && token_script create --user "$USER_NAME" --name "rig $ID OBS" --out "$TOKEN_FILE" \
    >/dev/null 2>"$err" </dev/null); then
    sed 's/^/[rig]   /' "$err" >&2
    rm -f -- "$err" "$TOKEN_FILE"
    die "the local token script made no plugin token for $USER_NAME"
  fi
  id="$(sed -n 's/^.*instance \([0-9a-f-]\{36\}\) (.*$/\1/p' "$err" | head -n 1)"
  rm -f -- "$err"
  [ -n "$id" ] || { rm -f -- "$TOKEN_FILE"; die "the local token script named no instance id"; }
  (umask 077 && printf '%s\n' "$id" >"$INSTANCE_FILE")
  [ -f "$TOKEN_FILE" ] && [ ! -L "$TOKEN_FILE" ] && [ "$(stat -c %a "$TOKEN_FILE")" = 600 ] &&
    grep -q '^swlp_' "$TOKEN_FILE" || die "the token file $TOKEN_FILE is not a 0600 plugin token"
  log "plugin token for $USER_NAME: instance $id, in $TOKEN_FILE (0600, contents not shown)"
}

cmd_obs_token() {
  [ $# -ge 1 ] && [ $# -le 2 ] || usage_die "obs token needs one of create | revoke [--keep-file] | list"
  case "$1 ${2:-}" in
    "create ") token_create ;;
    "revoke ") token_revoke ;;
    "revoke --keep-file") token_revoke --keep-file ;;
    "list ")
      ensure_user >/dev/null
      token_script list --user "$USER_NAME" </dev/null
      ;;
    *) usage_die "obs token: unknown command '$*' (create | revoke [--keep-file] | list)" ;;
  esac
}

# cmd_obs_dev_session: a new one-shot dev plugin session for the running
# OBS (default or --relay mode), as plugin-test-stack.sh `session` does for
# the plugin test stack: both files anew, and the plugin's copy in the OBS
# config replaced, so a plugin that lost its connection (an ingest restart)
# finds new credentials. Not in exchange mode.
cmd_obs_dev_session() {
  [ $# = 0 ] || usage_die "obs dev-session takes no arguments"
  obs_running || die "the OBS of $PROJECT is not running (rig.sh obs up)"
  local mode=dev
  if [ -f "$MODE_ENV" ]; then
    grep -q '^SWL_PLUGIN_TOKEN_FILE=' "$MODE_ENV" && die "the OBS of $PROJECT runs in exchange mode: no dev sessions"
    mode=relay
  fi
  obs_secrets "$mode" session-only
  compose --profile obs exec -T obs sh -c \
    'install -m 0600 /run/swirl/dev-connection.json "$HOME/.config/obs-studio/plugin_config/streamwizard-live/dev-connection.json"' ||
    die "could not install the new dev connection in the OBS of $PROJECT"
  log "a new dev plugin session for the OBS of $PROJECT ($mode mode)"
}

# write_mode_env <exchange|relay|dev>: the OBS's mode.env (absent for dev).
write_mode_env() {
  case "$1" in
    dev) rm -f -- "$MODE_ENV"; return 0 ;;
    exchange)
      (umask 077 && printf 'SWL_API_URL=%s\nSWL_PLUGIN_ALLOW_HTTP=1\nSWL_PLUGIN_TOKEN_FILE=/run/swirl-auth/plugin-token\nSWIRL_RIG_UDP_RELAY=%s\n' \
        "$REST_URL" "$RELAY_SPEC" >"$MODE_ENV.tmp")
      ;;
    relay) (umask 077 && printf 'SWIRL_RIG_UDP_RELAY=%s\n' "$RELAY_SPEC" >"$MODE_ENV.tmp") ;;
  esac
  chmod 0600 "$MODE_ENV.tmp"
  mv -f -- "$MODE_ENV.tmp" "$MODE_ENV"
}

# obs_secrets [dev|relay|exchange] [session-only]: the dev plugin session
# (both files; exchange: none, and an empty sessions file) and obs.env
# (not with session-only), from the rig user's output key (only in this
# subshell's environment, never in argv).
obs_secrets() {
  { set +x; } 2>/dev/null # credentials below: never traced
  local mode="${1:-dev}" session_only="${2:-}"
  local latency="${SWL_PLUGIN_SESSION_LATENCY_MS:-300}" srt_ms="${SWL_SRT_EGRESS_LATENCY_MS:-300}" keyx
  local dev_ingest=ingest:7001
  [ "$mode" != relay ] || dev_ingest="${RELAY_SPEC%%=*}"
  [[ "$latency" =~ ^[0-9]+$ ]] && [ "$latency" -ge 100 ] && [ "$latency" -le 2000 ] ||
    die "SWL_PLUGIN_SESSION_LATENCY_MS must be 100..2000"
  [[ "$srt_ms" =~ ^[0-9]+$ ]] && [ "$srt_ms" -ge 20 ] && [ "$srt_ms" -le 20000 ] ||
    die "SWL_SRT_EGRESS_LATENCY_MS must be 20..20000"
  ensure_user >/dev/null
  keyx="$(flock "$RIG_DIR/.user.lock" python3 -I "$RIG_USER" --name "$USER_NAME" --export-fd 3 3>&1 >/dev/null)" ||
    die "no output key for $USER_NAME"
  (
    { set +x; } 2>/dev/null # no trace of the credentials
    eval "$keyx"
    [ -n "${SWL_OUTPUT_KEY:-}" ] || die "no output key for $USER_NAME"
    if [ "$mode" = exchange ]; then
      # No dev session at all: the ingest finds none in its file and asks
      # the rest-api (SWIRL-222); the plugin has no dev-connection.json.
      (umask 077 && echo '[]' >"$RUN_DIR/plugin-sessions.json.tmp")
      chmod 0600 "$RUN_DIR/plugin-sessions.json.tmp"
      mv -f -- "$RUN_DIR/plugin-sessions.json.tmp" "$RUN_DIR/plugin-sessions.json"
      rm -f -- "$OBS_DIR/conn/dev-connection.json"
      log "exchange mode: no dev plugin session (plugin-sessions.json is [], no dev-connection.json)"
    else
      # The running ingest re-reads its sessions file when the plugin sends
      # (SWIRL-172).
      python3 -I -c 'import json, os, sys; sys.stdout.write(json.dumps([os.environ["SWL_OUTPUT_KEY"]]))' |
        python3 -I "$SESSION_HELPER" --sessions-file "$RUN_DIR/plugin-sessions.json" \
          --dev-connection "$OBS_DIR/conn/dev-connection.json" --ingest "$dev_ingest" \
          --latency-ms "$latency" --tag rig
    fi
    [ "$session_only" != session-only ] || exit 0
    SWL_SRT_MS="$srt_ms" python3 -I - "$OBS_DIR/obs.env" <<'PY'
import os, sys

key = os.environ["SWL_OUTPUT_KEY"]
us = int(os.environ["SWL_SRT_MS"]) * 1000
text = (f"SWIRL_RIG_WS_PASSWORD={os.urandom(24).hex()}\n"
        f"SWIRL_RIG_OUTPUT_KEY={key}\n"
        f"SWIRL_RIG_SRT_URL=srt://ingest:9100?streamid={key}&latency={us}\n")
path = sys.argv[1]
tmp = path + ".tmp"
fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    f.write(text)
os.chmod(tmp, 0o600)
os.replace(tmp, path)
print(f"[rig] obs.env: a new websocket password, output key {key[:4]}..., "
      f"SRT URL srt://ingest:9100?streamid=<output key>&latency={us}")
PY
  )
}

cmd_obs_up() {
  local build=1 mode=dev
  while [ $# -gt 0 ]; do
    case "$1" in
      --no-build) build=0; shift ;;
      --exchange) mode=exchange; shift ;;
      --relay) mode=relay; shift ;;
      *) usage_die "obs up: unknown argument $1" ;;
    esac
  done
  running || die "$PROJECT is not up (rig.sh up first)"
  if [ "$build" = 1 ]; then
    cmd_obs_build
  else
    "$DOCKER" image inspect "$OBS_IMAGE" >/dev/null 2>&1 || die "no image $OBS_IMAGE: run obs up without --no-build"
  fi
  ensure_dirs
  ensure_obs_dirs
  if [ "$mode" = exchange ]; then
    token_create
  else
    # A token of an earlier exchange run must not outlive it.
    token_revoke || true
  fi
  write_mode_env "$mode"
  obs_secrets "$mode"
  local lock
  lock="$(cpu_lock_file)"
  (
    exec 9>>"$lock"
    flock -w 300 9 || die "the CPU lock $lock stayed busy for 300 s"
    pick_obs_block
    export SWL_RIG_OBS_CPUSET="$OBS_CPUSET"
    log "OBS CPUs $OBS_CPUSET (a block of ${SWL_RIG_OBS_CPUS:-6}); starting the OBS of $PROJECT"
    # A new container every time: a fresh OBS config and the new session.
    # The lock is held until it runs, so its cpuset is visible to the next pick.
    compose --profile obs up -d --no-build --force-recreate --no-deps obs
  )
  if ! compose --profile obs exec -T obs rig ready --timeout "${SWL_RIG_OBS_READY_S:-120}"; then
    compose --profile obs logs --no-color --tail 40 obs 2>&1 | sed 's/\x1b\[[0-9;]*m//g' >&2 || true
    die "the OBS of $PROJECT did not come up"
  fi
  obs_realtime
  [ "$mode" = dev ] || log "the OBS of $PROJECT runs in $mode mode (relay $RELAY_SPEC)"
  log "the OBS of $PROJECT is up (CPUs $("$DOCKER" inspect --format '{{.HostConfig.CpusetCpus}}' "$(obs_cid)" 2>/dev/null || echo '?'))"
}

# obs_realtime: real-time scheduling (SCHED_RR, priority 1) for the OBS
# process and all its threads; threads it starts later inherit it. Other
# work on the rig's CPUs (other sessions' builds and tests are not bound by
# the cpuset) then cannot take CPU time from the OBS: without it a load
# burst on these CPUs cost 14 % of the frames, with it none (SWIRL-215,
# research note rig-obs). It only reaches the block's CPUs, and the
# kernel keeps 5 % of each for normal tasks (sched_rt_runtime_us).
# SWL_RIG_OBS_RT=0 turns it off. A failure is a warning, not an error.
obs_realtime() {
  if [ "${SWL_RIG_OBS_RT:-1}" != 1 ]; then
    log "real-time scheduling for the OBS is off (SWL_RIG_OBS_RT=${SWL_RIG_OBS_RT:-})"
    return 0
  fi
  if compose --profile obs exec -T -u 0 obs sh -c \
    'p="$(cat /tmp/swirl-rig/obs.pid)" && chrt -a -r -p 1 "$p"' >/dev/null 2>&1; then
    log "the OBS runs with real-time scheduling (SCHED_RR 1) on its CPUs"
  else
    log "WARNING: could not give the OBS real-time scheduling; load from other sessions can cost it frames"
  fi
}

cmd_obs_down() {
  [ $# = 0 ] || usage_die "obs down takes no arguments"
  compose --profile obs rm --stop --force obs
  log "the OBS container of $PROJECT is gone (recordings stay in $OBS_DIR/rec)"
  token_revoke || true
}

cmd_obs() {
  [ $# -ge 1 ] || usage_die "obs needs a command (build | up | down | token | dev-session | logs | exec); see --help"
  local sub="$1"
  shift
  case "$sub" in
    build) [ $# = 0 ] || usage_die "obs build takes no arguments"; cmd_obs_build ;;
    up) cmd_obs_up "$@" ;;
    down) cmd_obs_down "$@" ;;
    token) cmd_obs_token "$@" ;;
    dev-session) cmd_obs_dev_session "$@" ;;
    logs)
      obs_running || die "the OBS of $PROJECT is not running (rig.sh obs up)"
      compose --profile obs exec -T obs rig logs "$@"
      ;;
    exec)
      [ $# -ge 1 ] || usage_die "obs exec needs driver arguments (e.g. stats)"
      obs_running || die "the OBS of $PROJECT is not running (rig.sh obs up)"
      compose --profile obs exec -T obs rig "$@"
      ;;
    *) usage_die "unknown obs command: $sub (build | up | down | token | dev-session | logs | exec)" ;;
  esac
}

# shellcheck source=scripts/dev/rig-emu.sh
. "$REPO_ROOT/scripts/dev/rig-emu.sh"

case "$CMD" in
  up) cmd_up "$@" ;;
  down) cmd_down "$@" ;;
  status) [ $# = 0 ] || usage_die "status takes no arguments"; cmd_status ;;
  logs) cmd_logs "$@" ;;
  id) [ $# = 0 ] || usage_die "id takes no arguments"; cmd_id ;;
  name) [ $# = 0 ] || usage_die "name takes no arguments"; echo "$ID" ;;
  ports) [ $# = 0 ] || usage_die "ports takes no arguments"; cmd_ports ;;
  user) cmd_user "$@" ;;
  phone) cmd_phone "$@" ;;
  smoke) cmd_smoke "$@" ;;
  list) cmd_list "$@" ;;
  obs) cmd_obs "$@" ;;
  emu) cmd_emu "$@" ;;
  *) usage_die "unknown command: $CMD (see --help)" ;;
esac
