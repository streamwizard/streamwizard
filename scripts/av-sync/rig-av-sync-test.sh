#!/usr/bin/env bash
# SWIRL-215: the A/V sync test of scripts/obs-plugin/windows-av-sync-test.sh
# --fake-phone, run entirely inside a test rig (scripts/dev/rig.sh): the
# rig's ingest, its fake phone, its headless OBS with the plugin, its test
# user rig-<id>@local.test. No Windows OBS, no Docker stack, no fixed host
# port: it needs none of the `obs`, `stack`, `user-a` or `user-b` locks, and
# several rigs run it at the same time. Same scene, recording, analysis and
# run-dir layout as the Windows test, so scripts/av-sync/run-scenarios.sh
# (--rig), window-analyze.py and scenario.py work on it unchanged.
#
# Usage: scripts/av-sync/rig-av-sync-test.sh [--id <id>] [--fake-phone] [--no-build]
#                                            [--keep-obs] [--down] [--dry-run]
#        scripts/av-sync/rig-av-sync-test.sh --analyze <rec.mkv>
#   --id <id>      the rig (default: SWL_RIG_ID, else from the branch, as
#                  rig.sh does)
#   --fake-phone   the only mode (accepted for run-scenarios.sh); --phone,
#                  --srt-sender and --srt-app are not available in a rig
#   --no-build     use the rig's images as they are; build only a missing one
#                  (default: rebuild both from this worktree when the rig is
#                  not up yet, the OBS image always; both are cached)
#   --keep-obs     leave the OBS container running at the end
#   --down         take the rig down at the end (rig.sh down; images stay)
#   --dry-run      check the settings and print the plan; start nothing
#   --analyze <rec.mkv>  only the analysis step on an existing recording
#                  (results next to it, or in SWL_SYNC_OUT_DIR)
#
# Steps: the local rest-api must answer (never started here); fixture
# (make-sync-fixture.sh); the rig up (rig.sh up, unless it runs; its
# SWL_SRT_EGRESS_LATENCY_MS must match); the rig user; rig.sh obs up (a
# fresh OBS container with a new one-shot dev plugin session for the rig
# user's output key, a block of 6 CPUs); the fake phone (rig.sh phone, the
# rig user's credentials, looped) into ingest:7100; the driver's `scene`
# (plugin source on the LEFT half, audio track 1 only; once it shows video,
# the SRT Media Source on the RIGHT half, track 2 only, pulling
# srt://ingest:9100?streamid=<output key>&latency=<SWL_SRT_EGRESS_LATENCY_MS
# x 1000>, buffering SWL_SRT_BUFFERING_MB; monitoring OFF everywhere, set and
# checked), `wait-live`, 3 s to settle, `record` of SKIP + 1 +
# SWL_SYNC_RECORD_S seconds; the fake phone stops; the redacted OBS log (obs.log), the
# ingest log (ingest.log, output key redacted), the driver's frame stats
# (obs-stats.json); OBS down; the recording moved into the run dir; then
# the analysis of windows-av-sync-test.sh (scripts/av-sync/
# analyze-recording.sh: analyze.py on the left half + track 0 and the
# right half + track 1, av-sync-slew.py, the side-by-side table,
# summary.json), on the part of the recording after the first SKIP s.
#
# SKIP: SWL_RIG_SYNC_SKIP_S (default 10, at least 5). x264 in the rig OBS
# skips frames in the first seconds of a recording, up to about 10 s (research note rig-obs),
# so the recording starts SKIP + 1 s earlier than the part the
# whole-recording analysis measures: recording time 0 stays OBS's recording
# start (the events hook, restarts, recording.env and obs.log count from
# it, as on Windows); the recording is SKIP + 1 s longer; analyze.py sees
# only the part from the first keyframe after SKIP s (within SKIP + 1 s; a
# stream copy, see analyze-recording.sh). Every scenario window starts at
# 15 s or later, so window-analyze.py never reads the first SKIP s either.
#
# Settings (environment), as windows-av-sync-test.sh --fake-phone:
#   SWL_SYNC_RECORD_S        measured recording length (default 120, >= 20)
#   SWL_SYNC_LIVE_TIMEOUT_S  wait for both sources live (default 90)
#   SWL_SYNC_FIXTURE_SIZE    1920x1080 (default) or 1280x720
#   SWL_SYNC_FAKE_FPS        fake phone camera rate (default 30)
#   SWL_SYNC_FAKE_JITTER_US  video timestamp jitter, +-us (default 0)
#   SWL_SYNC_RESTART_AT_S    stop the fake phone this many seconds into the
#                            recording (one time or a rising comma-separated
#                            list) and start a new stream SWL_SYNC_RESTART_GAP_S
#                            (default 8) later
#   SWL_SYNC_FAKE_ARGS       extra fake-phone arguments (not --to, --video,
#                            --audio, --loop, --fps, --video-ts-jitter-us)
#   SWL_SYNC_EVENTS          executable started at the recording start with
#                            <this rig's ingest container id> 7100 <run dir>
#                            (scenario-events.sh: link-shape.sh then shapes
#                            this rig's ingest only); output in events.log;
#                            SIGTERM when the recording time is over.
#                            SWL_SCENARIO_FILE passes through to it
#   SWL_SYNC_OUT_DIR         run dir (default ~/.cache/swl-av-sync/runs/rig-<id>-<time>)
#   SWL_SRT_EGRESS_LATENCY_MS, SWL_SRT_BUFFERING_MB, SWL_PLUGIN_SESSION_LATENCY_MS
#                            as in the Windows test / rig.sh (300, 1, 300)
#   Test hooks: SWL_RIG_SH (rig.sh), SWL_RIG_DOCKER (docker), SWL_RIG_USER_PY
#   (rig-user.py), SWL_RIG_SYNC_FIXTURE (make-sync-fixture.sh),
#   SWL_RIG_SYNC_AUTH (local-fake-phone-auth.py), SWL_RIG_SYNC_REST_CHECK=0
#   (no rest-api check), SWL_RIG_SECRETS_ROOT (as rig.sh)
# Not available in a rig (the test fails when one is set): SWL_SYNC_SECOND_PLUGIN,
# SWL_SYNC_FAULTS, SWL_SYNC_PLUGIN_TRACE, SWL_SYNC_GO_FILE,
# SWL_SYNC_SRT_VIDEO_HOLE, SWL_SYNC_SRT_INGEST, SWL_FAKE_PHONE_TO,
# SWL_PLUGIN_TEST_PHONE_PORT, SWL_PLUGIN_TEST_USER (the rig has its own user).
#
# Run dir (as the Windows test): swl-avsync-<time>.mkv, recording.env,
# fake-phone.log (fake-phone-<n>.log after restarts), events.log, obs.log,
# ingest.log, plugin.json / srt.json / *-pairs.csv / *-analyze.txt,
# summary.json; plus obs-driver.log, obs-stats.json (lagged and skipped
# frames during the recording, sampled every 5 s) and host-load.log (every
# 5 s: load average, how busy the OBS's CPUs were, the OBS's own share and
# the rest, i.e. other processes on those CPUs; rig-load-sample.py).
#
# Exit 0 when the measurement worked (both paths >= 30 % of the expected
# flash/beep pairs), 1 otherwise, 2 on bad settings. Never prints a secret or
# a key (at most 4 characters); never plays audio; touches nothing outside
# this rig.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
RIG="${SWL_RIG_SH:-$REPO_ROOT/scripts/dev/rig.sh}"
FIXTURE="${SWL_RIG_SYNC_FIXTURE:-$HERE/make-sync-fixture.sh}"
AUTH="${SWL_RIG_SYNC_AUTH:-$HERE/local-fake-phone-auth.py}"
SWL_LOG_TAG=av-sync-test
log() { echo "[av-sync-test] $*"; }
die() {
  echo "[av-sync-test] FAIL: $*" >&2
  exit 2
}

rig_id=""
build=1
keep_obs=0
down=0
dry_run=0
analyze_only=""
while [ $# -gt 0 ]; do
  case "$1" in
    --id) rig_id="${2:?--id needs a value}"; shift 2 ;;
    --id=*) rig_id="${1#--id=}"; shift ;;
    --fake-phone) shift ;;
    --phone | --srt-sender | --srt-app) die "$1 is not available in a rig (Windows test OBS only: windows-av-sync-test.sh)" ;;
    --no-build) build=0; shift ;;
    --keep-obs) keep_obs=1; shift ;;
    --down) down=1; shift ;;
    --dry-run) dry_run=1; shift ;;
    --analyze) analyze_only="${2:?--analyze needs a recording}"; shift 2 ;;
    -h | --help) awk 'NR > 1 && /^#/ { print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -z "$rig_id" ] || export SWL_RIG_ID="$rig_id"

# shellcheck source=scripts/av-sync/analyze-recording.sh
. "$HERE/analyze-recording.sh"

SKIP_S="${SWL_RIG_SYNC_SKIP_S:-10}"
[[ "$SKIP_S" =~ ^[0-9]+$ && "$SKIP_S" -ge 5 ]] || die "SWL_RIG_SYNC_SKIP_S must be a whole number >= 5"

if [ -n "$analyze_only" ]; then
  [ -f "$analyze_only" ] || die "no recording $analyze_only"
  out_dir="${SWL_SYNC_OUT_DIR:-$(dirname "$(realpath "$analyze_only")")}"
  mkdir -p "$out_dir"
  if av_analyze_recording "$analyze_only" "$out_dir" "$SKIP_S"; then log "measurement done"; exit 0; fi
  log "FAIL: measurement did not work"
  exit 1
fi

# --- settings -------------------------------------------------------------------
for v in SWL_SYNC_FAULTS SWL_SYNC_GO_FILE SWL_SYNC_SRT_VIDEO_HOLE SWL_SYNC_SRT_INGEST SWL_FAKE_PHONE_TO \
  SWL_PLUGIN_TEST_PHONE_PORT SWL_PLUGIN_TEST_USER; do
  [ -z "${!v:-}" ] || die "$v is not available in a rig (unset it; see --help)"
done
for v in SWL_SYNC_SECOND_PLUGIN SWL_SYNC_PLUGIN_TRACE; do
  [ "${!v:-0}" = 0 ] || die "$v=${!v} is not available in a rig (Windows test only)"
done
RECORD_S="${SWL_SYNC_RECORD_S:-120}"
LIVE_TIMEOUT_S="${SWL_SYNC_LIVE_TIMEOUT_S:-90}"
[[ "$RECORD_S" =~ ^[0-9]+$ && "$RECORD_S" -ge 20 ]] || die "SWL_SYNC_RECORD_S must be an integer >= 20"
[[ "$LIVE_TIMEOUT_S" =~ ^[0-9]+$ && "$LIVE_TIMEOUT_S" -ge 10 ]] || die "SWL_SYNC_LIVE_TIMEOUT_S must be an integer >= 10"
LEAD_S=$((SKIP_S + 1))
REC_TOTAL_S=$((RECORD_S + LEAD_S))
FIXTURE_SIZE="${SWL_SYNC_FIXTURE_SIZE:-1920x1080}"
case "$FIXTURE_SIZE" in 1920x1080 | 1280x720) ;; *) die "SWL_SYNC_FIXTURE_SIZE must be 1920x1080 or 1280x720" ;; esac
FAKE_FPS="${SWL_SYNC_FAKE_FPS:-30}"
FAKE_JITTER_US="${SWL_SYNC_FAKE_JITTER_US:-0}"
[[ "$FAKE_FPS" =~ ^[0-9]+(\.[0-9]+)?$ && "$FAKE_JITTER_US" =~ ^[0-9]+$ ]] ||
  die "SWL_SYNC_FAKE_FPS must be a number, SWL_SYNC_FAKE_JITTER_US an integer"
FIXTURE_S=160
FAKE_LOOPS=$(((LIVE_TIMEOUT_S + REC_TOTAL_S + 30) / FIXTURE_S + 1))
if [ "$FAKE_FPS" != 30 ]; then
  FIXTURE_S=$(((LIVE_TIMEOUT_S + REC_TOTAL_S + 30 + 7) / 8 * 8))
  FAKE_LOOPS=1
fi
RESTART_AT_S="${SWL_SYNC_RESTART_AT_S:-0}"
RESTART_GAP_S="${SWL_SYNC_RESTART_GAP_S:-8}"
[[ "$RESTART_AT_S" =~ ^[0-9]+(,[0-9]+)*$ && "$RESTART_GAP_S" =~ ^[0-9]+$ ]] ||
  die "SWL_SYNC_RESTART_AT_S (a number or a comma-separated list) / _GAP_S must be integers"
IFS=, read -r -a RESTART_LIST <<<"$RESTART_AT_S"
[ "${RESTART_LIST[0]}" -gt 0 ] || RESTART_LIST=()
fake_extra=()
if [ -n "${SWL_SYNC_FAKE_ARGS:-}" ]; then
  read -r -a fake_extra <<<"$SWL_SYNC_FAKE_ARGS"
  for a in "${fake_extra[@]}"; do
    case "$a" in
      --to | --video | --audio | --loop | --fps | --video-ts-jitter-us) die "SWL_SYNC_FAKE_ARGS: $a is set by this script" ;;
    esac
  done
fi
EVENTS="${SWL_SYNC_EVENTS:-}"
if [ -n "$EVENTS" ]; then
  [ -f "$EVENTS" ] && [ -x "$EVENTS" ] || die "SWL_SYNC_EVENTS is not an executable file: $EVENTS"
fi
SRT_LATENCY_MS="${SWL_SRT_EGRESS_LATENCY_MS:-300}"
BUFFERING_MB="${SWL_SRT_BUFFERING_MB:-1}"
[[ "$SRT_LATENCY_MS" =~ ^[0-9]+$ && "$BUFFERING_MB" =~ ^[0-9]+$ ]] ||
  die "SWL_SRT_EGRESS_LATENCY_MS and SWL_SRT_BUFFERING_MB must be whole numbers"
export SWL_SRT_EGRESS_LATENCY_MS="$SRT_LATENCY_MS" SWL_SRT_BUFFERING_MB="$BUFFERING_MB"

ID="$("$RIG" name)" || die "no rig id (give --id)"
PROJECT="swl-rig-$ID"
PHONE_NAME="$PROJECT-avsync-phone"
RIG_HOST_DIR="${SWL_RIG_SECRETS_ROOT:-$REPO_ROOT/infra/docker/rig/.secrets}/$ID"
REC_HOST_DIR="$RIG_HOST_DIR/obs/rec"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/swl-av-sync"
RUN_DIR="${SWL_SYNC_OUT_DIR:-$CACHE/runs/rig-$ID-$(date +%Y%m%d-%H%M%S)}"

if [ "$dry_run" = 1 ]; then
  cat <<EOF
[av-sync-test] dry run, rig $PROJECT (fake phone); nothing is started
  rig                 $PROJECT: rig.sh up unless it runs ($([ "$build" = 1 ] && echo "build from this worktree" || echo "--no-build: images as they are, a missing one is built")), test user rig-$ID@local.test
  OBS                 rig.sh obs up: swl-obs-rig:$ID, a fresh container and one-shot dev plugin session, a block of ${SWL_RIG_OBS_CPUS:-6} CPUs
  scene               left: StreamWizard source (track 1), right: SRT media source (track 2, buffering $BUFFERING_MB MB)
  stream              fake phone -> ingest:7100 in the rig, fixture $FIXTURE_SIZE ${FIXTURE_S} s x $FAKE_LOOPS at $FAKE_FPS fps, jitter +-$FAKE_JITTER_US us (cache $CACHE)$([ "${#fake_extra[@]}" -gt 0 ] && echo "
                      fake args           ${fake_extra[*]}")$([ "${#RESTART_LIST[@]}" -gt 0 ] && echo "
                      restart             stop at ${RESTART_LIST[*]} s of recording, new stream $RESTART_GAP_S s later")
  live timeout        $LIVE_TIMEOUT_S s
  media source        srt://ingest:9100?streamid=<output key>&latency=$((SRT_LATENCY_MS * 1000)) (key in the rig's 0600 obs.env, never printed)
  recording           $REC_TOTAL_S s ($LEAD_S s lead + $RECORD_S s measured), MKV tracks 1+2, into the rig's obs/rec, then moved to $RUN_DIR$([ -n "$EVENTS" ] && echo "
  events hook         $EVENTS <ingest container of $PROJECT> 7100 <run dir>, from the recording start (log: <run dir>/events.log)")
  analysis            analyze.py --crop 960:1080:0:0 --audio-track 0 (plugin), after the first $SKIP_S s
                      analyze.py --crop 960:1080:960:0 --audio-track 1 (SRT), after the first $SKIP_S s
  locks               none (a rig needs no obs, stack, user-a or user-b lock)
EOF
  exit 0
fi

for tool in docker python3 ffmpeg ffprobe curl flock; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool not found"
done

# The local rest-api must answer (the fake phone's session); never started here.
rest_url="${SWL_RIG_REST_API_URL:-http://host.docker.internal:8080}"
rest_port="$(printf '%s' "$rest_url" | sed -nE 's#^[a-z]+://[^/:]+:([0-9]+).*#\1#p')"
if [ "${SWL_RIG_SYNC_REST_CHECK:-1}" = 1 ]; then
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${rest_port:-80}/" || true)"
  [ -n "$code" ] && [ "$code" != 000 ] || { log "FAIL: the local rest-api does not answer on 127.0.0.1:${rest_port:-80}; start it first (this test does not)"; exit 1; }
fi

mkdir -p "$RUN_DIR"
log "run dir: $RUN_DIR (rig $PROJECT)"
t_start=$SECONDS

fake_pid=""
fake_token=""
fake_key=""
events_pid=""
rec_pid=""
stream_t0_epoch=""
obs_started=0

start_fake() {
  "$DOCKER_CMD" rm -f "$PHONE_NAME" >/dev/null 2>&1 || true
  (
    export SWL_ACCESS_TOKEN="$fake_token" SWL_STREAM_KEY="$fake_key"
    export SWL_RIG_FIXTURE_DIR="$fixture_dir" SWL_RIG_PHONE_NAME="$PHONE_NAME"
    exec "$RIG" phone --video "/fixture/$(basename "$fixture_video")" --audio "/fixture/$(basename "$fixture_audio")" \
      --loop "$FAKE_LOOPS" --fps "$FAKE_FPS" --video-ts-jitter-us "$FAKE_JITTER_US" ${fake_extra[@]+"${fake_extra[@]}"}
  ) >"$1" 2>&1 &
  fake_pid=$!
  [ -n "$stream_t0_epoch" ] || stream_t0_epoch="$EPOCHREALTIME"
}
stop_fake() {
  [ -n "$fake_pid" ] || return 0
  # The fake phone runs as PID 1 of its container (no signal handler): end it
  # the way a killed process ends, as the Windows test's SIGINT does.
  "$DOCKER_CMD" rm -f "$PHONE_NAME" >/dev/null 2>&1 || true
  for _ in $(seq 1 40); do kill -0 "$fake_pid" 2>/dev/null || break; sleep 0.25; done
  kill -TERM "$fake_pid" 2>/dev/null || true
  wait "$fake_pid" 2>/dev/null || true
  fake_pid=""
}
start_events() {
  [ -n "$EVENTS" ] || return 0
  log "events hook: $EVENTS $ingest_cid 7100 $RUN_DIR (log: $RUN_DIR/events.log)"
  "$EVENTS" "$ingest_cid" 7100 "$RUN_DIR" >>"$RUN_DIR/events.log" 2>&1 &
  events_pid=$!
}
stop_events() {
  [ -n "$events_pid" ] || return 0
  local st=0
  if kill -0 "$events_pid" 2>/dev/null; then
    log "events hook still running at the end: SIGTERM"
    kill -TERM "$events_pid" 2>/dev/null || true
  fi
  wait "$events_pid" 2>/dev/null || st=$?
  log "events hook ended (status $st)"
  events_pid=""
}
# Host load next to the rig OBS during the recording (host-load.log): the
# load average, how busy the OBS's CPUs were and how much of it was OBS.
load_pid=""
start_load() {
  [ -n "$obs_cpus" ] || return 0
  python3 -I "$HERE/rig-load-sample.py" "$PROJECT-obs-1" "$obs_cpus" "$RUN_DIR/host-load.log" --docker "$DOCKER_CMD" &
  load_pid=$!
}
stop_load() {
  [ -n "$load_pid" ] || return 0
  kill -TERM "$load_pid" 2>/dev/null || true
  wait "$load_pid" 2>/dev/null || true
  load_pid=""
}
write_recording_env() {
  local now="$EPOCHREALTIME" off=""
  [ -z "$stream_t0_epoch" ] || off="$(awk -v a="$now" -v b="$stream_t0_epoch" 'BEGIN { printf "%.3f", a - b }')"
  printf 'rec_start_epoch=%s\nstream_offset_s=%s\n' "$now" "$off" >"$RUN_DIR/recording.env"
}
# The OBS log through the driver (every secret and streamid= redacted).
save_obs_log() {
  [ "$obs_started" = 1 ] || return 0
  "$RIG" obs logs >"$RUN_DIR/obs.log.tmp" 2>/dev/null && mv "$RUN_DIR/obs.log.tmp" "$RUN_DIR/obs.log" ||
    { rm -f "$RUN_DIR/obs.log.tmp"; log "WARNING: no OBS log"; }
}
# The ingest log: ANSI codes out, the rig user's output key and stream key
# out (4-character prefix kept); the keys come from rig-user.py's fd export
# and this script's memory, through the environment only.
save_ingest_log() {
  local keyx
  keyx="$(flock "$RIG_HOST_DIR/.user.lock" python3 -I "${SWL_RIG_USER_PY:-$REPO_ROOT/scripts/dev/rig-user.py}" \
    --name "rig-$ID@local.test" --export-fd 3 3>&1 >/dev/null 2>/dev/null)" || keyx=""
  "$RIG" logs 2>&1 | (
    eval "$keyx"
    SWL_REDACT_STREAM_KEY="$fake_key" python3 -I -c 'import os, re, sys
keys = [k for k in (os.environ.get("SWL_OUTPUT_KEY", ""), os.environ.get("SWL_REDACT_STREAM_KEY", "")) if len(k) >= 8]
for line in sys.stdin:
    line = re.sub(r"\x1b\[[0-9;]*m", "", line)
    for k in keys:
        line = line.replace(k, k[:4] + "...")
    sys.stdout.write(line)'
  ) >"$RUN_DIR/ingest.log" || log "WARNING: no ingest log"
}
# run_tee <cmd...>: the command's output also into obs-driver.log; its status.
run_tee() {
  local -a st=(1)
  {
    "$@" 2>&1 | tee -a "$RUN_DIR/obs-driver.log"
    st=("${PIPESTATUS[@]}")
  } || true
  return "${st[0]}"
}
cleanup() {
  local st=$?
  stop_events
  stop_load
  if [ -n "$rec_pid" ] && kill -0 "$rec_pid" 2>/dev/null; then
    kill -TERM "$rec_pid" 2>/dev/null || true
    wait "$rec_pid" 2>/dev/null || true
  fi
  stop_fake
  if [ "$st" != 0 ] && [ "$obs_started" = 1 ]; then
    [ -s "$RUN_DIR/obs.log" ] || save_obs_log
    [ -s "$RUN_DIR/ingest.log" ] || save_ingest_log
  fi
  fake_token=""
  fake_key=""
  if [ "$obs_started" = 1 ] && [ "$keep_obs" = 0 ]; then
    "$RIG" obs down >/dev/null 2>&1 || log "WARNING: rig.sh obs down failed"
  fi
  # A recording left in the rig by a failed run is not kept there.
  rm -f "$REC_HOST_DIR"/swl-avsync-*.mkv 2>/dev/null || true
  if [ "$down" = 1 ]; then "$RIG" down >/dev/null 2>&1 || log "WARNING: rig.sh down failed"; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
fail() {
  log "FAIL: $*"
  if [ -s "$RUN_DIR/obs-driver.log" ]; then
    log "--- last 12 lines of the driver log ---"
    tail -n 12 "$RUN_DIR/obs-driver.log"
  fi
  exit 1
}
DOCKER_CMD="${SWL_RIG_DOCKER:-docker}"

# --- 1. fixture, rig, user, OBS --------------------------------------------------
mkdir -p "$CACHE"
fx="$(flock "$CACHE/.rig-fixture.lock" "$FIXTURE" --size "$FIXTURE_SIZE" --duration "$FIXTURE_S" --fps "$FAKE_FPS" 2>&1)" ||
  fail "make-sync-fixture.sh failed: $(tail -n 3 <<<"$fx")"
fixture_video="$(sed -n 's/^video=//p' <<<"$fx" | tail -n 1)"
fixture_audio="$(sed -n 's/^audio=//p' <<<"$fx" | tail -n 1)"
[ -f "$fixture_video" ] && [ -f "$fixture_audio" ] && [ "$(dirname "$fixture_video")" = "$(dirname "$fixture_audio")" ] ||
  fail "no fixture files"
fixture_dir="$(dirname "$fixture_video")"
log "fixture: $fixture_video + $(basename "$fixture_audio")"

ingest_cid="$("$RIG" id 2>/dev/null || true)"
if [ -n "$ingest_cid" ] && [ "$("$DOCKER_CMD" inspect --format '{{.State.Running}}' "$ingest_cid" 2>/dev/null)" = true ]; then
  # The running ingest's SRT latency must be the one the Media Source URL gets.
  have="$("$DOCKER_CMD" inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$ingest_cid" |
    sed -n 's/^SWL_SRT_EGRESS_LATENCY_MS=//p')"
  [ "$have" = "$SRT_LATENCY_MS" ] ||
    fail "$PROJECT runs with SWL_SRT_EGRESS_LATENCY_MS=${have:-?}, this run wants $SRT_LATENCY_MS: rig.sh down first"
  log "$PROJECT is up (ingest ${ingest_cid:0:12})"
else
  if [ "$build" = 0 ] && "$DOCKER_CMD" image inspect "swl-rig:$ID" >/dev/null 2>&1; then
    "$RIG" up --no-build
  else
    "$RIG" up
  fi
  ingest_cid="$("$RIG" id)"
fi
"$RIG" user >/dev/null
if [ "$build" = 0 ] && "$DOCKER_CMD" image inspect "swl-obs-rig:$ID" >/dev/null 2>&1; then
  log "OBS image swl-obs-rig:$ID as it is (--no-build)"
else
  "$RIG" obs build
fi
obs_started=1
run_tee "$RIG" obs up --no-build || fail "rig.sh obs up failed"
obs_cpus="$("$RIG" status 2>/dev/null | sed -n 's/^obs  *cpus //p')"
log "OBS CPUs: ${obs_cpus:-?}"

# The rig user's fake-phone credentials: only via fd 3, kept unexported here
# and handed to each fake phone start through its environment.
exports="$(env -u SWL_REST_API_URL python3 -I "$AUTH" --user "rig-$ID@local.test" --export-fd 3 3>&1 >/dev/null)" ||
  fail "no fake-phone credentials for rig-$ID@local.test"
fake_token="$(eval "$exports"; printf '%s' "$SWL_ACCESS_TOKEN")"
fake_key="$(eval "$exports"; printf '%s' "$SWL_STREAM_KEY")"
unset exports
[ -n "$fake_token" ] && [ -n "$fake_key" ] || fail "incomplete fake-phone credentials"

# --- 2. stream, scene, live ------------------------------------------------------
log "fake phone -> ingest:7100, $FAKE_LOOPS x $FIXTURE_S s at $FAKE_FPS fps, jitter +-$FAKE_JITTER_US us$([ "${#fake_extra[@]}" -gt 0 ] && echo ", args ${fake_extra[*]}") (log: $RUN_DIR/fake-phone.log)"
start_fake "$RUN_DIR/fake-phone.log"
run_tee "$RIG" obs exec scene --live-timeout "$LIVE_TIMEOUT_S" + wait-live --timeout "$LIVE_TIMEOUT_S" ||
  fail "scene setup or live wait failed; fake phone log: $RUN_DIR/fake-phone.log"
kill -0 "$fake_pid" 2>/dev/null || fail "the fake phone exited early: $(tail -n 3 "$RUN_DIR/fake-phone.log")"
# A few seconds for both paths to settle (OBS media source buffering).
sleep 3

# --- 3. record ------------------------------------------------------------------
log "recording $REC_TOTAL_S s ($LEAD_S s lead, $RECORD_S s measured)"
: >"$RUN_DIR/.record.out"
"$RIG" obs exec record "$REC_TOTAL_S" --json >"$RUN_DIR/.record.out" 2>&1 &
rec_pid=$!
started=0
for _ in $(seq 1 200); do
  if grep -q '^\[rig\] ok: recording for ' "$RUN_DIR/.record.out"; then started=1; break; fi
  kill -0 "$rec_pid" 2>/dev/null || break
  sleep 0.05
done
[ "$started" = 1 ] || { cat "$RUN_DIR/.record.out" >>"$RUN_DIR/obs-driver.log"; fail "the recording did not start"; }
write_recording_env
start_events
start_load
start_s=$SECONDS
end=$((SECONDS + REC_TOTAL_S))
restarted=0
while [ "$SECONDS" -lt "$end" ]; do
  if [ "$restarted" -lt "${#RESTART_LIST[@]}" ] && [ $((SECONDS - start_s)) -ge "${RESTART_LIST[$restarted]}" ]; then
    log "stopping the fake phone at $((SECONDS - start_s)) s of recording; a new stream in $RESTART_GAP_S s"
    stop_fake
    sleep "$RESTART_GAP_S"
    restarted=$((restarted + 1))
    start_fake "$RUN_DIR/fake-phone-$((restarted + 1)).log"
    log "fake phone restarted at $((SECONDS - start_s)) s (log: $RUN_DIR/fake-phone-$((restarted + 1)).log)"
  fi
  if [ -n "$fake_pid" ] && ! kill -0 "$fake_pid" 2>/dev/null; then
    log "WARNING: the fake phone ended after $((SECONDS - start_s)) s of recording"
    fake_pid=""
  fi
  kill -0 "$rec_pid" 2>/dev/null || break
  sleep 1
done
stop_events
rec_st=0
wait "$rec_pid" || rec_st=$?
rec_pid=""
stop_load
grep -v -e '^stats_delta=' -e '^path=' "$RUN_DIR/.record.out" | tee -a "$RUN_DIR/obs-driver.log" || true
rec_path="$(sed -n 's/^path=//p' "$RUN_DIR/.record.out" | tail -n 1)"
sed -n 's/^stats_delta=//p' "$RUN_DIR/.record.out" | tail -n 1 >"$RUN_DIR/obs-stats.json"
rm -f "$RUN_DIR/.record.out"
[ "$rec_st" = 0 ] && [ -n "$rec_path" ] || fail "the recording failed (driver exit $rec_st)"
stop_fake
for f in "$RUN_DIR"/fake-phone*.log; do
  grep -E "^(session|streaming|done)" "$f" | sed "s/^/[av-sync-test] $(basename "$f" .log): /" || true
done
save_obs_log
save_ingest_log
fake_token=""
fake_key=""
if [ "$keep_obs" = 0 ]; then
  "$RIG" obs down >/dev/null 2>&1 || log "WARNING: rig.sh obs down failed"
  obs_started=0
fi

rec_name="$(basename "$rec_path")"
[[ "$rec_name" =~ ^swl-avsync-[0-9-]+\.mkv$ ]] || fail "unexpected recording name $rec_name"
[ -f "$REC_HOST_DIR/$rec_name" ] || fail "no recording at $REC_HOST_DIR/$rec_name"
rec="$RUN_DIR/$rec_name"
mv "$REC_HOST_DIR/$rec_name" "$rec"
python3 -I - "$RUN_DIR/obs-stats.json" "$obs_cpus" <<'PY' || true
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except (OSError, ValueError):
    sys.exit(0)
print(f"[av-sync-test] rig OBS during the recording ({d.get('wall_s')} s, CPUs {sys.argv[2] or '?'}): "
      f"render lagged {d.get('render_lagged')}/{d.get('render_total')} ({d.get('render_pct')} %), "
      f"output skipped {d.get('output_skipped')}/{d.get('output_total')} ({d.get('output_pct')} %), "
      f"samples [s, lagged, skipped] {d.get('samples')}")
PY
log "recording: $rec ($(du -h "$rec" | cut -f1)); logs in $RUN_DIR; $((SECONDS - t_start)) s so far"

# --- 4. analysis -------------------------------------------------------------------
if av_analyze_recording "$rec" "$RUN_DIR" "$SKIP_S"; then
  log "measurement done ($((SECONDS - t_start)) s)"
  exit 0
fi
log "FAIL: measurement did not work"
exit 1
