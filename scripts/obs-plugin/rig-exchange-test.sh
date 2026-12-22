#!/usr/bin/env bash
# SWIRL-223 part 2: end-to-end test of the plugin session exchange in a rig
# (scripts/dev/rig.sh: own ingest, fake phone and headless OBS; no `obs`,
# `stack` or test-user lock needed). The OBS plugin gets its session from
# the local rest-api (POST /api/obs-plugin/sessions with a plugin token of
# the rig user, `rig.sh obs up --exchange`), with NO dev connection file,
# and survives an ingest restart without an OBS restart. The OBS is looked
# at over obs-websocket by plugins/obs/docker/rig/exchange_check.py,
# which also parses the OBS log.
#
# Usage: scripts/obs-plugin/rig-exchange-test.sh [options]
#   --short       shorter waits for iterating (1 latency line instead of 3,
#                 a 10 s instead of a 30 s quiet window after the 401)
#   --keep        leave the rig up at the end (default: rig.sh down --purge,
#                 which also revokes the plugin token's instance)
#   --no-build    use the rig's images as they are (rig.sh up/obs up --no-build)
#   --dev         the same run with a dev session through the relay
#                 (`obs up --relay`; after the ingest restart a new one with
#                 `obs dev-session`): proves the harness with the plugin as
#                 it is. No exchange lines are expected, no step i
#   --self-test   only the log parsing and secret scan on canned lines
#   --api-check   only the rest-api pieces, no OBS: a token for the rig user,
#                 POST /api/obs-plugin/sessions with it (201), the ingest
#                 lookup of that session (200), revoke, POST again (401),
#                 lookup again (404). The token reaches curl only through a
#                 0600 header file (-H @file), never a command line
#   SWL_RIG_ID    the rig id (default: from the branch, as rig.sh does)
#   SWL_EXCHANGE_RESTART_BOUND_S  bound for step e [90]
#
# Checks (one line each, PASS or FAIL; after a failed b or e the rest is
# SKIP):
#   a  rig up, OBS up in exchange mode, a fake phone streaming the rig
#      user's key (a moving test picture; 10 x 32 s, after the restart
#      15 x 32 s, both longer than the test)
#   b  live without a dev connection: no dev-connection.json in the
#      container (mount and plugin config) and the ingest's dev sessions
#      file is `[]`; the OBS log has `plugin session received` and `plugin
#      client started` with the same session id; the source shows a moving
#      picture (exchange_check.py wait-live) and `rig stats`
#   c  latency before: the plugin's own end-to-end latency, the mean of the
#      `latency X ms` field of its 10 s source stats lines (the SWIRL-101
#      capture-to-display latency, what the A/V sync and latency checks
#      read) over the last 3 full lines of session A
#   d  `docker restart` of this rig's ingest container; the fake phone's
#      session dies with it (architecture §4.3), so its container is removed
#      and a new fake phone run starts once the ingest listens again
#   e  within SWL_EXCHANGE_RESTART_BOUND_S of the restart: the log shows the
#      connection lost, a NEW `plugin session received` (another id),
#      `plugin connection restarted with new credentials`, and the source is
#      live again; the OBS process is the same (pid, container start time)
#   f  latency after (session B, 3 full lines) within the tolerance of the
#      latency before: max(150 ms, 10 %). Both sessions get the same
#      budgets (phone 2000 ms, plugin 300 ms), so the expected change is
#      about 0 (measured: 2366 -> 2385 ms); 150 ms covers the jitter of a
#      10 s window, 10 % a slower clock re-anchor. A broken re-anchor or a
#      wrong budget is off by hundreds of ms
#   g  no session id in two `plugin client started` lines
#   h  secret hygiene (plan §8): no `swlp_`, no token, no session secret
#      (both sessions' secrets, looked up at the ingest route with the node
#      key, and their base64/hex spellings) and nothing secret-shaped in the
#      OBS log, OBS stdout, the OBS config dir with the scene collection and
#      /proc/<OBS pid>/environ (which may hold the token file's path, not
#      the token); also the container's own log and its environment
#      (docker inspect)
#   i  revocation: the token's instance is revoked (the dead token stays in
#      the file); within 60 s the log shows the connection lost and `plugin
#      token refused (401)`; then a quiet window: still exactly one 401, no
#      session received, no session request line. Rest-api side, plain
#      calls: the token gets 401, session B's lookup 404
# Exit 0 on PASS, 1 on FAIL, 2 on bad usage.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RIG="$REPO_ROOT/scripts/dev/rig.sh"
CHECK_PY="$REPO_ROOT/plugins/obs/docker/rig/exchange_check.py"
DOCKER="${DOCKER:-docker}"
API="${SWL_EXCHANGE_API_URL:-http://127.0.0.1:8080}"
RESTART_BOUND_S="${SWL_EXCHANGE_RESTART_BOUND_S:-90}"

log() { echo "[exchange-test] $*"; }
die() { echo "[exchange-test] FAIL: $*" >&2; exit 1; }

build=()
keep=0
short=0
mode=exchange
only=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build) build=(--no-build); shift ;;
    --keep) keep=1; shift ;;
    --short) short=1; shift ;;
    --dev) mode=dev; shift ;;
    --self-test) only=self-test; shift ;;
    --api-check) only=api-check; shift ;;
    -h|--help) sed -n '2,62p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 2 ;;
  esac
done
[[ "$RESTART_BOUND_S" =~ ^[1-9][0-9]*$ ]] || die "SWL_EXCHANGE_RESTART_BOUND_S must be a whole number of seconds"

if [ "$only" = self-test ]; then
  python3 -I "$CHECK_PY" self-test
  exit $?
fi

for tool in "$DOCKER" python3 curl ffmpeg; do
  command -v "$tool" >/dev/null || die "$tool not found"
done

# The rig id, as rig.sh derives it; exported so rig.sh uses the same one.
if [ -z "${SWL_RIG_ID:-}" ]; then
  branch="$(git -C "$REPO_ROOT" branch --show-current)"
  SWL_RIG_ID="$(sed -E 's/^(swirl-[0-9]+).*/\1/' <<<"$branch")"
fi
export SWL_RIG_ID
PROJECT="swl-rig-$SWL_RIG_ID"
PHONE="$PROJECT-exchange-phone"
RIG_DIR="${SWL_RIG_SECRETS_ROOT:-$REPO_ROOT/infra/docker/rig/.secrets}/$SWL_RIG_ID"
TOKEN_FILE="$RIG_DIR/obs/auth/plugin-token"
OUT="$RIG_DIR/exchange-test"

# The ingest's env file (the node key for the lookups), as rig.sh finds it.
ENV_FILE="${SWL_INGEST_ENV_FILE:-$REPO_ROOT/infra/docker/ingest/.env.local}"
if [ ! -f "$ENV_FILE" ]; then
  main="$(git -C "$REPO_ROOT" worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')"
  [ -z "$main" ] || ENV_FILE="$main/infra/docker/ingest/.env.local"
fi

mkdir -p "$OUT"
chmod 0700 "${SWL_RIG_SECRETS_ROOT:-$REPO_ROOT/infra/docker/rig/.secrets}" "$RIG_DIR" "$OUT"
SECRETS="$OUT/secrets.txt" # session secrets for the hygiene scan, 0600
HDR="$OUT/auth-header"     # the Authorization header for curl, 0600
BODY="$OUT/answer.json"    # a session answer (holds a secret), 0600
rm -f -- "$SECRETS" "$HDR" "$BODY"

# --- rest-api helpers (the token never on a command line) --------------------------

# auth_header: $HDR from the token file.
auth_header() {
  [ -f "$TOKEN_FILE" ] || die "no token file $TOKEN_FILE"
  (umask 077 && { printf 'Authorization: Bearer '; tr -d '\n' <"$TOKEN_FILE"; printf '\n'; } >"$HDR")
}

# post_session: POST /api/obs-plugin/sessions with the token; prints the
# HTTP status. The answer (with its secret) is in $BODY until rm.
post_session() {
  auth_header
  local code
  code="$(umask 077 && curl -s -o "$BODY" -w '%{http_code}' --max-time 10 -X POST -H @"$HDR" \
    -H 'Content-Type: application/json' --data '{}' "$API/api/obs-plugin/sessions" || true)"
  rm -f -- "$HDR"
  echo "${code:-000}"
}

# answer_summary: the session answer without its secret.
answer_summary() {
  python3 -I - "$BODY" <<'PY'
import json, sys

try:
    b = json.load(open(sys.argv[1]))
except (OSError, ValueError):
    print("no JSON answer")
    sys.exit(0)
if not isinstance(b, dict):
    print("not a JSON object")
    sys.exit(0)
sec = b.get("session_secret")
print("session {} ({} secret: {} characters, not shown), ingest {}, latency {} ms, expires in {} s, "
      "protocol {}, instance {}".format(
          b.get("session_id"), "with a" if isinstance(sec, str) else "WITHOUT a",
          len(sec) if isinstance(sec, str) else 0, b.get("ingest"), b.get("latency_ms"), b.get("expires_in"),
          b.get("protocol_version"), (b.get("instance") or {}).get("id")))
PY
}

# lookup_code <session id>: the HTTP status of the ingest route's lookup
# (node key in a header, read by python from the env file).
lookup_code() {
  python3 -I - "$1" "$ENV_FILE" "$API" <<'PY'
import sys, urllib.error, urllib.request

sid, env_file, api = sys.argv[1:4]
key = None
for line in open(env_file):
    if line.startswith("SWL_NODE_API_KEY="):
        key = line.split("=", 1)[1].strip().strip('"').strip("'")
if not key:
    print("no-key")
    sys.exit(0)
req = urllib.request.Request(f"{api}/api/ingest-nodes/plugin-sessions/{sid}", headers={"Authorization": f"Bearer {key}"})
try:
    with urllib.request.urlopen(req, timeout=5) as r:
        print(r.status)
except urllib.error.HTTPError as e:
    print(e.code)
except OSError:
    print("000")
PY
}

if [ "$only" = api-check ]; then
  fail=0
  "$RIG" user >/dev/null
  "$RIG" obs token create
  code="$(post_session)"
  sid="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("session_id",""))' "$BODY" 2>/dev/null || true)"
  if [ "$code" = 201 ]; then log "PASS: POST /api/obs-plugin/sessions with the new token: 201, $(answer_summary)"; else log "FAIL: POST with the new token: $code, want 201"; fail=1; fi
  rm -f -- "$BODY"
  if [[ "$sid" =~ ^[0-9a-f]{16}$ ]]; then
    c="$(lookup_code "$sid")"
    if [ "$c" = 200 ]; then log "PASS: the ingest route finds session $sid: 200"; else log "FAIL: ingest lookup of $sid: $c, want 200"; fail=1; fi
  fi
  "$RIG" obs token revoke --keep-file
  code="$(post_session)"
  rm -f -- "$BODY"
  if [ "$code" = 401 ]; then log "PASS: POST with the revoked token: 401"; else log "FAIL: POST with the revoked token: $code, want 401"; fail=1; fi
  if [[ "$sid" =~ ^[0-9a-f]{16}$ ]]; then
    c="$(lookup_code "$sid")"
    if [ "$c" = 404 ]; then log "PASS: the ingest route answers 404 for session $sid after the revoke"; else log "FAIL: ingest lookup of $sid after the revoke: $c, want 404"; fail=1; fi
  fi
  "$RIG" obs token revoke # deletes the dead token's file
  rm -f -- "$HDR" "$BODY"
  [ "$fail" = 0 ] && { log "api-check PASS"; exit 0; }
  log "api-check FAIL"
  exit 1
fi

# --- the full run ------------------------------------------------------------------

if [ "$short" = 1 ]; then LAT_N=1; QUIET_S=10; else LAT_N=3; QUIET_S=30; fi
TOL_MS=150
TOL_PCT=10

results=()
failed=0
pass() { results+=("PASS $1: $2"); log "PASS $1: $2"; }
fail() { results+=("FAIL $1: $2"); log "FAIL $1: $2"; failed=1; }
skip_rest() { # skip_rest <steps...>
  local s
  for s in "$@"; do results+=("SKIP $s"); log "SKIP $s (after a failed step)"; done
}

phone_pid=""
obs_cid=""
cleanup() {
  "$DOCKER" rm -f "$PHONE" >/dev/null 2>&1 || true
  [ -z "$phone_pid" ] || wait "$phone_pid" 2>/dev/null || true
  rm -f -- "$SECRETS" "$HDR" "$BODY"
  if [ "$keep" = 1 ]; then
    log "--keep: the rig $PROJECT stays up (OBS, ingest; the plugin token instance unless step i revoked it); $RIG down --purge when done"
  else
    "$RIG" down --purge >/dev/null 2>&1 && log "rig $PROJECT down and purged (plugin token revoked)" ||
      log "WARNING: $RIG down --purge failed; run it by hand"
  fi
}
trap cleanup EXIT

summary() {
  log "--- summary ($mode mode$([ "$short" = 1 ] && echo ', short'))"
  local r
  for r in "${results[@]}"; do log "$r"; done
  if [ "$failed" = 0 ]; then log "PASS"; exit 0; fi
  log "FAIL (logs: $OUT)"
  exit 1
}

# --- fixture: a moving picture and a steady tone, 32 s (the outage test's) ---------
FIX="${XDG_CACHE_HOME:-$HOME/.cache}/swl-av-sync/outage-fixture-1920x1080-32s"
if [ ! -f "$FIX/sync.h264" ] || [ ! -f "$FIX/sync.aac" ]; then
  log "making the fixture: $FIX"
  mkdir -p "$FIX"
  ffmpeg -hide_banner -loglevel error -y -f lavfi -i "testsrc2=size=1920x1080:rate=30,format=yuv420p" \
    -frames:v 960 -c:v libx264 -preset veryfast -profile:v high -crf 23 -maxrate 6M -bufsize 6M \
    -g 30 -keyint_min 30 -sc_threshold 0 -bf 0 -x264-params "repeat-headers=1:aud=0:open-gop=0" \
    -f h264 "$FIX/sync.h264.tmp"
  ffmpeg -hide_banner -loglevel error -y -f lavfi -i "sine=frequency=440:sample_rate=48000" \
    -af "volume=0.25,atrim=start_sample=1024,asetpts=N/SR/TB" -ac 2 \
    -c:a aac -profile:a aac_low -b:a 160k -frames:a 1500 -f adts "$FIX/sync.aac.tmp"
  mv "$FIX/sync.h264.tmp" "$FIX/sync.h264"
  mv "$FIX/sync.aac.tmp" "$FIX/sync.aac"
fi

now() { date +%s.%N; }
since() { awk -v t0="$1" -v n="$(now)" 'BEGIN { printf "%.1f", n - t0 }'; }

# start_phone <log> <loops>: a fake phone run in the background (sets
# phone_pid); returns once it has its session.
start_phone() {
  "$DOCKER" rm -f "$PHONE" >/dev/null 2>&1 || true
  SWL_RIG_PHONE_NAME="$PHONE" SWL_RIG_FIXTURE_DIR="$FIX" "$RIG" phone --loop "$2" >"$1" 2>&1 &
  phone_pid=$!
  local i
  for i in $(seq 1 120); do
    grep -q '^session [0-9a-f]* (protocol' "$1" && return 0
    kill -0 "$phone_pid" 2>/dev/null || { sed 's/^/  phone: /' "$1" >&2; return 1; }
    sleep 0.25
  done
  return 1
}
stop_phone() {
  "$DOCKER" rm -f "$PHONE" >/dev/null 2>&1 || true
  [ -z "$phone_pid" ] || wait "$phone_pid" 2>/dev/null || true
  phone_pid=""
}
phone_session() { sed -n 's/^session \([0-9a-f]*\) (protocol.*/\1/p' "$1" | head -n 1; }

# obs_log: the OBS log (redacted by the driver) into $OUT/obs.log; prints
# its line count.
obs_log() {
  "$DOCKER" exec "$obs_cid" rig logs >"$OUT/obs.log" 2>/dev/null || true
  wc -l <"$OUT/obs.log" | tr -d ' '
}
# analyse <kind> [args...]: exchange_check.py analyse on the current log;
# its output in $ANALYSIS, returns its status.
ANALYSIS=""
analyse() {
  local kind="$1" rc=0
  shift
  local dev=()
  [ "$mode" = exchange ] || dev=(--dev)
  obs_log >/dev/null
  ANALYSIS="$(python3 -I "$CHECK_PY" analyse "$kind" --log "$OUT/obs.log" ${dev[@]+"${dev[@]}"} "$@")" || rc=$?
  return "$rc"
}
analysis_msg() { sed -n '1s/^\(ok\|FAIL\): //p' <<<"$ANALYSIS"; }
analysis_val() { sed -n "s/^$1=//p" <<<"$ANALYSIS"; }
# poll <seconds> <kind> [args...]: analyse until it holds or time runs out.
poll() {
  local bound="$1" t0
  shift
  t0="$(now)"
  while true; do
    analyse "$@" && return 0
    awk -v t0="$t0" -v n="$(now)" -v b="$bound" 'BEGIN { exit !(n - t0 > b) }' && return 1
    sleep 2
  done
}
in_obs() { "$DOCKER" exec "$obs_cid" "$@"; }
obs_identity() {
  printf '%s pid %s' "$("$DOCKER" inspect --format '{{.State.StartedAt}}' "$obs_cid")" \
    "$(in_obs cat /tmp/swirl-rig/obs.pid 2>/dev/null || echo '?')"
}
lookup_secret() { # lookup_secret <session id>
  python3 -I "$CHECK_PY" lookup-secret --session "$1" --env-file "$ENV_FILE" --api "$API" --out "$SECRETS" |
    sed 's/^/[exchange-test]   /'
}

# --- a: rig, OBS, fake phone ---------------------------------------------------------
t_start="$(now)"
up_mode=--exchange
[ "$mode" = exchange ] || up_mode=--relay
log "rig $PROJECT: up"
"$RIG" up "${build[@]}"
"$RIG" user >/dev/null
log "rig $PROJECT: OBS up ($up_mode)"
t_obs="$(now)"
"$RIG" obs up "${build[@]}" "$up_mode"
obs_cid="$("$DOCKER" ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=obs")"
[ -n "$obs_cid" ] || die "no OBS container in $PROJECT"
ingest_cid="$("$RIG" id)"
if ! setup_out="$(in_obs python3 /opt/swirl-rig/exchange_check.py setup 2>&1)"; then
  sed 's/^/[exchange-test]   /' <<<"$setup_out"
  fail a "the scene with the StreamWizard source could not be made"
  skip_rest b c d e f g h i
  summary
fi
sed 's/^/[exchange-test]   /' <<<"$setup_out"
obs_before="$(obs_identity)"
if start_phone "$OUT/phone-1.log" 10; then
  pass a "rig up, OBS up in $mode mode ($up_mode), fake phone streaming (session $(phone_session "$OUT/phone-1.log"), 10 x 32 s)"
else
  fail a "the fake phone got no session"
  skip_rest b c d e f g h i
  summary
fi

# --- b: live without a dev connection ----------------------------------------------
devconn="$(in_obs sh -c 'for f in /run/swirl/dev-connection.json "$HOME/.config/obs-studio/plugin_config/streamwizard-live/dev-connection.json"; do [ -e "$f" ] && echo "$f"; done; true' | tr '\n' ' ')"
sessions_file="$(tr -d ' \n' <"$RIG_DIR/ingest/plugin-sessions.json")"
b_fail=""
if [ "$mode" = exchange ]; then
  [ -z "$devconn" ] || b_fail="a dev connection file exists in the container: $devconn"
  [ "$sessions_file" = "[]" ] || b_fail="${b_fail:+$b_fail; }the ingest's dev sessions file is not []"
  in_obs sh -c 'test -f "$SWL_PLUGIN_TOKEN_FILE" && test -n "$SWL_API_URL"' ||
    b_fail="${b_fail:+$b_fail; }SWL_PLUGIN_TOKEN_FILE / SWL_API_URL not set or the token file not mounted"
fi
first_ok=0
if [ -z "$b_fail" ]; then
  if poll 60 first; then first_ok=1; else b_fail="$(analysis_msg)"; fi
fi
if [ "$first_ok" = 1 ]; then
  sid_a="$(analysis_val session)"
  live_out="$(in_obs python3 /opt/swirl-rig/exchange_check.py wait-live --timeout 60 2>&1)" ||
    b_fail="the source did not go live: $(tail -n 1 <<<"$live_out")"
fi
if [ -z "$b_fail" ]; then
  stats="$(in_obs rig stats 2>&1 | tail -n 1 | sed 's/^\[rig\] //')"
  if [ "$mode" = exchange ]; then
    how="live without a dev connection (none in the container, dev sessions file []): session $sid_a received and started"
  else
    how="dev mode, live through the relay with the dev connection (${devconn% }): session $sid_a started"
  fi
  pass b "$how, $(sed -n 's/^\[rig\] ok: //p' <<<"$live_out"), $(since "$t_obs") s after obs up began; $stats"
else
  fail b "$b_fail"
  skip_rest c d e f g h i
  summary
fi
if [ "$mode" = exchange ]; then
  lookup_secret "$sid_a" || true
else
  python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["secret"])' \
    "$RIG_DIR/obs/conn/dev-connection.json" >>"$SECRETS" 2>/dev/null || true
  chmod 0600 "$SECRETS" 2>/dev/null || true
fi

# --- c: latency before -------------------------------------------------------------
if poll $((LAT_N * 10 + 30)) latency --session "$sid_a" --n "$LAT_N"; then
  lat_before="$(analysis_val latency_ms)"
  pass c "$(analysis_msg)"
else
  lat_before=""
  fail c "$(analysis_msg)"
fi

# --- d: ingest restart, a new fake phone run ----------------------------------------
mark="$(obs_log)"
listening_before="$("$RIG" logs 2>&1 | grep -c 'plugin connections listening' || true)"
log "docker restart of the ingest $ingest_cid (log mark: line $mark)"
"$DOCKER" restart "$ingest_cid" >/dev/null
t_restart="$(now)"
d_ok=0
for _ in $(seq 1 60); do
  n="$("$RIG" logs 2>&1 | grep -c 'plugin connections listening' || true)"
  [ "$n" -gt "$listening_before" ] && { d_ok=1; break; }
  sleep 0.5
done
stop_phone
if [ "$d_ok" = 1 ] && start_phone "$OUT/phone-2.log" 15; then
  pass d "ingest restarted (listening again after $(since "$t_restart") s), old fake phone removed, new one streaming (session $(phone_session "$OUT/phone-2.log"), 15 x 32 s)"
else
  fail d "the ingest did not listen again, or the new fake phone got no session"
  skip_rest e f g h i
  summary
fi
if [ "$mode" = dev ]; then
  "$RIG" obs dev-session | sed 's/^/[exchange-test]   /'
  python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["secret"])' \
    "$RIG_DIR/obs/conn/dev-connection.json" >>"$SECRETS" 2>/dev/null || true
fi

# --- e: new session, live again, same OBS -----------------------------------------
e_fail=""
if poll "$RESTART_BOUND_S" restart --from-line "$mark" --session "$sid_a"; then
  sid_b="$(analysis_val session)"
  t_session="$(since "$t_restart")"
  left="$(awk -v t0="$t_restart" -v n="$(now)" -v b="$RESTART_BOUND_S" 'BEGIN { s = b - (n - t0); print (s > 1) ? int(s) : 1 }')"
  live_out="$(in_obs python3 /opt/swirl-rig/exchange_check.py wait-live --timeout "$left" 2>&1)" ||
    e_fail="new session $sid_b, but the source was not live again within ${RESTART_BOUND_S} s: $(tail -n 1 <<<"$live_out")"
  t_live="$(since "$t_restart")"
else
  e_fail="$(analysis_msg) (within ${RESTART_BOUND_S} s of the restart)"
fi
obs_after="$(obs_identity)"
if [ -z "$e_fail" ] && [ "$obs_after" != "$obs_before" ]; then
  e_fail="the OBS restarted ($obs_before -> $obs_after)"
fi
if [ -z "$e_fail" ]; then
  pass e "$(analysis_msg); new session after ${t_session} s, live again after ${t_live} s (bound ${RESTART_BOUND_S} s); same OBS process ($obs_after)"
else
  fail e "$e_fail"
  skip_rest f g h i
  summary
fi
[ "$mode" != exchange ] || lookup_secret "$sid_b" || true

# --- f: latency after ---------------------------------------------------------------
if poll $((LAT_N * 10 + 30)) latency --session "$sid_b" --n "$LAT_N"; then
  lat_after="$(analysis_val latency_ms)"
  if [ -n "$lat_before" ] &&
    awk -v a="$lat_before" -v b="$lat_after" -v t="$TOL_MS" -v p="$TOL_PCT" \
      'BEGIN { d = b - a; if (d < 0) d = -d; tol = a * p / 100; if (tol < t) tol = t; exit !(d <= tol) }'; then
    pass f "latency after ${lat_after} ms vs before ${lat_before} ms (tolerance max(${TOL_MS} ms, ${TOL_PCT} %)); $(analysis_msg)"
  else
    fail f "latency after ${lat_after} ms vs before ${lat_before:-?} ms: outside max(${TOL_MS} ms, ${TOL_PCT} %)"
  fi
else
  fail f "$(analysis_msg)"
fi

# --- g: no session reused ----------------------------------------------------------
if analyse unique; then pass g "$(analysis_msg)"; else fail g "$(analysis_msg)"; fi

# --- h: secret hygiene --------------------------------------------------------------
touch "$SECRETS"
chmod 0600 "$SECRETS"
nsec="$(grep -c . "$SECRETS" || true)"
skipcfg=()
[ "$mode" = exchange ] || skipcfg=(--skip-config)
h_fail=""
hyg="$("$DOCKER" exec -i "$obs_cid" python3 /opt/swirl-rig/exchange_check.py hygiene ${skipcfg[@]+"${skipcfg[@]}"} <"$SECRETS" 2>&1)" ||
  h_fail="$(grep -E 'HIT|FAIL' <<<"$hyg" | sed 's/^\[rig\] //' | tr '\n' ';')"
sed 's/^/[exchange-test]   /' <<<"$hyg"
# The container's own log and its environment (docker inspect), on the host.
host_scan="$(
  {
    "$DOCKER" logs "$obs_cid" 2>&1 | sed 's/^/log: /'
    "$DOCKER" inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$obs_cid" | sed 's/^/env: /'
  } | python3 -I "$CHECK_PY" scan --secrets "$SECRETS" --label "container log / docker inspect env" 2>&1
)" || h_fail="${h_fail:+$h_fail }$(tr '\n' ';' <<<"$host_scan")"
log "  $host_scan"
if [ -z "$h_fail" ]; then
  pass h "no secret in the OBS log, stdout, $([ "$mode" = exchange ] && echo 'config dir and scene collection, ' || echo '(dev mode: not the config dir), ')OBS environment, container log and env ($nsec session secret(s) checked literally, plus the token)"
else
  fail h "$h_fail"
fi

# --- i: revocation -------------------------------------------------------------------
if [ "$mode" = exchange ]; then
  mark="$(obs_log)"
  t_rev="$(now)"
  "$RIG" obs token revoke --keep-file | sed 's/^/[exchange-test]   /'
  if poll 60 revoked --from-line "$mark"; then
    t_401="$(since "$t_rev")"
    log "token refused $t_401 s after the revoke; a ${QUIET_S} s quiet window"
    sleep "$QUIET_S"
    if analyse revoked --from-line "$mark"; then
      code="$(post_session)"
      rm -f -- "$BODY"
      lk="$(lookup_code "$sid_b")"
      if [ "$code" = 401 ] && [ "$lk" = 404 ]; then
        pass i "$(analysis_msg) ($t_401 s after the revoke, quiet for ${QUIET_S} s after it; OBS-log evidence); rest-api: the token gets 401, session $sid_b's lookup 404"
      else
        fail i "the plugin side holds, but the rest-api gives the token $code (want 401) and session $sid_b's lookup $lk (want 404)"
      fi
    else
      fail i "$(analysis_msg) (in the ${QUIET_S} s after the 401)"
    fi
  else
    fail i "$(analysis_msg) (within 60 s of the revoke)"
  fi
else
  results+=("SKIP i (dev mode: no token)")
  log "SKIP i (dev mode: no token)"
fi

stop_phone
log "total $(since "$t_start") s"
summary
