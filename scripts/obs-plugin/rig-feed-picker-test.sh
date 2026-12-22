#!/usr/bin/env bash
# Stale (SWIRL-410): feeds are named after the ingest key now, not "OBS output"; ingest_output_keys.label is gone. Rigs are unused, not fixed.
# SWIRL-230 (and the real-OBS check of SWIRL-229): the source's picked feed
# survives an OBS restart and a scene collection export/import, in a rig
# (scripts/dev/rig.sh: own ingest, fake phone, headless OBS in exchange
# mode; no `obs`, `stack` or test-user lock). The OBS is driven over
# obs-websocket by plugins/obs/docker/rig/feed_check.py; the rig user's
# feeds (ingest_output_keys) are changed by scripts/obs-plugin/rig-feed-db.py.
#
# It starts its OWN rest-api (a checkout with GET /api/obs-plugin/feeds,
# SWIRL-227) on a free port with the local env file, points the rig at it
# (SWL_RIG_REST_API_URL) and stops it at the end; the shared one is not
# touched. Step 4 stops and starts it.
#
# Usage: scripts/obs-plugin/rig-feed-picker-test.sh [--keep] [--no-build]
#   --keep        leave the rig up (default: rig.sh down --purge)
#   --no-build    rig.sh up / obs up --no-build
#   SWL_FEED_RESTAPI_DIR  rest-api checkout with the feeds route
#                 [<main>]
#   SWL_FEED_RESTAPI_ENV  its env file [$SWL_RESTAPI_DIR or
#                 <main>, apps/rest-api/.env.swirl-local]
#   SWL_RIG_ID    the rig id (default: from the branch)
#
# Steps (PASS/FAIL each; after a FAIL the run stops):
#   1  rig, OBS --exchange, fake phone; the feeds route with the rig's
#      plugin token lists feed A (the phone's output key) and feed B
#   2  source A (feed_id A, no output key) shows a moving picture; its
#      feed_id list has A and B by name; source B (feed_id B) is added
#   3  OBS restart keeping its config: feed_id A and B kept, A live again
#   4  OBS restart with the rest-api down: feed_id A kept, the list holds A
#      as "Saved feed (list not loaded)", log `feed list not loaded`; with
#      the rest-api back, A is live again
#   5  the scene collection file holds feed id A and no output key, stream
#      key, plugin token or session secret (nothing secret-shaped); a copy
#      imported as a new collection keeps feed_id A and A is live
#   6  feed A renamed: still live, the list shows the new name; feed B
#      deactivated: source B goes `unknown key`, keeps feed_id B, the list
#      holds it as "Saved feed (not found on this account)"
#   7  SWIRL-229 states: no feeds (A deactivated too: `0 feeds`, A saved
#      "not found"), not logged in (token revoked: A "list not loaded", log
#      401); "could not be loaded" is step 4. The info line itself
#      (OBS_TEXT_INFO) is not readable over obs-websocket: the list items
#      and the log lines stand for it
# Exit 0 on PASS, 1 on FAIL, 2 on bad usage.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RIG="$REPO_ROOT/scripts/dev/rig.sh"
DB="$REPO_ROOT/scripts/obs-plugin/rig-feed-db.py"
XCHECK="$REPO_ROOT/plugins/obs/docker/rig/exchange_check.py"
DOCKER="${DOCKER:-docker}"

log() { echo "[feed-test] $*"; }
die() { echo "[feed-test] FAIL: $*" >&2; exit 1; }

build=()
keep=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build) build=(--no-build); shift ;;
    --keep) keep=1; shift ;;
    -h|--help) sed -n '2,45p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 2 ;;
  esac
done
for tool in "$DOCKER" python3 curl; do command -v "$tool" >/dev/null || die "$tool not found"; done
BUN="${SWL_BUN:-$(command -v bun 2>/dev/null || echo "$HOME/.bun/bin/bun")}"
[ -x "$BUN" ] || die "bun not found (SWL_BUN)"

main_wt="$(git -C "$REPO_ROOT" worktree list --porcelain | sed -n '1s/^worktree //p')"
API_DIR="${SWL_FEED_RESTAPI_DIR:-$main_wt}/apps/rest-api"
API_ENV="${SWL_FEED_RESTAPI_ENV:-${SWL_RESTAPI_DIR:-$main_wt}/apps/rest-api/.env.swirl-local}"
[ -f "$API_DIR/src/modules/obs-plugin/feeds.ts" ] || die "no feeds route in $API_DIR (SWL_FEED_RESTAPI_DIR)"
[ -f "$API_ENV" ] || die "no rest-api env file $API_ENV (SWL_FEED_RESTAPI_ENV)"

if [ -z "${SWL_RIG_ID:-}" ]; then
  SWL_RIG_ID="$(git -C "$REPO_ROOT" branch --show-current | sed -E 's/^(swirl-[0-9]+).*/\1/')"
fi
export SWL_RIG_ID
PROJECT="swl-rig-$SWL_RIG_ID"
USER_NAME="rig-$SWL_RIG_ID@local.test"
PHONE="$PROJECT-feed-phone"
RIG_DIR="${SWL_RIG_SECRETS_ROOT:-$REPO_ROOT/infra/docker/rig/.secrets}/$SWL_RIG_ID"
TOKEN_FILE="$RIG_DIR/obs/auth/plugin-token"
OUT="$RIG_DIR/feed-test"
ENV_FILE="${SWL_INGEST_ENV_FILE:-$REPO_ROOT/infra/docker/ingest/.env.local}"
[ -f "$ENV_FILE" ] || ENV_FILE="$main_wt/infra/docker/ingest/.env.local"
mkdir -p "$OUT"
chmod 0700 "${SWL_RIG_SECRETS_ROOT:-$REPO_ROOT/infra/docker/rig/.secrets}" "$RIG_DIR" "$OUT"
SECRETS="$OUT/secrets.txt" HDR="$OUT/auth-header" SCENES="$OUT/scenes.json"
rm -f -- "$SECRETS" "$HDR" "$SCENES"

PORT="$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("0.0.0.0", 0)); print(s.getsockname()[1])')"
API="http://127.0.0.1:$PORT"
export SWL_RIG_REST_API_URL="http://host.docker.internal:$PORT"

# --- own rest-api -------------------------------------------------------------------
api_pid=""
api_start() {
  # Only the HTTP app (createApp), not index.ts: no second copy of the
  # shared instance's pollers and jobs.
  printf 'import { createApp } from "%s/src/app.ts";\nBun.serve({ fetch: createApp().fetch, hostname: "0.0.0.0", port: Number(process.env.PORT) });\nconsole.log("listening");\n' \
    "$API_DIR" >"$OUT/serve.ts"
  (cd "$API_DIR" && exec env -i HOME="$HOME" PATH="$PATH" PORT="$PORT" "$BUN" --env-file="$API_ENV" "$OUT/serve.ts") \
    >>"$OUT/rest-api.log" 2>&1 &
  api_pid=$!
  local i
  for i in $(seq 1 60); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$API/" || true)" != 000 ] && return 0
    kill -0 "$api_pid" 2>/dev/null || break
    sleep 0.5
  done
  tail -n 5 "$OUT/rest-api.log" >&2
  die "own rest-api did not come up on port $PORT"
}
api_stop() {
  [ -z "$api_pid" ] || { kill "$api_pid" 2>/dev/null || true; wait "$api_pid" 2>/dev/null || true; }
  api_pid=""
}

# --- results, cleanup ---------------------------------------------------------------
results=()
pass() { results+=("PASS $1: $2"); log "PASS $1: $2"; }
summary() {
  log "--- summary"
  local r
  for r in "${results[@]}"; do log "$r"; done
  [ "${1:-0}" = 0 ] && log "PASS" || log "FAIL (logs: $OUT)"
}
fail() { results+=("FAIL $1: $2"); log "FAIL $1: $2"; summary 1; exit 1; }

obs_cid=""
phone_pid=""
cleanup() {
  "$DOCKER" rm -f "$PHONE" >/dev/null 2>&1 || true
  [ -z "$phone_pid" ] || wait "$phone_pid" 2>/dev/null || true
  rm -f -- "$SECRETS" "$HDR" "$SCENES"
  python3 -I "$DB" --user "$USER_NAME" cleanup 2>&1 | sed 's/^/[feed-test]   /' || true
  if [ "$keep" = 1 ]; then
    log "--keep: rig $PROJECT stays up, but its rest-api ($API) stops now; $RIG down --purge when done"
  else
    "$RIG" down --purge >/dev/null 2>&1 && log "rig $PROJECT down and purged" || log "WARNING: $RIG down --purge failed"
  fi
  api_stop
}
trap cleanup EXIT

# --- helpers ------------------------------------------------------------------------
in_obs() { "$DOCKER" exec "$obs_cid" "$@"; }
fc() { in_obs python3 /opt/swirl-rig/feed_check.py "$@"; }
obs_log() { in_obs python3 /opt/swirl-rig/rig.py logs >"$OUT/obs.log" 2>/dev/null || true; }
# wait_log <grep -E pattern> <seconds>: the newest OBS log has the line.
wait_log() {
  local i
  for i in $(seq 1 "$(($2 / 2 + 1))"); do
    obs_log
    grep -qE "$1" "$OUT/obs.log" && return 0
    sleep 2
  done
  return 1
}
# obs_restart: `docker restart` of the same OBS container, keeping its config.
obs_restart() {
  in_obs sh -c 'touch "$HOME/.config/obs-studio/.swirl-rig-keep-config"'
  "$DOCKER" restart -t 40 "$obs_cid" >/dev/null
  sleep 2
  local i
  for i in $(seq 1 90); do
    in_obs test -f /tmp/swirl-rig/ready 2>/dev/null && return 0
    sleep 2
  done
  return 1
}
feeds_json() {
  (umask 077 && { printf 'Authorization: Bearer '; tr -d '\n' <"$TOKEN_FILE"; printf '\n'; } >"$HDR")
  curl -s --max-time 10 -H @"$HDR" "$API/api/obs-plugin/feeds" || true
  rm -f -- "$HDR"
}
# saved_is <source> <id>
saved_is() { [ "$(fc feed "$1" | tr -d '\r')" = "$2" ]; }
items() { local out rc=0; out="$(fc items "$@" 2>&1)" || rc=$?; ITEMS="$(tr '\n' ' ' <<<"$out")"; return "$rc"; }

# --- 1 ------------------------------------------------------------------------------
api_start
log "own rest-api (feeds route) on $API, the rig sees it as $SWL_RIG_REST_API_URL"
"$RIG" up "${build[@]}"
"$RIG" user >/dev/null
python3 -I "$DB" --user "$USER_NAME" prepare | sed 's/^/[feed-test]   /'
"$RIG" obs up "${build[@]}" --exchange
obs_cid="$("$DOCKER" ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=obs")"
[ -n "$obs_cid" ] || fail 1 "no OBS container"
ids="$(feeds_json | python3 -I -c '
import json, sys
f = json.load(sys.stdin)["feeds"]
b = [x["id"] for x in f if x["name"] == "swl-feed-test B"]
a = [x["id"] for x in f if x["name"] != "swl-feed-test B"]
print(len(f), a[0] if a else "", b[0] if b else "")' 2>/dev/null || true)"
read -r nfeeds A B <<<"${ids:-0}"
[ "${nfeeds:-0}" = 2 ] && [ -n "${A:-}" ] && [ -n "${B:-}" ] || fail 1 "the feeds route did not list feeds A and B (got: ${ids:-no answer})"
SWL_RIG_PHONE_NAME="$PHONE" "$RIG" phone --loop 5 >"$OUT/phone.log" 2>&1 &
phone_pid=$!
for _ in $(seq 1 120); do grep -q '^session [0-9a-f]* (protocol' "$OUT/phone.log" && break; sleep 0.5; done
grep -q '^session [0-9a-f]* (protocol' "$OUT/phone.log" || fail 1 "the fake phone got no session"
pass 1 "rig, OBS --exchange, fake phone streaming; feeds route (plugin token): 2 feeds, A $A, B $B"

# --- 2 ------------------------------------------------------------------------------
fc add swl-feed-A --feed "$A" >/dev/null || fail 2 "could not add source A"
fc add swl-feed-B --feed "$B" >/dev/null || fail 2 "could not add source B"
live="$(fc wait-live swl-feed-A --timeout 90 2>&1)" || fail 2 "source A not live: $(tail -n 1 <<<"$live")"
items swl-feed-A --want "$A=OBS output" --want "$B=swl-feed-test B" --timeout 30 || fail 2 "list items: $ITEMS"
saved_is swl-feed-A "$A" || fail 2 "source A's feed_id is not A"
pass 2 "source A (feed_id only) live ($(sed -n 's/^\[rig\] ok: //p' <<<"$live")); list: $ITEMS"

# --- 3 ------------------------------------------------------------------------------
obs_restart || fail 3 "the OBS did not come back after the restart"
saved_is swl-feed-A "$A" && saved_is swl-feed-B "$B" || fail 3 "feed_id not kept over the restart"
live="$(fc wait-live swl-feed-A --timeout 120 2>&1)" || fail 3 "source A not live after the restart: $(tail -n 1 <<<"$live")"
pass 3 "OBS restarted with its config: feed_id A and B kept, A live again ($(sed -n 's/^\[rig\] ok: //p' <<<"$live"))"

# --- 4 ------------------------------------------------------------------------------
api_stop
obs_restart || fail 4 "the OBS did not come back after the restart"
saved_is swl-feed-A "$A" || fail 4 "feed_id A not kept with the rest-api down"
items swl-feed-A --want "$A=Saved feed (list not loaded)" --not "=OBS output" --timeout 30 || fail 4 "list items: $ITEMS"
wait_log 'plugin feed list not loaded' 30 || fail 4 "no 'plugin feed list not loaded' log line"
why="$(grep -m1 -oE 'plugin feed list not loaded: .*' "$OUT/obs.log" | cut -c1-90)"
api_start
live="$(fc wait-live swl-feed-A --timeout 120 2>&1)" || fail 4 "source A not live after the rest-api came back: $(tail -n 1 <<<"$live")"
pass 4 "rest-api down at OBS start: feed_id A kept, list: $ITEMS; log '$why'; rest-api back: A live"

# --- 5 ------------------------------------------------------------------------------
obs_log
sid="$(sed -n 's/.*plugin session received: session \([0-9a-f]\{16\}\).*/\1/p' "$OUT/obs.log" | tail -n 1)"
[ -z "$sid" ] || python3 -I "$XCHECK" lookup-secret --session "$sid" --env-file "$ENV_FILE" --api "$API" --out "$SECRETS" >/dev/null ||
  fail 5 "could not look up session $sid's secret for the scan"
python3 -I "$DB" --user "$USER_NAME" secrets "$SECRETS" >/dev/null
tr -d '\n' <"$TOKEN_FILE" >>"$SECRETS" && echo >>"$SECRETS"
nsec="$(grep -c . "$SECRETS")"
(umask 077 && in_obs sh -c 'cat "$HOME/.config/obs-studio/basic/scenes/swlrig.json"' >"$SCENES") || fail 5 "no scene collection file" # OBS names the file without the "-"
grep -q "\"feed_id\": *\"$A\"" "$SCENES" || fail 5 "the scene collection has no feed_id A"
if grep -qE '"output_key": *"[^"]' "$SCENES"; then fail 5 "the scene collection holds an output_key setting"; fi
scan="$(python3 -I "$XCHECK" scan --secrets "$SECRETS" --label "scene collection" <"$SCENES" 2>&1)" || fail 5 "$scan"
python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); d["name"]="swl-feed-import"; json.dump(d,sys.stdout)' "$SCENES" |
  "$DOCKER" exec -i "$obs_cid" sh -c 'cat >"$HOME/.config/obs-studio/basic/scenes/swlfeedimport.json"'
obs_restart || fail 5 "the OBS did not come back after the restart" # OBS lists collections at start
fc collection swl-feed-import >/dev/null || fail 5 "could not switch to the imported collection"
saved_is swl-feed-A "$A" || fail 5 "the imported source has no feed_id A"
live="$(fc wait-live swl-feed-A --timeout 120 2>&1)" || fail 5 "imported source A not live: $(tail -n 1 <<<"$live")"
pass 5 "export: feed_id A, no output_key, $nsec key/token/secret value(s) and secret shapes absent ($scan); import as 'swl-feed-import': feed_id A, live"

# --- 6 ------------------------------------------------------------------------------
python3 -I "$DB" --user "$USER_NAME" set "$A" "label=OBS output renamed" >/dev/null
fc refresh swl-feed-A >/dev/null
items swl-feed-A --want "$A=OBS output renamed" --timeout 30 || fail 6 "renamed label not in the list: $ITEMS"
live="$(fc wait-live swl-feed-A --timeout 30 2>&1)" || fail 6 "source A not live after the rename"
renamed="$ITEMS"
python3 -I "$DB" --user "$USER_NAME" set "$B" active=false >/dev/null
wait_log "source 'swl-feed-B': unknown key" 90 || fail 6 "source B did not go 'unknown key' within 90 s of the deactivation"
saved_is swl-feed-B "$B" || fail 6 "source B lost its feed_id"
fc refresh swl-feed-B >/dev/null
items swl-feed-B --want "$B=Saved feed (not found on this account)" --timeout 30 || fail 6 "list of B: $ITEMS"
pass 6 "rename: A live, list: $renamed; B deactivated: 'unknown key', feed_id B kept, list: $ITEMS"

# --- 7 ------------------------------------------------------------------------------
python3 -I "$DB" --user "$USER_NAME" set "$A" active=false >/dev/null
fc refresh swl-feed-A >/dev/null
items swl-feed-A --want "$A=Saved feed (not found on this account)" --not "OBS output" --timeout 30 || fail 7 "no feeds: $ITEMS"
wait_log 'plugin feed list loaded: 0 feeds' 20 || fail 7 "no 'feed list loaded: 0 feeds' line"
empty="$ITEMS"
"$RIG" obs token revoke --keep-file >/dev/null
wait_log 'plugin token refused \(401\)|feed list not loaded: .*401' 60 || fail 7 "no 401 line after the revoke"
fc refresh swl-feed-A >/dev/null
items swl-feed-A --want "$A=Saved feed (list not loaded)" --timeout 30 || fail 7 "not logged in: $ITEMS"
pass 7 "no feeds: log '0 feeds', list: $empty; not logged in (token revoked): 401 in the log, list: $ITEMS; could not be loaded: step 4"

"$DOCKER" rm -f "$PHONE" >/dev/null 2>&1 || true
summary 0
