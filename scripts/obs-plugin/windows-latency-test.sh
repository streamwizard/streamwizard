#!/usr/bin/env bash
# SWIRL-101: glass-to-glass latency of the StreamWizard plugin source, from
# ONE OBS recording, compared with the latency the plugin logs (SWIRL-21
# method).
#
# Usage: scripts/obs-plugin/windows-latency-test.sh [--fake-phone | --phone]
#            [--fps 30|60] [--no-display] [--no-build] [--keep-stack] [--dry-run]
#        scripts/obs-plugin/windows-latency-test.sh --list-monitors [--no-build]
#        scripts/obs-plugin/windows-latency-test.sh --analyze <rec.mkv> [--obs-log <obs.log>]
#                                                    [--fake-phone]
#   --phone        the S24 films the coded sync video (made here if missing,
#                  %USERPROFILE%\swl\media\sync-coded-<S>s.mp4) playing full
#                  screen on the captured monitor and streams to
#                  <this PC's LAN IP>:7100 with the account's stream key
#   --fake-phone   (default) smoke test without a phone: the fake phone
#                  streams the sync fixture; there is no glass path, so only
#                  the plugin's logged latency and the plugin region's
#                  flashes are reported (the display capture is still in the
#                  scene, to check the monitor selection, unless --no-display)
#   --fps 30|60    OBS canvas/recording frame rate (default 30). 60 halves
#                  the resolution of the display side (16.7 ms) and of the
#                  plugin's tick rounding; the plugin reads OBS's frame rate
#                  and puts each 30 fps picture on the nearest 60 fps tick
#                  (shown twice). Costs more encode and capture load.
#   --no-display   no Display Capture in the scene (fake phone only)
#   --list-monitors  start the portable OBS, print the monitors a Display
#                  Capture offers (names for SWL_G2G_MONITOR), stop it
#   --no-build     use the existing BUILD_DIR/dist (default: cross-build first)
#   --keep-stack   leave the plugin test stack running at the end
#   --dry-run      check tools and print the plan; start nothing
#   --analyze <rec.mkv>  only the analysis, on an existing recording (results
#                  next to it, or in SWL_G2G_OUT_DIR); glass-to-glass unless
#                  --fake-phone is given; the plugin's number from --obs-log
#                  or the obs.log next to the recording
#
#   SWL_G2G_MONITOR          monitor name substring, or "#<i>" from
#                            --list-monitors (default "LG HDR 4K", the left
#                            monitor, as in the main OBS scene)
#   SWL_G2G_CAPTURE_METHOD   auto | dxgi | wgc (default: the source's default)
#   SWL_G2G_RECORD_S         recording length (default 180 phone, 60 fake phone)
#   SWL_G2G_LIVE_TIMEOUT_S   wait for the plugin source live (default 600 / 90)
#   SWL_G2G_VIDEO_S          length of the coded sync video (default 900)
#   SWL_G2G_PHONE_FPS        the phone feed's frame rate (default 30)
#   SWL_G2G_TOLERANCE_MS     PASS limit for |measured - reported| (default 33)
#   SWL_G2G_OUT_DIR          run dir (default ~/.cache/swl-g2g/runs/<time>)
#   SWL_SYNC_GO_FILE         phone only: once live, wait until this file exists
#                            before recording (time to aim the camera)
#   SWL_PLUGIN_TEST_PHONE_PORT  host UDP port for the phone (default 7100; 7000
#                            reuses the regular ingest's firewall rule after
#                            stopping swl-ingest-local)
#   SWL_SYNC_FIXTURE_SIZE, SWL_FAKE_PHONE_TO, SWL_REST_API_URL,
#   SWL_PLUGIN_TEST_USER, SWL_WIN_DIR, SWL_WS_PORT, BUILD_DIR, SWL_INGEST_ENV_FILE,
#   SWL_SUPABASE_DB          as in windows-av-sync-test.sh
#
# Steps: (build); fake phone: fixture + local credentials + build the
# example; phone: the coded sync video; portable OBS setup + fresh config +
# an "swl-latency" profile (Advanced output, MKV, x264 CRF 16, 1920x1080 at
# --fps) + plugin; plugin test stack up and a fresh one-shot session; start
# the portable OBS (own PID, websocket 4466); fake phone: start streaming;
# over obs-websocket (latency_test.ps1): scene with the plugin source on the
# LEFT half (muted, track 1) and the Display Capture on the RIGHT half,
# audio monitoring OFF on every input (checked; never turned on); wait for
# video; phone: wait for SWL_SYNC_GO_FILE; record SWL_G2G_RECORD_S; stop;
# close OBS; redact output keys from the portable OBS logs; then
# scripts/av-sync/glass-to-glass.py on the recording and the OBS log.
#
# Known error sources (the glass-to-glass number includes them, the
# plugin's capture timestamp -> OBS presentation number does not):
#   + the monitor's output lag (Display Capture grabs the composed frame
#     before the panel shows it)
#   + the camera's exposure/readout relative to its sensor timestamp
#   - the display capture's wait for the next OBS tick (half a frame on
#     average: 16.7 ms at 30 fps, 8.3 ms at 60 fps; shortens the measurement)
# A constant gap between the numbers is expected from these; see
# scripts/obs-plugin/latency-test.md.
#
# Exit 0 when the measurement worked and the comparison did not FAIL (or the
# plugin's number is not in the log yet); 3 when it FAILs; 4 when it passed
# but OBS had to be killed at the end (an exit hang, SWIRL-105); 1 when the
# measurement did not work. Never prints a secret or key; touches no other
# OBS and no other container.
set -euo pipefail

SWL_LOG_TAG=latency-test
mode=fake
mode_set=0
build=1
keep_stack=0
dry_run=0
list_monitors=0
no_display=0
fps="${SWL_G2G_FPS:-30}"
analyze_only=""
analyze_log=""
while [ $# -gt 0 ]; do
  arg="$1"
  shift
  case "$arg" in
    --analyze) analyze_only="${1:?--analyze needs a recording}"; shift ;;
    --obs-log) analyze_log="${1:?--obs-log needs a file}"; shift ;;
    --fake-phone) mode=fake; mode_set=1 ;;
    --phone) mode=phone; mode_set=1 ;;
    --fps) fps="${1:?--fps needs 30 or 60}"; shift ;;
    --no-display) no_display=1 ;;
    --list-monitors) list_monitors=1 ;;
    --no-build) build=0 ;;
    --keep-stack) keep_stack=1 ;;
    --dry-run) dry_run=1 ;;
    -h | --help) sed -n '2,80p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

# shellcheck source=scripts/obs-plugin/windows-common.sh
. "$(dirname "${BASH_SOURCE[0]}")/windows-common.sh"

[[ "$fps" = 30 || "$fps" = 60 ]] || swl_die "--fps must be 30 or 60"
if [ "$no_display" = 1 ] && [ "$mode" = phone ]; then swl_die "--no-display needs --fake-phone"; fi
if [ "$mode" = fake ]; then
  RECORD_S="${SWL_G2G_RECORD_S:-60}"
  LIVE_TIMEOUT_S="${SWL_G2G_LIVE_TIMEOUT_S:-90}"
else
  RECORD_S="${SWL_G2G_RECORD_S:-180}"
  LIVE_TIMEOUT_S="${SWL_G2G_LIVE_TIMEOUT_S:-600}"
fi
[[ "$RECORD_S" =~ ^[0-9]+$ && "$RECORD_S" -ge 20 ]] || swl_die "SWL_G2G_RECORD_S must be an integer >= 20"
[[ "$LIVE_TIMEOUT_S" =~ ^[0-9]+$ && "$LIVE_TIMEOUT_S" -ge 10 ]] || swl_die "SWL_G2G_LIVE_TIMEOUT_S must be an integer >= 10"
MONITOR="${SWL_G2G_MONITOR:-LG HDR 4K}"
case "${SWL_G2G_CAPTURE_METHOD:-}" in
  "") METHOD=-1 ;;
  auto) METHOD=0 ;;
  dxgi) METHOD=1 ;;
  wgc) METHOD=2 ;;
  *) swl_die "SWL_G2G_CAPTURE_METHOD must be auto, dxgi or wgc" ;;
esac
VIDEO_S="${SWL_G2G_VIDEO_S:-900}"
[[ "$VIDEO_S" =~ ^[0-9]+$ && "$VIDEO_S" -ge 60 ]] || swl_die "SWL_G2G_VIDEO_S must be an integer >= 60"
PHONE_FPS="${SWL_G2G_PHONE_FPS:-30}"
TOLERANCE_MS="${SWL_G2G_TOLERANCE_MS:-33}"
FIXTURE_SIZE="${SWL_SYNC_FIXTURE_SIZE:-1920x1080}"
FIXTURE_S=160
FAKE_LOOPS=$(((LIVE_TIMEOUT_S + RECORD_S + 30) / FIXTURE_S + 1))
FAKE_TO="${SWL_FAKE_PHONE_TO:-127.0.0.1:7100}"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/swl-g2g"
RUN_DIR="${SWL_G2G_OUT_DIR:-$CACHE/runs/$(date +%Y%m%d-%H%M%S)}"
PORTABLE="$REPO_ROOT/scripts/obs-plugin/windows-portable-obs.sh"
STACK="$REPO_ROOT/scripts/obs-plugin/plugin-test-stack.sh"
stack() { env -u SWL_REST_API_URL -u SWL_ACCESS_TOKEN -u SWL_STREAM_KEY "$STACK" "$@"; }
FIXTURE="$REPO_ROOT/scripts/av-sync/make-sync-fixture.sh"
SYNC_VIDEO="$REPO_ROOT/scripts/av-sync/make-sync-video.sh"
AUTH="$REPO_ROOT/scripts/av-sync/local-fake-phone-auth.py"
G2G="$REPO_ROOT/scripts/av-sync/glass-to-glass.py"
PS_SRC="$REPO_ROOT/scripts/obs-plugin/windows/latency_test.ps1"
SECRETS="$REPO_ROOT/infra/docker/plugin-test/.secrets"
KEYS_WIN="$WIN_TEST_DIR/swl-latency-output-keys.txt"
REC_WIN_DIR="$WIN_TEST_DIR/latency"
MEDIA_WIN_DIR="$SWL_WIN_DIR/media"
CODED_VIDEO="$MEDIA_WIN_DIR/sync-coded-${VIDEO_S}s.mp4"
PROFILE=swl-latency
PLUGIN_SOURCE=swl-latency-plugin
EXE_WIN=""

# Analysis of one recording (+ the OBS log of the run, if any).
analyze_recording() {
  local rec="$1" dir="$2" log="${3:-}" m="$4"
  local -a args=("$rec" --phone-fps "$PHONE_FPS" --tolerance-ms "$TOLERANCE_MS"
    --json "$dir/g2g.json" --pairs-csv "$dir/g2g-pairs.csv")
  [ -n "$log" ] && [ -f "$log" ] && args+=(--obs-log "$log" --source "$PLUGIN_SOURCE")
  [ "$m" = fake ] && args+=(--phone-only)
  local -a ps=(1)
  swl_log "analysing $rec"
  {
    python3 -I "$G2G" "${args[@]}" 2>&1 | tee "$dir/g2g.txt"
    ps=("${PIPESTATUS[@]}")
  } || true
  swl_log "details: $dir/g2g.txt, g2g.json, g2g-pairs.csv"
  return "${ps[0]}"
}

# --- preflight ----------------------------------------------------------------
for tool in docker python3 ffmpeg ffprobe; do
  command -v "$tool" >/dev/null 2>&1 || swl_die "$tool not found"
done
[ "$mode" = phone ] || command -v cargo >/dev/null 2>&1 || swl_die "cargo not found"
[ -f "$PS_SRC" ] || swl_die "no $PS_SRC"

if [ "$dry_run" = 1 ]; then
  cat <<EOF
[latency-test] dry run, mode $mode; nothing is started
  build plugin        $([ "$build" = 1 ] && echo "yes (windows-cross-build.sh)" || echo "no, $BUILD_DIR/dist")
  portable OBS        $(swl_winpath "$PORTABLE_EXE") (websocket $SWL_WS_PORT), config reset, profile $PROFILE
  stack               swl-plugin-test: UDP 7001 plugin, ${SWL_PLUGIN_TEST_PHONE_PORT:-7100} phone (host side)
  scene               left: StreamWizard source (muted, track 1)
                      right: $([ "$no_display" = 1 ] && echo "nothing (--no-display)" || echo "Display Capture of '$MONITOR' (method ${SWL_G2G_CAPTURE_METHOD:-default})")
  canvas              1920x1080 at $fps fps
  stream              $([ "$mode" = fake ] && echo "fake phone -> $FAKE_TO, fixture $FIXTURE_SIZE ${FIXTURE_S} s x $FAKE_LOOPS" || echo "real phone -> <LAN IP>:${SWL_PLUGIN_TEST_PHONE_PORT:-7100}, filming $(swl_winpath "$CODED_VIDEO")")
  live timeout        $LIVE_TIMEOUT_S s$([ "$mode" = phone ] && [ -n "${SWL_SYNC_GO_FILE:-}" ] && echo ", then wait for $SWL_SYNC_GO_FILE")
  recording           $RECORD_S s, MKV, into $(swl_winpath "$REC_WIN_DIR"), then moved to $RUN_DIR
  analysis            glass-to-glass.py $([ "$mode" = fake ] && echo "--phone-only (no glass path)" || echo "left = phone, right = display") --phone-fps $PHONE_FPS, plugin latency from the OBS log, PASS within $TOLERANCE_MS ms
EOF
  exit 0
fi

if [ -n "$analyze_only" ]; then
  [ -f "$analyze_only" ] || swl_die "no recording $analyze_only"
  out_dir="${SWL_G2G_OUT_DIR:-$(dirname "$(realpath "$analyze_only")")}"
  mkdir -p "$out_dir"
  log="$analyze_log"
  [ "$mode_set" = 1 ] || mode=phone
  [ -z "$log" ] && [ -f "$(dirname "$analyze_only")/obs.log" ] && log="$(dirname "$analyze_only")/obs.log"
  st=0
  analyze_recording "$analyze_only" "$out_dir" "$log" "$mode" || st=$?
  exit "$st"
fi

obs_pid=""
fake_pid=""
fake_token=""
fake_key=""
stop_result=""
stack_started=0
start_fake() {
  (cd "$REPO_ROOT" && SWL_ACCESS_TOKEN="$fake_token" SWL_STREAM_KEY="$fake_key" exec cargo run -q -p ingest \
    --example fake-phone -- --to "$FAKE_TO" --video "$fixture_video" --audio "$fixture_audio" \
    --loop "$FAKE_LOOPS") >"$1" 2>&1 &
  fake_pid=$!
}
stop_fake() {
  [ -n "$fake_pid" ] || return 0
  if kill -0 "$fake_pid" 2>/dev/null; then
    kill -INT "$fake_pid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$fake_pid" 2>/dev/null || break; sleep 0.25; done
    kill -KILL "$fake_pid" 2>/dev/null || true
  fi
  wait "$fake_pid" 2>/dev/null || true
  fake_pid=""
}
stop_obs() {
  [ -n "$obs_pid" ] || return 0
  local out
  out="$(swl_ps obs_process.ps1 -Action stop -Exe "$EXE_WIN" -ObsPid "$obs_pid" -GraceS 20)" || {
    echo "$out"
    swl_log "WARNING: stopping PID $obs_pid failed"
  }
  grep -v '^stop=' <<<"$out" || true
  stop_result="$(sed -n 's/^stop=//p' <<<"$out")"
  swl_log "OBS PID $obs_pid stopped: ${stop_result:-unknown}"
  obs_pid=""
}
# Replace every occurrence of the account's output keys in the portable OBS
# logs by a 4-character prefix (as windows-av-sync-test.sh). Keys come from
# the 0600 file, not argv.
redact_obs_logs() {
  [ -f "$SECRETS/output-keys.txt" ] || return 0
  [ -d "$PORTABLE_CONFIG/logs" ] || return 0
  python3 -I - "$SECRETS/output-keys.txt" "$PORTABLE_CONFIG/logs" "$PORTABLE_CONFIG/crashes" <<'PY' || swl_log "WARNING: log redaction failed"
import os, sys
keys = [k.strip() for k in open(sys.argv[1]) if k.strip()]
hits = 0
for d in sys.argv[2:]:
    if not os.path.isdir(d):
        continue
    for name in os.listdir(d):
        p = os.path.join(d, name)
        if not os.path.isfile(p):
            continue
        data = open(p, "rb").read()
        new = data
        for k in keys:
            new = new.replace(k.encode(), k[:4].encode() + "…".encode())
        if new != data:
            hits += sum(data.count(k.encode()) for k in keys)
            with open(p, "wb") as f:
                f.write(new)
print(f"[latency-test] portable OBS logs: {hits} output key occurrence(s) redacted")
PY
}
cleanup() {
  stop_fake
  stop_obs
  redact_obs_logs
  rm -f "$KEYS_WIN"
  if [ "$stack_started" = 1 ]; then
    rm -f "$SECRETS/output-keys.txt"
    if [ "$keep_stack" = 0 ]; then
      stack down >/dev/null 2>&1 || swl_log "WARNING: stack down failed"
    fi
  fi
}
trap cleanup EXIT

obs_log() {
  local f
  f="$(ls -t "$PORTABLE_CONFIG"/logs/*.txt 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] && tr -d '\r' <"$f"
}

fail() {
  swl_log "FAIL: $*"
  stop_fake
  stop_obs
  redact_obs_logs
  if [ -n "$(obs_log)" ]; then
    swl_log "--- last 40 lines of the OBS log ---"
    obs_log | tail -n 40
  fi
  exit 1
}

# Runs latency_test.ps1 (copied to WIN_TEST_DIR: Windows PowerShell does not
# run scripts from \\wsl.localhost reliably); CR stripped, its exit status.
lat_ps() {
  local -a st=(1)
  mkdir -p "$WIN_TEST_DIR"
  install -m 0644 "$PS_SRC" "$WIN_TEST_DIR/latency_test.ps1"
  {
    (
      cd "$WIN_TEST_DIR"
      powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass \
        -File "$(swl_winpath "$WIN_TEST_DIR/latency_test.ps1")" -Port "$SWL_WS_PORT" -ObsPid "$obs_pid" "$@"
    ) | tr -d '\r'
    st=("${PIPESTATUS[@]}")
  } || true
  return "${st[0]}"
}

# The portable OBS profile, written before OBS starts (output mode and
# container are read only at startup).
write_profile() {
  local dir="$PORTABLE_CONFIG/basic/profiles/$PROFILE"
  mkdir -p "$dir" "$REC_WIN_DIR"
  cat >>"$PORTABLE_CONFIG/user.ini" <<EOF

[Basic]
Profile=$PROFILE
ProfileDir=$PROFILE
EOF
  cat >"$dir/basic.ini" <<EOF
[General]
Name=$PROFILE

[Video]
BaseCX=1920
BaseCY=1080
OutputCX=1920
OutputCY=1080
FPSType=0
FPSCommon=$fps

[Audio]
SampleRate=48000
ChannelSetup=Stereo

[Output]
Mode=Advanced
FilenameFormatting=swl-latency-%CCYY%MM%DD-%hh%mm%ss

[AdvOut]
RecType=Standard
RecFormat2=mkv
RecTracks=1
RecEncoder=obs_x264
RecFilePath=$(swl_winpath "$REC_WIN_DIR")
RecFileNameWithoutSpace=true
RecRB=false
Track1Bitrate=160
EOF
  # CRF 16, keyframe every second: flat black/white frames stay exact.
  cat >"$dir/recordEncoder.json" <<'EOF'
{"rate_control": "CRF", "crf": 16, "keyint_sec": 1, "preset": "veryfast", "profile": "high", "tune": "", "x264opts": ""}
EOF
  swl_log "profile $PROFILE: Advanced output, MKV track 1, x264 CRF 16, 1920x1080 $fps fps"
}

start_portable_obs() {
  swl_ps obs_process.ps1 -Action preflight -Exe "$EXE_WIN" -Port "$SWL_WS_PORT" ||
    swl_die "preflight failed: the portable OBS runs already or port $SWL_WS_PORT is taken"
  local out
  out="$(swl_ps obs_process.ps1 -Action start -Exe "$EXE_WIN")" || swl_die "start failed: $out"
  obs_pid="$(sed -n 's/^pid=\([0-9][0-9]*\)$/\1/p' <<<"$out")"
  [ -n "$obs_pid" ] || swl_die "no PID from start: $out"
  swl_log "started the portable OBS: PID $obs_pid"
}

# --- monitor list only ------------------------------------------------------------
if [ "$list_monitors" = 1 ]; then
  if [ "$build" = 1 ]; then "$REPO_ROOT/scripts/obs-plugin/windows-cross-build.sh"; fi
  "$PORTABLE" setup
  EXE_WIN="$(swl_winpath "$PORTABLE_EXE")"
  "$PORTABLE" reset-config
  "$PORTABLE" install
  start_portable_obs
  lat_ps -Action list-monitors || fail "listing the monitors failed"
  stop_obs
  swl_log "pick one with SWL_G2G_MONITOR='<part of the name>' or SWL_G2G_MONITOR='#<i>'"
  exit 0
fi

mkdir -p "$RUN_DIR"
swl_log "run dir: $RUN_DIR"
swl_log "mode: $([ "$mode" = fake ] && echo "fake phone (smoke test, no glass path)" || echo "phone (glass-to-glass)"), $fps fps"

# --- 1. build, media, credentials -----------------------------------------------
if [ "$build" = 1 ]; then
  "$REPO_ROOT/scripts/obs-plugin/windows-cross-build.sh"
fi
fixture_video=""
fixture_audio=""
if [ "$mode" = fake ]; then
  fx="$("$FIXTURE" --size "$FIXTURE_SIZE" --duration "$FIXTURE_S")" || swl_die "fixture failed"
  grep '^\[sync-fixture\]' <<<"$fx" || true
  fixture_video="$(sed -n 's/^video=//p' <<<"$fx")"
  fixture_audio="$(sed -n 's/^audio=//p' <<<"$fx")"
  [ -f "$fixture_video" ] && [ -f "$fixture_audio" ] || swl_die "no fixture files"
  swl_log "fixture: $fixture_video + $fixture_audio"
  # SWL_ACCESS_TOKEN, SWL_STREAM_KEY, SWL_REST_API_URL: only via fd 3, into env.
  exports="$(python3 -I "$AUTH" --export-fd 3 3>&1 >/dev/null)" || swl_die "no local fake-phone credentials"
  eval "$exports"
  unset exports
  fake_token="$SWL_ACCESS_TOKEN"
  fake_key="$SWL_STREAM_KEY"
  unset SWL_ACCESS_TOKEN SWL_STREAM_KEY
  (cd "$REPO_ROOT" && cargo build -q -p ingest --example fake-phone) || swl_die "fake-phone build failed"
else
  if [ ! -f "$CODED_VIDEO" ]; then
    mkdir -p "$CACHE" "$MEDIA_WIN_DIR"
    swl_log "making the coded sync video ($VIDEO_S s; a few minutes, once)"
    "$SYNC_VIDEO" --code "$CACHE/sync-coded-${VIDEO_S}s.mp4" "$VIDEO_S" >/dev/null 2>&1 || swl_die "make-sync-video.sh --code failed"
    install -m 0644 "$CACHE/sync-coded-${VIDEO_S}s.mp4" "$CODED_VIDEO"
  fi
  swl_log "sync video: $(swl_winpath "$CODED_VIDEO")"
fi

# --- 2. portable OBS, profile, plugin, stack, session ---------------------------
"$PORTABLE" setup
EXE_WIN="$(swl_winpath "$PORTABLE_EXE")"
"$PORTABLE" reset-config
write_profile
"$PORTABLE" install
stack_started=1
stack up
stack session
ingest_id="$(stack id)"
[ -n "$ingest_id" ] || fail "no ingest container"
mkdir -p "$WIN_TEST_DIR"
install -m 0600 "$SECRETS/output-keys.txt" "$KEYS_WIN"

# --- 3. OBS ---------------------------------------------------------------------
start_portable_obs

# --- 4. stream, scene, live -------------------------------------------------------
if [ "$mode" = fake ]; then
  swl_log "fake phone -> $FAKE_TO, $FAKE_LOOPS x $FIXTURE_S s (log: $RUN_DIR/fake-phone.log)"
  start_fake "$RUN_DIR/fake-phone.log"
else
  swl_log ">>> play $(swl_winpath "$CODED_VIDEO") full screen on the monitor '$MONITOR'"
  swl_log ">>> (keep this OBS window on another monitor), point the S24 at it and start the stream:"
  swl_log ">>> ingest <LAN IP>:${SWL_PLUGIN_TEST_PHONE_PORT:-7100}, the account's stream key; waiting up to $LIVE_TIMEOUT_S s"
fi
lat_ps -Action prepare -KeysFile "$(swl_winpath "$KEYS_WIN")" -RecDir "$(swl_winpath "$REC_WIN_DIR")" \
  -Fps "$fps" -Monitor "$MONITOR" -CaptureMethod "$METHOD" -NoDisplay "$no_display" -LiveTimeoutS "$LIVE_TIMEOUT_S" ||
  fail "websocket setup or live wait failed$([ "$mode" = fake ] && echo "; fake phone log: $RUN_DIR/fake-phone.log")"
if [ -n "$fake_pid" ] && ! kill -0 "$fake_pid" 2>/dev/null; then
  fail "the fake phone exited early: $(tail -n 3 "$RUN_DIR/fake-phone.log")"
fi
sleep 3

# --- 5. record ------------------------------------------------------------------
if [ "$mode" = phone ] && [ -n "${SWL_SYNC_GO_FILE:-}" ]; then
  swl_log "live; aim the camera, then create $SWL_SYNC_GO_FILE to start recording"
  until [ -e "$SWL_SYNC_GO_FILE" ]; do sleep 1; done
fi
lat_ps -Action record-start || fail "recording did not start"
swl_log "recording $RECORD_S s"
end=$((SECONDS + RECORD_S))
while [ "$SECONDS" -lt "$end" ]; do
  if [ -n "$fake_pid" ] && ! kill -0 "$fake_pid" 2>/dev/null; then
    swl_log "WARNING: the fake phone ended after $((RECORD_S - end + SECONDS)) s of recording"
    break
  fi
  sleep 1
done
stop_out="$(lat_ps -Action record-stop)" || { echo "$stop_out"; fail "recording did not stop"; }
grep -v '^path=' <<<"$stop_out" || true
rec_win="$(sed -n 's/^path=//p' <<<"$stop_out")"
stop_fake
unset fake_token fake_key
[ -f "$RUN_DIR/fake-phone.log" ] && grep -E "^(session|streaming|done)" "$RUN_DIR/fake-phone.log" | sed 's/^/[latency-test] fake phone: /' || true
stop_obs
exit_hang=0
[ "$stop_result" = graceful ] || { swl_log "FAIL: OBS did not exit by itself ($stop_result), see the window lines above"; exit_hang=1; }
redact_obs_logs

rec_wsl="$(wslpath -u "$rec_win")"
[ -f "$rec_wsl" ] || fail "no recording at $rec_win"
rec="$RUN_DIR/$(basename "$rec_wsl")"
cp "$rec_wsl" "$rec" && rm -f "$rec_wsl"
obs_log >"$RUN_DIR/obs.log" || true
docker logs "$ingest_id" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' >"$RUN_DIR/ingest.log" || true
swl_log "recording: $rec ($(du -h "$rec" | cut -f1)); logs in $RUN_DIR"

# --- 6. analysis ------------------------------------------------------------------
st=0
analyze_recording "$rec" "$RUN_DIR" "$RUN_DIR/obs.log" "$mode" || st=$?
case "$st" in
  0) swl_log "measurement done" ;;
  3) swl_log "measurement done; the comparison FAILED" ;;
  *) swl_log "FAIL: measurement did not work" ;;
esac
[ "$st" != 0 ] || [ "$exit_hang" = 0 ] || st=4
exit "$st"
