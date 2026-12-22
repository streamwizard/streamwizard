#!/usr/bin/env bash
# SWIRL-26: the local plugin test stack, its own Docker Compose project
# (swl-plugin-test, infra/docker/plugin-test/docker-compose.yml) with one ingest:
# UDP 7001 for plugin connections, UDP 7100 for a phone/emulator, UDP 9100
# for the SRT output (an OBS Media Source next to the plugin source, for
# the SWIRL-27 A/V sync comparison). 7001 and 9100 are published on the
# host's 127.0.0.1 only (SWIRL-134). The regular local ingest
# (swl-ingest-local, UDP 7000/9000) is never touched.
#
# Usage: scripts/obs-plugin/plugin-test-stack.sh <command>
#   up        build the image (swl-ingest:plugin-test) and start the stack
#   down      stop and remove this project's containers
#   status    the project's containers and its last plugin log lines
#   logs      the ingest log (docker compose logs)
#   id        the ingest container's id
#   session   a fresh one-shot dev plugin session: random 64-bit id and
#             32-byte secret; output_keys = the active output keys of the
#             local user SWL_PLUGIN_TEST_USER (read-only select on the local
#             Supabase DB). Writes
#               infra/docker/plugin-test/.secrets/plugin-sessions.json (0600; the
#                 ingest's SWL_PLUGIN_DEV_SESSIONS, mounted read-only)
#               infra/docker/plugin-test/.secrets/output-keys.txt (0600; for the
#                 test harness)
#               <portable OBS config>/plugin_config/streamwizard-live/
#                 dev-connection.json (ingest 127.0.0.1:7001)
#             both with the same latency_ms (the connection's latency
#             budget, SWIRL-133); the ingest's file also gets created_at
#             (now, UTC). A secret is one-shot (§4.3): every OBS run, and
#             every ingest restart, needs a new session. The running
#             ingest picks the new entry up by itself when the plugin
#             sends (SWIRL-172), so nothing is restarted: a running OBS
#             whose connection was lost starts a client on it within
#             about 10 s. The ingest only takes entries created after it
#             started, so run this after `up` (an older entry is refused).
#
#   SWL_INGEST_ENV_FILE    file with SWL_NODE_API_KEY, read only (default: the
#                          main checkout's infra/docker/ingest/.env.local)
#   SWL_PLUGIN_TEST_USER   local user name (default swirl46-a@local.test)
#   SWL_SUPABASE_DB        DB container (default supabase_db_streamwizard)
#   SWL_PLUGIN_INGEST      ingest address written for the plugin
#                          (default 127.0.0.1:7001)
#   SWL_PLUGIN_SESSION_LATENCY_MS
#                          latency budget of the session, 100..2000
#                          (default 300), written into both files; the
#                          ingest's SWL_PLUGIN_LATENCY_MS is only the
#                          fallback for credentials without one
#
# SRT input (SWIRL-165), off unless asked: SWL_PLUGIN_TEST_SRT_INPUT=1 on
# `up` (and on `session`, which may recreate the ingest) adds docker-compose.srt-input.yml: UDP 8888 for SRT
# senders (ffmpeg, IRL Pro, Larix), authorized at a local rest-api
# stand-in (scripts/obs-plugin/control-standin.py, started by the caller),
# which is then the ingest's rest-api (no phone sessions in this mode).
# Every `up` generates a new node key and stream key into
# infra/docker/plugin-test/.secrets/ (0600, git-ignored):
#   srt-control.txt   line 1 the node key, line 2 the stream key (the
#                     stand-in's --secrets-file; the sender's streamid)
#   srt-input.env     SWL_NODE_API_KEY for the container
#   SWL_SRT_INPUT_PUBLISH_IP     host address 8888 is published on (default
#                                127.0.0.1; the PC's LAN address for a phone)
#   SWL_SRT_INPUT_PORT           host UDP port (default 8888)
#   SWL_SRT_INGRESS_LATENCY_MS   the SRT input's receive latency (default 4000)
#   SWL_SRT_PLUGIN_HOLD_MS       the SRT plugin feed's hold (default 100)
#   SWL_PLUGIN_TEST_CONTROL_URL  the stand-in as the container sees it
#                                (default http://host.docker.internal:8787)
# Without SWL_PLUGIN_TEST_SRT_INPUT the stack behaves as before.
#
# Packet trace (SWIRL-194), off unless asked: SWL_PLUGIN_TEST_TRACE_DIR=<host
# dir> (it must exist and belong to you; set it for every command of the
# run, `down` included) adds docker-compose.trace.yml: the ingest writes its
# packet trace (SWL_TRACE_DIR, the frame lines scripts/trace/join-frames.py
# joins) into that directory through a bind mount. Without it the stack
# behaves as before.
#
# Never prints a secret or an output key.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/infra/docker/plugin-test/docker-compose.yml"
SECRETS="$REPO_ROOT/infra/docker/plugin-test/.secrets"
USER_NAME="${SWL_PLUGIN_TEST_USER:-swirl46-a@local.test}"
DB="${SWL_SUPABASE_DB:-supabase_db_streamwizard}"
PLUGIN_INGEST="${SWL_PLUGIN_INGEST:-127.0.0.1:7001}"
SESSION_LATENCY_MS="${SWL_PLUGIN_SESSION_LATENCY_MS:-300}"

log() { echo "[plugin-stack] $*"; }
die() {
  echo "[plugin-stack] FAIL: $*" >&2
  exit 1
}

# The regular ingest's env file: this checkout's, else the main worktree's.
if [ -z "${SWL_INGEST_ENV_FILE:-}" ]; then
  SWL_INGEST_ENV_FILE="$REPO_ROOT/infra/docker/ingest/.env.local"
  if [ ! -f "$SWL_INGEST_ENV_FILE" ]; then
    main="$(git -C "$REPO_ROOT" worktree list --porcelain | sed -n '1s/^worktree //p')"
    SWL_INGEST_ENV_FILE="$main/infra/docker/ingest/.env.local"
  fi
fi
export SWL_INGEST_ENV_FILE SWL_UID="$(id -u)" SWL_GID="$(id -g)"

SRT_INPUT="${SWL_PLUGIN_TEST_SRT_INPUT:-0}"
TRACE_DIR="${SWL_PLUGIN_TEST_TRACE_DIR:-}"
if [ -n "$TRACE_DIR" ]; then
  [ -d "$TRACE_DIR" ] && [ -O "$TRACE_DIR" ] || die "SWL_PLUGIN_TEST_TRACE_DIR is not a directory of yours: $TRACE_DIR"
  TRACE_DIR="$(cd "$TRACE_DIR" && pwd)"
  export SWL_PLUGIN_TEST_TRACE_DIR="$TRACE_DIR"
fi
compose() {
  local files=(-f "$COMPOSE_FILE")
  [ "$SRT_INPUT" = 1 ] && files+=(-f "$REPO_ROOT/infra/docker/plugin-test/docker-compose.srt-input.yml")
  [ -n "$TRACE_DIR" ] && files+=(-f "$REPO_ROOT/infra/docker/plugin-test/docker-compose.trace.yml")
  docker compose "${files[@]}" "$@"
}

running() { [ -n "$(compose ps -q --status running ingest 2>/dev/null)" ]; }

ensure_secrets_dir() {
  mkdir -p "$SECRETS"
  chmod 0700 "$SECRETS"
  # The ingest refuses a sessions file others can read; without one it
  # starts with no plugin sessions.
  if [ ! -f "$SECRETS/plugin-sessions.json" ]; then
    (umask 077 && echo '[]' >"$SECRETS/plugin-sessions.json")
  fi
}

# A fresh control secret and stream key for this run (SRT input only).
gen_srt_input_secrets() {
  [ "$SRT_INPUT" = 1 ] || return 0
  python3 -I - "$SECRETS" <<'PY'
import base64, os, sys

d = sys.argv[1]
secret = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")
key = "live_" + base64.urlsafe_b64encode(os.urandom(24)).decode().rstrip("=")

def write(name, text):
    path = os.path.join(d, name)
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)

write("srt-control.txt", secret + "\n" + key + "\n")
write("srt-input.env", "SWL_NODE_API_KEY=" + secret + "\n")
PY
  log "SRT input on: new node key and stream key in $SECRETS (srt-control.txt, srt-input.env)"
}

cmd_up() {
  [ -f "$SWL_INGEST_ENV_FILE" ] || die "no env file $SWL_INGEST_ENV_FILE (set SWL_INGEST_ENV_FILE)"
  ensure_secrets_dir
  gen_srt_input_secrets
  log "building swl-ingest:plugin-test and starting project swl-plugin-test (UDP 7001, 7100, SRT 9100$([ "$SRT_INPUT" = 1 ] && echo ", SRT input ${SWL_SRT_INPUT_PUBLISH_IP:-127.0.0.1}:${SWL_SRT_INPUT_PORT:-8888}")$([ -n "$TRACE_DIR" ] && echo ", packet trace -> $TRACE_DIR"))"
  compose up -d --build ingest
  wait_listening
}

wait_listening() {
  local id
  id="$(compose ps -q ingest)"
  for _ in $(seq 1 60); do
    # not `docker logs | grep -q`: with pipefail, grep quitting early SIGPIPEs a long log into a false "not up"
    if grep -q "plugin connections listening" <(docker logs "$id" 2>&1); then
      docker logs "$id" 2>&1 | grep -E "plugin dev sessions loaded|plugin connections listening" | tail -n 2 |
        sed 's/\x1b\[[0-9;]*m//g; s/^/[plugin-stack] ingest: /'
      return 0
    fi
    sleep 0.5
  done
  docker logs "$id" 2>&1 | tail -n 20
  die "the ingest did not come up"
}

cmd_down() {
  compose down
}

cmd_status() {
  compose ps
  if running; then
    compose logs --no-color ingest 2>&1 | grep -E "plugin" | tail -n 10
  fi
}

cmd_id() {
  compose ps -q ingest
}

cmd_logs() {
  compose logs --no-color "$@" ingest
}

# Active output keys of the user as a JSON array, read-only. Never printed.
output_keys_json() {
  docker exec -i "$DB" psql -U postgres -d postgres -X -q -At -v ON_ERROR_STOP=1 -v user="$USER_NAME" -f - <<'SQL'
begin read only;
select coalesce(json_agg(o.output_key order by o.created_at), '[]'::json)
  from public.ingest_output_keys o
  join public.ingest_stream_keys s on s.id = o.key_id
  join public.users u on u.id = o.user_id
 where u.name = :'user' and o.is_active and s.is_active;
commit;
SQL
}

cmd_session() {
  case "$SESSION_LATENCY_MS" in
    '' | *[!0-9]*) die "SWL_PLUGIN_SESSION_LATENCY_MS must be a number of ms (100..2000)" ;;
  esac
  [ "$SESSION_LATENCY_MS" -ge 100 ] && [ "$SESSION_LATENCY_MS" -le 2000 ] ||
    die "SWL_PLUGIN_SESSION_LATENCY_MS must be 100..2000"
  ensure_secrets_dir
  # shellcheck source=scripts/obs-plugin/windows-common.sh
  SWL_LOG_TAG=plugin-stack . "$REPO_ROOT/scripts/obs-plugin/windows-common.sh"
  local plugin_dir="$PORTABLE_CONFIG/plugin_config/$MODULE"
  [ -d "$PORTABLE_CONFIG" ] || die "no portable OBS config at $PORTABLE_CONFIG (windows-portable-obs.sh setup)"
  mkdir -p "$plugin_dir"
  local keys
  keys="$(output_keys_json)" || die "cannot read the output keys from $DB"
  # Keys go to the helper on stdin, never on a command line or the terminal.
  # The helper (shared with scripts/dev/rig.sh obs up) writes the three files.
  printf '%s' "$keys" | python3 -I "$REPO_ROOT/scripts/obs-plugin/dev-plugin-session.py" \
    --sessions-file "$SECRETS/plugin-sessions.json" --keys-file "$SECRETS/output-keys.txt" \
    --dev-connection "$plugin_dir/dev-connection.json" --ingest "$PLUGIN_INGEST" \
    --latency-ms "$SESSION_LATENCY_MS" --tag plugin-stack
  log "dev connection: $(swl_winpath "$plugin_dir/dev-connection.json")"
  if running; then
    log "the running ingest picks the session up when the plugin sends (no restart)"
  else
    log "WARNING: this project's ingest is not running; an ingest started later refuses this" \
      "session (created before it started): run up, then session again"
  fi
}

case "${1:-}" in
  up) cmd_up ;;
  down) cmd_down ;;
  status) cmd_status ;;
  logs) shift; cmd_logs "$@" ;;
  session) cmd_session ;;
  id) cmd_id ;;
  -h | --help | "") sed -n '2,74p' "$0"; [ -n "${1:-}" ] ;;
  *) echo "unknown command: $1" >&2; exit 2 ;;
esac
