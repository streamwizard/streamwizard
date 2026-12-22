#!/usr/bin/env bash
# SWIRL-27 on Windows: A/V sync of the StreamWizard plugin source
# against the SRT Media Source, from the SAME phone frames in ONE OBS
# recording.
#
# Usage: scripts/obs-plugin/windows-av-sync-test.sh [--fake-phone | --phone | --srt-sender | --srt-app]
#                                                   [--no-build] [--keep-stack] [--no-obs] [--dry-run]
#   --fake-phone   (default) stream the sync fixture (make-sync-fixture.sh)
#                  with the fake phone to the plugin test stack's UDP 7100
#   --phone        start no stream: wait for a real phone (the S24 filming
#                  the sync video, make-sync-video.sh, full screen) to stream
#                  to <this PC's LAN IP>:7100 with the account's stream key
#   --srt-sender   (SWIRL-165) an ffmpeg SRT sender (the coded sync video as
#                  MPEG-TS, H.264 1080p30 -bf 0, AAC 48 kHz, pre-encoded once,
#                  streamed with -c copy) into an SRT input on 127.0.0.1,
#                  authorized at the local rest-api stand-in
#                  (control-standin.py). By default (SWL_SYNC_SRT_INGEST=wsl)
#                  that is an ingest process of this script in WSL, no Docker,
#                  no fixed port of the Docker stacks (see "WSL ingest" below).
#                  The plugin source (left,
#                  track 1) and the SRT Media Source (right, track 2) show the
#                  same feed. Besides analyze.py: freezes.py per half, the
#                  relative delay of the halves (glass-to-glass.py), the
#                  plugin's logged latency and the ingest's scheduler numbers
#   --srt-app      like --srt-sender without ffmpeg: wait for an SRT app (IRL
#                  Pro, Larix on the S24 filming the sync video) on the SRT
#                  input. A phone cannot reach a UDP port in WSL (NAT), so this
#                  mode keeps the Docker plugin test stack (SWL_SYNC_SRT_INGEST=
#                  docker, the default here): it needs the `stack` lock and you
#                  at the machine. Needs SWL_SRT_INPUT_PUBLISH_IP=<this PC's LAN
#                  IP> (the Windows firewall rule and port publishing are
#                  yours); the URL and stream id for the app go into a 0600
#                  file whose path is printed, never into the log
#   --no-build     use the existing BUILD_DIR/dist and the existing ingest
#                  binary (default: cross-build the plugin first; with a WSL
#                  ingest, also build it)
#   --keep-stack   leave the plugin test stack running at the end (Docker
#                  ingest only)
#   --no-obs       --srt-sender with a WSL ingest only: bring up the ingest,
#                  the stand-in and the ffmpeg sender, wait SWL_SYNC_NO_OBS_S
#                  (default 15) s, check the ingest log (SRT session authorized,
#                  plugin feed demuxes), clean up. Touches no OBS, no plugin,
#                  no Windows file; the build of the plugin is skipped
#   --dry-run      check tools and print the plan; start nothing
#   --analyze <rec.mkv>  only the analysis step, on an existing recording
#                  (results next to it, or in SWL_SYNC_OUT_DIR)
#
#   SWL_SYNC_RECORD_S        recording length (default 120 fake phone and SRT
#                            sender, 180 phone and SRT app)
#   SWL_SYNC_SRT_INGEST      wsl (default for --srt-sender) or docker (the old
#                            plugin test stack; the only choice for --srt-app)
#   WSL ingest (SWL_SYNC_SRT_INGEST=wsl): the script builds (nice -n 19,
#   CARGO_BUILD_JOBS=8) and starts `target/<profile>/ingest serve` as its own
#   process, dummy rest-api settings, no Supabase, no Docker. Ports, all in
#   7150..7199, checked free with ss (else abort), overridable:
#     SWL_WSL_PLUGIN_PORT 7150 (UDP, plugin; bound on the WSL IP so the
#     Windows OBS reaches it), SWL_SRT_INPUT_PORT 7160 (UDP, 127.0.0.1),
#     SWL_WSL_SRT_OUT_PORT 7170 (UDP, Media Source; WSL IP), SWL_WSL_PHONE_PORT
#     7180 (UDP, 127.0.0.1, unused), SWL_CONTROL_STANDIN_PORT 7190 (TCP,
#     127.0.0.1). The WSL IP is the first of `hostname -I` (SWL_WSL_IP).
#     SWL_SYNC_INGEST_PROFILE   release (default) or debug
#   The run's credentials (dev plugin session, control secret, stream key and
#   a random output key) live in a 0700 dir inside the run dir and are
#   removed on exit; the dev-connection.json goes into the portable OBS config.
#   SWL_SYNC_SRT_VIDEO_HOLE  --srt-sender: <start s>+<len s>, e.g. 40+10: the
#                            sender's video has no frames from start to
#                            start+len (stream time) while the audio goes on,
#                            a keyframe right after; checked with ffprobe
#   SWL_SRT_INGRESS_LATENCY_MS  the SRT input's receive latency and the
#                            sender's latency= (default 4000)
#   SWL_SRT_PLUGIN_HOLD_MS   the ingest's SRT plugin feed hold (default 100)
#   SWL_SRT_INPUT_PUBLISH_IP, SWL_SRT_INPUT_PORT   host address and UDP port
#                            of the SRT input (Docker: 127.0.0.1, 8888; WSL
#                            ingest: 127.0.0.1, 7160)
#   SWL_CONTROL_STANDIN_BIND, SWL_CONTROL_STANDIN_PORT   where the ingest-
#                            control stand-in listens (Docker: 127.0.0.1, 8787,
#                            the container reaches it as host.docker.internal;
#                            WSL ingest: 127.0.0.1, 7190)
#   SWL_SYNC_RESTART_AT_S    fake phone only (one time, or a comma-separated rising
#                            list for several reconnects): stop the stream this many seconds
#                            into the recording and start a new one (new
#                            session) SWL_SYNC_RESTART_GAP_S later (default 8):
#                            the feed goes offline and live again mid-recording
#   SWL_SYNC_FAKE_ARGS       fake phone only (SWIRL-188): extra fake-phone
#                            arguments, split on blanks and appended to its
#                            command line, also after a restart, e.g.
#                            "--clock-ppm 80" or "--outage 210+8" (see
#                            `cargo run -p ingest --example fake-phone -- --help`).
#                            Not the options the script sets itself (--to,
#                            --video, --audio, --loop, --fps,
#                            --video-ts-jitter-us). Default: none
#   SWL_SYNC_EVENTS          (SWIRL-188) path of an executable started in the
#                            background when the recording starts, with three
#                            arguments: the ingest container id (- for a WSL
#                            ingest), the phone's UDP port inside it (7100 in
#                            the Docker stack) and the run dir. Its output goes
#                            to <run dir>/events.log. When the recording time
#                            is over it gets SIGTERM if still running and the
#                            script waits for it (also on a failed run), e.g.
#                            scripts/av-sync/scenario-events.sh. Default: none
#   SWL_SYNC_SECOND_PLUGIN   1 (SWIRL-190): a second StreamWizard source
#                            'swl-avsync-plugin2' with the same output key (a
#                            second slot on the same plugin connection), tiny
#                            in a corner, audio on track 3 (not recorded).
#                            The measured sources stay as they are. Default 0
#   SWL_SYNC_FAULTS          with SWL_SYNC_SECOND_PLUGIN=1 and a plugin built
#                            with fault injection (SWL_CORE_FEATURES=
#                            fault-injection, tests only): a comma-separated
#                            rising list of <s>:<setting>=<ms> set on the
#                            second source at that second of the recording,
#                            setting = fault_decode_stall_ms (one stall) or
#                            fault_decode_delay_ms (every picture that much
#                            later, until set to 0), e.g.
#                            "60:fault_decode_stall_ms=400,120:fault_decode_delay_ms=150"
#   SWL_SYNC_PLUGIN_TRACE    1: the three frame timing traces of the run
#                            (SWIRL-194; default 0, nothing changes): the
#                            portable OBS starts with SWL_PLUGIN_TRACE_DIR set
#                            to <Windows test dir>\plugin-trace\<run id>
#                            (the plugin's trace, one file per plugin
#                            connection), copied to <run dir>/plugin-trace/
#                            after OBS has stopped; the ingest writes its
#                            packet trace (SWL_TRACE_DIR) into <run dir>/
#                            ingest-trace/ (Docker stack: a bind mount,
#                            plugin-test-stack.sh SWL_PLUGIN_TEST_TRACE_DIR;
#                            WSL ingest: directly); the fake phone gets
#                            --trace-dir <run dir>/phone-trace. At the end
#                            (after the stack is down) every phone trace is
#                            joined with the other two by
#                            scripts/trace/join-frames.py into <run dir>/
#                            join-<phone trace>.txt/.json. --phone: pull the
#                            app's trace from the phone yourself (printed)
#   Every run writes <run dir>/recording.env when the recording starts:
#   rec_start_epoch (Unix time, s) and stream_offset_s (seconds from the
#   first fake phone / SRT sender start to the recording start; empty in
#   phone and SRT app mode).
#   SWL_SYNC_LIVE_TIMEOUT_S  wait for both sources live (default 90 / 600)
#   SWL_PLUGIN_TEST_PHONE_PORT  host UDP port for the phone (default 7100; 7000
#                            reuses the regular ingest's firewall rule after
#                            `docker compose -f infra/docker/ingest/docker-compose.local.yml stop`)
#   SWL_SYNC_GO_FILE         phone only: once live, wait until this file exists
#                            before recording (time to aim the camera)
#   SWL_SYNC_OUT_DIR         run dir (default ~/.cache/swl-av-sync/runs/<time>)
#   SWL_SYNC_FIXTURE_SIZE    1920x1080 (default) or 1280x720
#   SWL_SYNC_FAKE_FPS        fake phone camera rate (default 30); e.g. 30.014
#                            like the S24 (SWIRL-101): the fixture is made at
#                            that rate (make-sync-fixture.sh --fps), as long
#                            as the run, and streamed once, not looped
#   SWL_SYNC_FAKE_JITTER_US  fake phone video timestamp jitter, +-us (default 0)
#   SWL_FAKE_PHONE_TO        fake phone target (default 127.0.0.1:7100; Docker
#                            Desktop binds the published port in WSL too)
#   SWL_SRT_BUFFERING_MB     media source network buffering (default 1)
#   SWL_SRT_EGRESS_LATENCY_MS  ingest SRT latency, also the URL's (default 300)
#   SWL_REST_API_URL         local rest-api (default http://localhost:8080)
#   SWL_PLUGIN_TEST_USER, SWL_WIN_DIR, BUILD_DIR, SWL_INGEST_ENV_FILE,
#   SWL_SUPABASE_DIR, SWL_SUPABASE_DB   see the other scripts
#
# Steps: (build); fake phone: fixture + local credentials
# (scripts/av-sync/local-fake-phone-auth.py, env only) + build the example;
# portable OBS setup + fresh config + an "swl-avsync" profile (Advanced
# output, MKV, x264 CRF 16, 1920x1080 30 fps) + plugin; plugin test stack
# up (project swl-plugin-test only: UDP 7001 plugin, 7100 phone, 9100 SRT)
# and a fresh one-shot session; start the portable OBS (own PID, websocket
# 4466); fake phone: start streaming (looped); over obs-websocket
# (av_sync_test.ps1): scene with the plugin source on the LEFT half (audio
# track 1 only) and, once that shows video, the SRT Media Source on the
# RIGHT half (track 2 only), audio monitoring OFF on every input (checked;
# never turned on); wait until both are live; record MKV tracks 1+2 for
# SWL_SYNC_RECORD_S; stop; close OBS; redact the output key from the
# portable OBS logs; then analyze.py on the left half + audio track 0 and
# on the right half + audio track 1, and print both side by side.
# av-sync-slew.py then takes the plugin's logged clock slew out of the
# plugin's drift (SWIRL-213: "after clock slew" in the table, "PASS with the
# clock slew" in plugin-analyze.txt, "pass" in plugin.json / summary.json).
#
# Exit 0 when the measurement worked (both paths >= 30 % of the expected
# flash/beep pairs), whatever the comparison says; 4 when it worked but OBS
# had to be killed at the end (an exit hang, SWIRL-105); 1 otherwise. Never prints
# a secret or key; touches no other OBS and no other container.
set -euo pipefail

SWL_LOG_TAG=av-sync-test
mode=fake
srt_kind=""
build=1
keep_stack=0
dry_run=0
no_obs=0
analyze_only=""
while [ $# -gt 0 ]; do
  arg="$1"
  shift
  case "$arg" in
    --analyze) analyze_only="${1:?--analyze needs a recording}"; shift ;;
    --fake-phone) mode=fake ;;
    --phone) mode=phone ;;
    --srt-sender) mode=srt; srt_kind=sender ;;
    --srt-app) mode=srt; srt_kind=app ;;
    --no-build) build=0 ;;
    --keep-stack) keep_stack=1 ;;
    --dry-run) dry_run=1 ;;
    --no-obs) no_obs=1 ;;
    -h | --help) sed -n '2,159p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

# shellcheck source=scripts/obs-plugin/windows-common.sh
. "$(dirname "${BASH_SOURCE[0]}")/windows-common.sh"

if [ "$mode" = fake ] || [ "$srt_kind" = sender ]; then
  RECORD_S="${SWL_SYNC_RECORD_S:-120}"
  LIVE_TIMEOUT_S="${SWL_SYNC_LIVE_TIMEOUT_S:-$([ "$srt_kind" = sender ] && echo 60 || echo 90)}"
else
  RECORD_S="${SWL_SYNC_RECORD_S:-180}"
  LIVE_TIMEOUT_S="${SWL_SYNC_LIVE_TIMEOUT_S:-600}"
fi
[[ "$RECORD_S" =~ ^[0-9]+$ && "$RECORD_S" -ge 20 ]] || swl_die "SWL_SYNC_RECORD_S must be an integer >= 20"
[[ "$LIVE_TIMEOUT_S" =~ ^[0-9]+$ && "$LIVE_TIMEOUT_S" -ge 10 ]] || swl_die "SWL_SYNC_LIVE_TIMEOUT_S must be an integer >= 10"
FIXTURE_SIZE="${SWL_SYNC_FIXTURE_SIZE:-1920x1080}"
FAKE_FPS="${SWL_SYNC_FAKE_FPS:-30}"
FAKE_JITTER_US="${SWL_SYNC_FAKE_JITTER_US:-0}"
[[ "$FAKE_FPS" =~ ^[0-9]+(\.[0-9]+)?$ && "$FAKE_JITTER_US" =~ ^[0-9]+$ ]] ||
  swl_die "SWL_SYNC_FAKE_FPS must be a number, SWL_SYNC_FAKE_JITTER_US an integer"
FIXTURE_S=160
# Loops of the fixture that cover the live wait, the recording and margin.
FAKE_LOOPS=$(((LIVE_TIMEOUT_S + RECORD_S + 30) / FIXTURE_S + 1))
if [ "$FAKE_FPS" != 30 ]; then
  # A camera-rate fixture does not loop seamlessly: one clip for the run.
  FIXTURE_S=$(((LIVE_TIMEOUT_S + RECORD_S + 30 + 7) / 8 * 8))
  FAKE_LOOPS=1
fi
FAKE_TO="${SWL_FAKE_PHONE_TO:-127.0.0.1:7100}"
RESTART_AT_S="${SWL_SYNC_RESTART_AT_S:-0}"
RESTART_GAP_S="${SWL_SYNC_RESTART_GAP_S:-8}"
# One time or a comma-separated, rising list of times (SWIRL-185: several
# reconnects in one recording).
[[ "$RESTART_AT_S" =~ ^[0-9]+(,[0-9]+)*$ && "$RESTART_GAP_S" =~ ^[0-9]+$ ]] || swl_die "SWL_SYNC_RESTART_AT_S (a number or a comma-separated list) / _GAP_S must be integers"
IFS=, read -r -a RESTART_LIST <<<"$RESTART_AT_S"
[ "${RESTART_LIST[0]}" -gt 0 ] || RESTART_LIST=()
RESTART_AT_S="${RESTART_LIST[0]:-0}"
if [ "$RESTART_AT_S" -gt 0 ] && [ "$mode" != fake ]; then swl_die "SWL_SYNC_RESTART_AT_S needs --fake-phone"; fi
# SWIRL-188: extra fake-phone arguments and the events hook.
fake_extra=()
if [ -n "${SWL_SYNC_FAKE_ARGS:-}" ]; then
  [ "$mode" = fake ] || swl_die "SWL_SYNC_FAKE_ARGS needs --fake-phone"
  read -r -a fake_extra <<<"$SWL_SYNC_FAKE_ARGS"
  for a in "${fake_extra[@]}"; do
    case "$a" in
      --to | --video | --audio | --loop | --fps | --video-ts-jitter-us) swl_die "SWL_SYNC_FAKE_ARGS: $a is set by this script" ;;
    esac
  done
fi
# SWIRL-194: the frame timing traces (phone, ingest, plugin) of the run.
TRACE="${SWL_SYNC_PLUGIN_TRACE:-0}"
case "$TRACE" in
  0 | 1) ;;
  *) swl_die "SWL_SYNC_PLUGIN_TRACE must be 0 or 1" ;;
esac
if [ "$TRACE" = 1 ]; then
  for a in ${fake_extra[@]+"${fake_extra[@]}"}; do
    [ "$a" != --trace-dir ] || swl_die "SWL_SYNC_FAKE_ARGS: --trace-dir is set by SWL_SYNC_PLUGIN_TRACE=1"
  done
fi
SECOND_PLUGIN="${SWL_SYNC_SECOND_PLUGIN:-0}"
case "$SECOND_PLUGIN" in
  0 | 1) ;;
  *) swl_die "SWL_SYNC_SECOND_PLUGIN must be 0 or 1" ;;
esac
FAULT_AT=()
FAULT_SET=()
FAULT_VAL=()
if [ -n "${SWL_SYNC_FAULTS:-}" ]; then
  [ "$SECOND_PLUGIN" = 1 ] || swl_die "SWL_SYNC_FAULTS needs SWL_SYNC_SECOND_PLUGIN=1"
  IFS=, read -r -a _faults <<<"$SWL_SYNC_FAULTS"
  for f in "${_faults[@]}"; do
    [[ "$f" =~ ^([0-9]+):(fault_decode_(stall|delay)_ms)=([0-9]+)$ ]] ||
      swl_die "SWL_SYNC_FAULTS: '$f' is not <s>:fault_decode_stall_ms|fault_decode_delay_ms=<ms>"
    [ "${#FAULT_AT[@]}" -eq 0 ] || [ "${BASH_REMATCH[1]}" -ge "${FAULT_AT[-1]}" ] || swl_die "SWL_SYNC_FAULTS: times must rise"
    FAULT_AT+=("${BASH_REMATCH[1]}")
    FAULT_SET+=("${BASH_REMATCH[2]}")
    FAULT_VAL+=("${BASH_REMATCH[4]}")
  done
  unset _faults
fi
EVENTS="${SWL_SYNC_EVENTS:-}"
if [ -n "$EVENTS" ]; then
  [ -f "$EVENTS" ] && [ -x "$EVENTS" ] || swl_die "SWL_SYNC_EVENTS is not an executable file: $EVENTS"
fi
# SRT sender / app mode (SWIRL-165). Which ingest takes the SRT sender: a
# process of this script in WSL (default for --srt-sender: no Docker, ports
# 7150..7199) or the Docker plugin test stack (the only way for --srt-app,
# because a phone cannot reach a UDP port in WSL on NAT).
SRT_INGEST=""
wsl_ingest=0
if [ "$mode" = srt ]; then
  SRT_INGEST="${SWL_SYNC_SRT_INGEST:-$([ "$srt_kind" = app ] && echo docker || echo wsl)}"
  case "$SRT_INGEST" in
    wsl) wsl_ingest=1 ;;
    docker) ;;
    *) swl_die "SWL_SYNC_SRT_INGEST must be wsl or docker" ;;
  esac
  if [ "$srt_kind" = app ] && [ "$wsl_ingest" = 1 ]; then
    swl_die "--srt-app needs the Docker stack (the phone cannot reach a UDP port in WSL): SWL_SYNC_SRT_INGEST=docker"
  fi
fi
if [ "$no_obs" = 1 ] && { [ "$wsl_ingest" = 0 ] || [ "$srt_kind" != sender ]; }; then
  swl_die "--no-obs needs --srt-sender with a WSL ingest"
fi
SRT_IN_LATENCY_MS="${SWL_SRT_INGRESS_LATENCY_MS:-4000}"
SRT_IN_IP="${SWL_SRT_INPUT_PUBLISH_IP:-127.0.0.1}"
CONTROL_BIND="${SWL_CONTROL_STANDIN_BIND:-127.0.0.1}"
if [ "$wsl_ingest" = 1 ]; then
  SRT_IN_PORT="${SWL_SRT_INPUT_PORT:-7160}"
  CONTROL_PORT="${SWL_CONTROL_STANDIN_PORT:-7190}"
  PLUGIN_PORT="${SWL_WSL_PLUGIN_PORT:-7150}"
  PHONE_PORT="${SWL_WSL_PHONE_PORT:-7180}"
  SRT_PORT="${SWL_WSL_SRT_OUT_PORT:-7170}"
  SRT_IN_IP=127.0.0.1
  INGEST_PROFILE="${SWL_SYNC_INGEST_PROFILE:-release}"
  case "$INGEST_PROFILE" in release | debug) ;; *) swl_die "SWL_SYNC_INGEST_PROFILE must be release or debug" ;; esac
  INGEST_BIN="$REPO_ROOT/target/$INGEST_PROFILE/ingest"
else
  SRT_IN_PORT="${SWL_SRT_INPUT_PORT:-8888}"
  CONTROL_PORT="${SWL_CONTROL_STANDIN_PORT:-8787}"
  SRT_PORT=9100
fi
NO_OBS_S="${SWL_SYNC_NO_OBS_S:-15}"
[[ "$NO_OBS_S" =~ ^[0-9]+$ && "$NO_OBS_S" -ge 5 ]] || swl_die "SWL_SYNC_NO_OBS_S must be an integer >= 5"
HOLE="${SWL_SYNC_SRT_VIDEO_HOLE:-}"
hole_start=""
hole_len=""
if [ "$mode" = srt ]; then
  [[ "$SRT_IN_LATENCY_MS" =~ ^[0-9]+$ && "$SRT_IN_LATENCY_MS" -ge 20 && "$SRT_IN_LATENCY_MS" -le 20000 ]] ||
    swl_die "SWL_SRT_INGRESS_LATENCY_MS must be 20..20000"
  [[ "$SRT_IN_PORT" =~ ^[0-9]+$ && "$CONTROL_PORT" =~ ^[0-9]+$ ]] || swl_die "SWL_SRT_INPUT_PORT / SWL_CONTROL_STANDIN_PORT must be numbers"
  if [ "$wsl_ingest" = 1 ]; then
    for p in "$PLUGIN_PORT" "$PHONE_PORT" "$SRT_PORT"; do
      [[ "$p" =~ ^[0-9]+$ ]] || swl_die "SWL_WSL_PLUGIN_PORT / _PHONE_PORT / _SRT_OUT_PORT must be numbers"
    done
    # Never the fixed ports of the Docker stacks or of other runs.
    for p in "$PLUGIN_PORT" "$PHONE_PORT" "$SRT_PORT" "$SRT_IN_PORT" "$CONTROL_PORT"; do
      case "$p" in
        7000 | 7001 | 7100 | 7210 | 8787 | 8888 | 9000 | 9100 | 9210) swl_die "port $p belongs to another stack or run; use 7150..7199" ;;
      esac
    done
    [ "$(printf '%s\n' "$PLUGIN_PORT" "$PHONE_PORT" "$SRT_PORT" "$SRT_IN_PORT" "$CONTROL_PORT" | sort -u | wc -l)" = 5 ] ||
      swl_die "the WSL ingest ports must all differ"
  fi
  [[ "$SRT_IN_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || swl_die "SWL_SRT_INPUT_PUBLISH_IP must be an IPv4 address"
  if [ -n "$HOLE" ]; then
    [ "$srt_kind" = sender ] || swl_die "SWL_SYNC_SRT_VIDEO_HOLE needs --srt-sender"
    [[ "$HOLE" =~ ^[0-9]+\+[0-9]+$ ]] || swl_die "SWL_SYNC_SRT_VIDEO_HOLE must be <start s>+<len s>, e.g. 40+10"
    hole_start="${HOLE%+*}"
    hole_len="${HOLE#*+}"
    [ "$hole_len" -ge 1 ] && [ "$hole_start" -ge 5 ] || swl_die "the hole needs start >= 5 s and len >= 1 s"
  fi
  if [ "$srt_kind" = app ]; then
    case "$SRT_IN_IP" in
      127.* | 0.0.0.0) swl_die "--srt-app needs SWL_SRT_INPUT_PUBLISH_IP=<this PC's LAN IP>, the address the phone reaches" ;;
    esac
  fi
  if [ "$wsl_ingest" = 0 ]; then
    export SWL_PLUGIN_TEST_SRT_INPUT=1 SWL_SRT_INGRESS_LATENCY_MS="$SRT_IN_LATENCY_MS" SWL_SRT_INPUT_PUBLISH_IP="$SRT_IN_IP" \
      SWL_SRT_INPUT_PORT="$SRT_IN_PORT"
    export SWL_PLUGIN_TEST_CONTROL_URL="${SWL_PLUGIN_TEST_CONTROL_URL:-http://host.docker.internal:$CONTROL_PORT}"
    [ -z "${SWL_SRT_PLUGIN_HOLD_MS:-}" ] || export SWL_SRT_PLUGIN_HOLD_MS
  fi
fi
BUFFERING_MB="${SWL_SRT_BUFFERING_MB:-1}"
SRT_LATENCY_MS="${SWL_SRT_EGRESS_LATENCY_MS:-300}"
export SWL_SRT_EGRESS_LATENCY_MS="$SRT_LATENCY_MS"
# WSL ingest: the Windows OBS reaches it over the WSL IP (WSL localhost
# forwarding covers TCP only). The Docker stack publishes on 127.0.0.1.
WSL_IP=""
SRT_OUT_HOST=127.0.0.1
if [ "$wsl_ingest" = 1 ]; then
  WSL_IP="${SWL_WSL_IP:-$(hostname -I | awk '{print $1}')}"
  [[ "$WSL_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || swl_die "no WSL IPv4 address (hostname -I); set SWL_WSL_IP"
  SRT_OUT_HOST="$WSL_IP"
fi
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/swl-av-sync"
RUN_DIR="${SWL_SYNC_OUT_DIR:-$CACHE/runs/$(date +%Y%m%d-%H%M%S)}"
PORTABLE="$REPO_ROOT/scripts/obs-plugin/windows-portable-obs.sh"
STACK="$REPO_ROOT/scripts/obs-plugin/plugin-test-stack.sh"
# The fake phone's credentials and rest-api URL (localhost, from WSL) stay
# out of the stack: its compose file reads SWL_REST_API_URL for the ingest
# container, where localhost is the container itself.
stack() { env -u SWL_REST_API_URL -u SWL_ACCESS_TOKEN -u SWL_STREAM_KEY "$STACK" "$@"; }
FIXTURE="$REPO_ROOT/scripts/av-sync/make-sync-fixture.sh"
AUTH="$REPO_ROOT/scripts/av-sync/local-fake-phone-auth.py"
ANALYZE="$REPO_ROOT/scripts/av-sync/analyze.py"
PS_SRC="$REPO_ROOT/scripts/obs-plugin/windows/av_sync_test.ps1"
SECRETS="$REPO_ROOT/infra/docker/plugin-test/.secrets"
# A WSL ingest keeps this run's credentials in a private dir of the run dir
# (0700, removed on exit), not in the Docker stack's .secrets.
[ "$wsl_ingest" = 0 ] || SECRETS="$RUN_DIR/.secrets"
SRT_CONTROL_FILE="$SECRETS/srt-control.txt" # line 1 the control secret, line 2 the stream key
SRT_APP_FILE="$SECRETS/srt-app-connection.txt"
STANDIN="$REPO_ROOT/scripts/obs-plugin/control-standin.py"
SRT_REPORT="$REPO_ROOT/scripts/obs-plugin/av-sync-srt-report.py"
SLEW="$REPO_ROOT/scripts/obs-plugin/av-sync-slew.py"
G2G="$REPO_ROOT/scripts/av-sync/glass-to-glass.py"
FREEZES="$REPO_ROOT/scripts/av-sync/freezes.py"
SYNC_VIDEO="$REPO_ROOT/scripts/av-sync/make-sync-video.sh"
SRT_CACHE="$CACHE/srt-sender"
INGEST_RAW="$RUN_DIR/ingest.raw"
SESSIONS_FILE="$SECRETS/plugin-sessions.json"
KEYS_WIN="$WIN_TEST_DIR/swl-avsync-output-keys.txt"
REC_WIN_DIR="$WIN_TEST_DIR/av-sync"
PROFILE=swl-avsync
EXE_WIN=""
# SWIRL-194 (SWL_SYNC_PLUGIN_TRACE=1): where the traces go.
PLUGIN_TRACE_WIN_DIR="$WIN_TEST_DIR/plugin-trace/$(basename "$RUN_DIR")"
JOIN="$REPO_ROOT/scripts/trace/join-frames.py"
fake_trace=()
if [ "$TRACE" = 1 ]; then
  fake_trace=(--trace-dir "$RUN_DIR/phone-trace")
  # For plugin-test-stack.sh (the Docker ingest): SWL_TRACE_DIR on a bind mount.
  export SWL_PLUGIN_TEST_TRACE_DIR="$RUN_DIR/ingest-trace"
fi

# Analysis of one recording: left half + audio track 0 (plugin), right half
# + audio track 1 (SRT), side by side. Status 0 when both paths gave >= 30 %
# of the expected pairs. Shared with the rig's A/V sync test (SWIRL-215).
# shellcheck source=scripts/av-sync/analyze-recording.sh
. "$REPO_ROOT/scripts/av-sync/analyze-recording.sh"
analyze_recording() { av_analyze_recording "$1" "$2"; }

# SRT extras (SWIRL-165): freezes.py per half (does a hole break playback?),
# the relative delay of the halves, then the side-by-side report.
srt_extras() {
  local rec="$1" run="$2" half
  # The sync video holds each picture for up to 1 s and is silent between the
  # beeps: only freezes and silences of 1.5 s or more are findings.
  local -a fz_opts=(--min-duration 1.5 --silence-duration 1.5)
  swl_log "freezes per half, relative delay"
  python3 -I "$FREEZES" "$rec" --crop 960:1080:0:0 "${fz_opts[@]}" --json "$run/plugin-freezes.json" >"$run/plugin-freezes.txt" 2>&1 || true
  # The right half's audio is the second audio stream: make it the first one.
  half="$run/.srt-half.mkv"
  if ffmpeg -hide_banner -loglevel error -y -i "$rec" -map 0:v:0 -map 0:a:1 -c copy "$half" 2>"$run/.half.err"; then
    python3 -I "$FREEZES" "$half" --crop 960:1080:960:0 "${fz_opts[@]}" --json "$run/srt-freezes.json" >"$run/srt-freezes.txt" 2>&1 || true
  else
    swl_log "WARNING: could not split the SRT half's audio track"
  fi
  rm -f "$half" "$run/.half.err"
  # Plugin region = the "phone" region, SRT region = the "display" region:
  # latency = flash time of the plugin half - flash time of the SRT half.
  python3 -I "$G2G" "$rec" --phone-crop 960:1080:0:0 --display-crop 960:1080:960:0 \
    --json "$run/g2g.json" --pairs-csv "$run/g2g-pairs.csv" >"$run/g2g.txt" 2>&1 || true
  local -a opt=()
  [ -z "$HOLE" ] || opt=(--hole "$hole_start+$hole_len" --rec-offset-s "${rec_offset_s:-0}")
  python3 -I "$SRT_REPORT" "$run" "${opt[@]}" | tee "$run/srt-report.txt"
}

# --- WSL ingest ports -------------------------------------------------------------
# port_busy <udp|tcp> <port>: something listens on it (ss, in WSL).
port_busy() {
  local flag=-uHln
  [ "$1" = tcp ] && flag=-tHln
  ss "$flag" 2>/dev/null | awk '{print $4}' | grep -E "[:.]$2\$" >/dev/null
}
check_wsl_ports() {
  local p
  for p in "$PLUGIN_PORT" "$PHONE_PORT" "$SRT_PORT" "$SRT_IN_PORT"; do
    ! port_busy udp "$p" || swl_die "UDP port $p is in use (ss -ulnp); set another port, see --help"
  done
  ! port_busy tcp "$CONTROL_PORT" || swl_die "TCP port $CONTROL_PORT is in use (ss -tlnp); set SWL_CONTROL_STANDIN_PORT"
}

# --- preflight ----------------------------------------------------------------
for tool in python3 ffmpeg ffprobe; do
  command -v "$tool" >/dev/null 2>&1 || swl_die "$tool not found"
done
[ "$wsl_ingest" = 1 ] || command -v docker >/dev/null 2>&1 || swl_die "docker not found"
if [ "$wsl_ingest" = 1 ]; then
  for tool in ss hostname; do command -v "$tool" >/dev/null 2>&1 || swl_die "$tool not found"; done
fi
{ [ "$mode" = fake ] || [ "$wsl_ingest" = 1 ]; } && { command -v cargo >/dev/null 2>&1 || swl_die "cargo not found"; }
if [ "$mode" = srt ]; then
  [ -f "$STANDIN" ] && [ -f "$SRT_REPORT" ] || swl_die "missing $STANDIN or $SRT_REPORT"
  ffmpeg -hide_banner -protocols 2>/dev/null | grep -w srt >/dev/null || swl_die "this ffmpeg has no srt protocol"
fi
[ -f "$PS_SRC" ] || swl_die "no $PS_SRC"

if [ "$dry_run" = 1 ]; then
  [ "$wsl_ingest" = 0 ] || check_wsl_ports
  cat <<EOF
[av-sync-test] dry run, mode $mode; nothing is started
  build plugin        $([ "$no_obs" = 1 ] && echo "no (--no-obs)" || { [ "$build" = 1 ] && echo "yes (windows-cross-build.sh)" || echo "no, $BUILD_DIR/dist"; })
  portable OBS        $([ "$no_obs" = 1 ] && echo "not touched (--no-obs)" || echo "$(swl_winpath "$PORTABLE_EXE") (websocket $SWL_WS_PORT), config reset, profile $PROFILE")
$(if [ "$wsl_ingest" = 1 ]; then
    echo "  ingest              WSL process of this script (no Docker, no Docker stack, no lock-held port): $INGEST_BIN serve,
                      $([ "$build" = 1 ] && echo "built first with nice -n 19, CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}" || echo "existing binary $([ -x "$INGEST_BIN" ] && echo found || echo MISSING)"); dummy rest-api settings
                      WSL IP $WSL_IP: plugin UDP $WSL_IP:$PLUGIN_PORT, SRT output UDP $WSL_IP:$SRT_PORT (latency $SRT_LATENCY_MS ms),
                      SRT input UDP 127.0.0.1:$SRT_IN_PORT (ingress latency $SRT_IN_LATENCY_MS ms, plugin hold ${SWL_SRT_PLUGIN_HOLD_MS:-100 (default)} ms),
                      phone UDP 127.0.0.1:$PHONE_PORT (unused), control stand-in TCP $CONTROL_BIND:$CONTROL_PORT
                      credentials (dev plugin session, control secret, stream key, random output key) in $SECRETS (0700, removed on exit),
                      dev-connection.json -> $WSL_IP:$PLUGIN_PORT in the portable OBS config$([ "$no_obs" = 1 ] && echo " (not with --no-obs)")"
    echo "                      ports free (ss): yes"
  else
    echo "  stack               swl-plugin-test: UDP 7001 plugin, 7100 phone, $SRT_PORT SRT (latency $SRT_LATENCY_MS ms)$([ "$mode" = srt ] && echo "
                      + SRT input $SRT_IN_IP:$SRT_IN_PORT (ingress latency $SRT_IN_LATENCY_MS ms, plugin hold ${SWL_SRT_PLUGIN_HOLD_MS:-100 (default)} ms),
                      authorized at the rest-api stand-in $CONTROL_BIND:$CONTROL_PORT (container: $SWL_PLUGIN_TEST_CONTROL_URL);
                      node key and stream key generated into infra/docker/plugin-test/.secrets (0600)")$([ "$srt_kind" = app ] && echo "
                      NEEDS the \`stack\` lock (scripts/dev/lock.sh) and you at the machine: Docker stack, fixed ports 7001/7100/8888/9100")"
  fi)
  scene               left: StreamWizard source (track 1), right: SRT media source (track 2, buffering $BUFFERING_MB MB)
  stream              $(case "$mode" in
    fake) echo "fake phone -> $FAKE_TO, fixture $FIXTURE_SIZE ${FIXTURE_S} s x $FAKE_LOOPS at $FAKE_FPS fps, jitter +-$FAKE_JITTER_US us (cache $CACHE)$([ "${#fake_extra[@]}" -gt 0 ] && echo "
                      fake args           ${fake_extra[*]}")$([ "$RESTART_AT_S" -gt 0 ] && echo "
                      restart             stop at $RESTART_AT_S s of recording, new stream $RESTART_GAP_S s later")" ;;
    srt) if [ "$srt_kind" = sender ]; then
        echo "ffmpeg sender: coded sync video, $((LIVE_TIMEOUT_S + RECORD_S + 30)) s, H.264 1080p30 libx264 -bf 0 -g 30 -tune zerolatency + AAC 48 kHz stereo, MPEG-TS (ffmpeg defaults),
                      pre-encoded once into $SRT_CACHE, then ffmpeg -re -c copy -> srt://127.0.0.1:$SRT_IN_PORT?streamid=<stream key>&latency=$((SRT_IN_LATENCY_MS * 1000)) (us);
                      the key is read from the 0600 file into the URL only, never printed; the ffmpeg log is redacted$([ -n "$HOLE" ] && echo "
                      video hole: no video frames from $hole_start s to $((hole_start + hole_len)) s of stream time (audio goes on, keyframe right after), checked with ffprobe")"
      else
        echo "external SRT app on srt://$SRT_IN_IP:$SRT_IN_PORT; the stream id goes into a 0600 file ($SRT_APP_FILE), its path is printed"
      fi ;;
    *) echo "real phone -> <LAN IP>:7100, started by hand" ;;
  esac)
  live timeout        $LIVE_TIMEOUT_S s
  media source        srt://$SRT_OUT_HOST:$SRT_PORT?streamid=<output key> (the key goes into a 0600 file for OBS, never printed)
$([ "$no_obs" = 1 ] && echo "  no OBS              checks for $NO_OBS_S s: sender authorized, plugin feed demuxes; then cleanup
")  recording           $RECORD_S s, MKV tracks 1+2, into $(swl_winpath "$WIN_TEST_DIR")\\av-sync, then moved to $RUN_DIR$([ -n "$EVENTS" ] && echo "
  events hook         $EVENTS <ingest container> <phone port in it> <run dir>, from the recording start (log: <run dir>/events.log)")
  frame traces        $([ "$TRACE" = 1 ] && echo "on (SWL_SYNC_PLUGIN_TRACE=1): OBS with SWL_PLUGIN_TRACE_DIR=$(swl_winpath "$WIN_TEST_DIR")\\plugin-trace\\$(basename "$RUN_DIR") -> <run dir>/plugin-trace/,
                      ingest SWL_TRACE_DIR -> <run dir>/ingest-trace/ ($([ "$wsl_ingest" = 1 ] && echo "WSL ingest" || echo "bind mount, docker-compose.trace.yml")),
                      $([ "$mode" = fake ] && echo "fake phone --trace-dir <run dir>/phone-trace" || echo "no fake phone: pull the phone's trace yourself"); at the end join-frames.py -> <run dir>/join-*.txt" || echo "off (SWL_SYNC_PLUGIN_TRACE=1 turns them on)")
  analysis            analyze.py --crop 960:1080:0:0 --audio-track 0 (plugin)
                      analyze.py --crop 960:1080:960:0 --audio-track 1 (SRT)
$([ "$mode" = srt ] && echo "                      freezes.py on each half, glass-to-glass.py with the halves as regions (plugin - Media Source delay),
                      the plugin's 10 s latency lines (OBS log), the ingest's SRT input lines (keys redacted), then av-sync-srt-report.py")
EOF
  exit 0
fi

if [ -n "$analyze_only" ]; then
  [ -f "$analyze_only" ] || swl_die "no recording $analyze_only"
  out_dir="${SWL_SYNC_OUT_DIR:-$(dirname "$(realpath "$analyze_only")")}"
  mkdir -p "$out_dir"
  if analyze_recording "$analyze_only" "$out_dir"; then swl_log "measurement done"; exit 0; fi
  swl_log "FAIL: measurement did not work"
  exit 1
fi

mkdir -p "$RUN_DIR"
swl_log "run dir: $RUN_DIR"
# SWIRL-194: the ingest's bind mount must exist (owned by this user) before the stack starts.
[ "$TRACE" = 0 ] || mkdir -p "$RUN_DIR/ingest-trace" "$RUN_DIR/phone-trace"

obs_pid=""
fake_pid=""
fake_token=""
fake_key=""
stop_result=""
sender_pid=""
standin_pid=""
ingest_pid=""
ingest_id=""
srt_ts=""
srt_key=""
stream_t0_epoch=""
# start_fake <log>: the fake phone in the background (credentials only in
# its environment).
start_fake() {
  (cd "$REPO_ROOT" && SWL_ACCESS_TOKEN="$fake_token" SWL_STREAM_KEY="$fake_key" exec cargo run -q -p ingest \
    --example fake-phone -- --to "$FAKE_TO" --video "$fixture_video" --audio "$fixture_audio" \
    --loop "$FAKE_LOOPS" --fps "$FAKE_FPS" --video-ts-jitter-us "$FAKE_JITTER_US" ${fake_extra[@]+"${fake_extra[@]}"} \
    ${fake_trace[@]+"${fake_trace[@]}"}) >"$1" 2>&1 &
  fake_pid=$!
  [ -n "$stream_t0_epoch" ] || stream_t0_epoch="$EPOCHREALTIME"
}
# SWIRL-188: the events hook (SWL_SYNC_EVENTS), from the recording start.
events_pid=""
start_events() {
  [ -n "$EVENTS" ] || return 0
  local port=7100
  [ "$wsl_ingest" = 0 ] || port="$PHONE_PORT"
  swl_log "events hook: $EVENTS ${ingest_id:--} $port $RUN_DIR (log: $RUN_DIR/events.log)"
  "$EVENTS" "${ingest_id:--}" "$port" "$RUN_DIR" >>"$RUN_DIR/events.log" 2>&1 &
  events_pid=$!
}
stop_events() {
  [ -n "$events_pid" ] || return 0
  local st=0
  if kill -0 "$events_pid" 2>/dev/null; then
    swl_log "events hook still running at the end: SIGTERM"
    kill -TERM "$events_pid" 2>/dev/null || true
  fi
  wait "$events_pid" 2>/dev/null || st=$?
  swl_log "events hook ended (status $st)"
  events_pid=""
}
# recording.env: when the recording started (Unix time) and how long after
# the first fake phone / sender start (stream time = recording time + offset).
write_recording_env() {
  local now="$EPOCHREALTIME" off=""
  [ -z "$stream_t0_epoch" ] || off="$(awk -v a="$now" -v b="$stream_t0_epoch" 'BEGIN { printf "%.3f", a - b }')"
  printf 'rec_start_epoch=%s\nstream_offset_s=%s\n' "$now" "$off" >"$RUN_DIR/recording.env"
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
stop_sender() {
  [ -n "$sender_pid" ] || return 0
  if kill -0 "$sender_pid" 2>/dev/null; then
    kill -INT "$sender_pid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$sender_pid" 2>/dev/null || break; sleep 0.25; done
    kill -KILL "$sender_pid" 2>/dev/null || true
  fi
  wait "$sender_pid" 2>/dev/null || true
  sender_pid=""
}
stop_standin() {
  [ -n "$standin_pid" ] || return 0
  kill "$standin_pid" 2>/dev/null || true
  wait "$standin_pid" 2>/dev/null || true
  standin_pid=""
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
# OBS logs a media source's URL when an open fails; the URL holds the output
# key. Replace every occurrence of the account's keys in the portable OBS
# logs by a 4-character prefix. Keys come from the 0600 file, not argv.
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
print(f"[av-sync-test] portable OBS logs: {hits} output key occurrence(s) redacted")
PY
}
stop_ingest() {
  [ -n "$ingest_pid" ] || return 0
  if kill -0 "$ingest_pid" 2>/dev/null; then
    kill -TERM "$ingest_pid" 2>/dev/null || true
    for _ in $(seq 1 40); do kill -0 "$ingest_pid" 2>/dev/null || break; sleep 0.25; done
    kill -KILL "$ingest_pid" 2>/dev/null || true
  fi
  wait "$ingest_pid" 2>/dev/null || true
  ingest_pid=""
}
# SWIRL-194: the plugin's trace files (OBS has stopped: they have their
# stats lines) from the Windows test dir into <run dir>/plugin-trace/.
collect_plugin_trace() {
  [ "$TRACE" = 1 ] && [ -d "$PLUGIN_TRACE_WIN_DIR" ] || return 0
  mkdir -p "$RUN_DIR/plugin-trace"
  local n=0 f
  for f in "$PLUGIN_TRACE_WIN_DIR"/*.jsonl; do
    [ -f "$f" ] || continue
    cp "$f" "$RUN_DIR/plugin-trace/" && n=$((n + 1))
  done
  rm -rf "$PLUGIN_TRACE_WIN_DIR"
  swl_log "plugin frame trace: $n file(s) in $RUN_DIR/plugin-trace"
}
# SWIRL-194: every phone trace joined with the ingest's and the plugin's.
join_traces() {
  [ "$TRACE" = 1 ] || return 0
  local f out
  for f in "$RUN_DIR"/phone-trace/*.jsonl; do
    [ -f "$f" ] || continue
    out="$RUN_DIR/join-$(basename "${f%.jsonl}")"
    if python3 -I "$JOIN" --phone "$f" --ingest "$RUN_DIR/ingest-trace" \
      $([ -d "$RUN_DIR/plugin-trace" ] && echo --plugin "$RUN_DIR/plugin-trace") --json "$out.json" >"$out.txt" 2>&1; then
      swl_log "join: $out.txt ($(grep -c . "$out.txt") lines)"
    else
      swl_log "WARNING: join-frames.py failed for $(basename "$f") (see $out.txt)"
    fi
  done
  if [ "$mode" = phone ]; then
    swl_log "phone mode: pull the app's frame trace (adb shell run-as com.streamwizard.irl ls files/frame-traces), then:"
    swl_log "  python3 -I $JOIN --phone <trace> --ingest $RUN_DIR/ingest-trace --plugin $RUN_DIR/plugin-trace"
  fi
}
cleanup() {
  stop_events
  stop_fake
  stop_sender
  stop_obs
  collect_plugin_trace
  stop_ingest
  stop_standin
  # A WSL ingest's log is redacted, then its raw copy goes (keys still here).
  if [ "$wsl_ingest" = 1 ] && [ -f "$INGEST_RAW" ]; then
    redact_stream "$INGEST_RAW" "$RUN_DIR/ingest.log" && rm -f "$INGEST_RAW"
  fi
  [ "$no_obs" = 1 ] || redact_obs_logs
  rm -f "$KEYS_WIN" "$SECRETS/output-keys.txt" "$SRT_CONTROL_FILE" "$SECRETS/srt-input.env" "$SRT_APP_FILE" "$RUN_DIR/.standin-ready"
  if [ "$wsl_ingest" = 1 ]; then
    # The one-shot session belongs to the ingest that is gone now.
    [ "$no_obs" = 1 ] || rm -f "$PORTABLE_CONFIG/plugin_config/$MODULE/dev-connection.json"
    rm -rf "$SECRETS"
  elif [ "$keep_stack" = 0 ]; then
    stack down >/dev/null 2>&1 || swl_log "WARNING: stack down failed"
  fi
  # After the ingest is gone: its trace files have their stats lines.
  join_traces || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

# --- WSL ingest (SWIRL-165): a process of this script instead of the Docker stack
build_ingest() {
  if [ "$build" = 0 ]; then
    [ -x "$INGEST_BIN" ] || swl_die "no ingest binary $INGEST_BIN (--no-build)"
    swl_log "ingest binary: $INGEST_BIN (existing)"
    return 0
  fi
  swl_log "building the ingest ($INGEST_PROFILE; nice -n 19, CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8})"
  (cd "$REPO_ROOT" && CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-8}" nice -n 19 cargo build -q -p ingest --bin ingest \
    $([ "$INGEST_PROFILE" = release ] && echo --release)) || swl_die "ingest build failed"
}

# wsl_credentials init | session: the run's credentials in $SECRETS (0700).
#   init     control secret, stream key, a random output key (output-keys.txt)
#            and an empty plugin-sessions.json (the ingest reads it at start)
#   session  the dev plugin session (random id and secret, created_at now,
#            latency_ms) into plugin-sessions.json and, unless no_obs, the
#            plugin's dev-connection.json (<WSL IP>:<plugin port>)
# Nothing secret is printed.
wsl_credentials() {
  local action="$1" dev_conn="-"
  if [ "$action" = session ] && [ "$no_obs" = 0 ]; then
    dev_conn="$PORTABLE_CONFIG/plugin_config/$MODULE"
    mkdir -p "$dev_conn"
    dev_conn="$dev_conn/dev-connection.json"
  fi
  python3 -I - "$action" "$SECRETS" "$dev_conn" "$WSL_IP:$PLUGIN_PORT" "$SRT_LATENCY_MS" <<'PY'
import base64, json, os, sys
from datetime import datetime, timezone

action, secrets, dev_conn, ingest, latency_ms = sys.argv[1:6]
latency_ms = int(latency_ms)


def write(path, text):
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def rnd(n):
    return base64.urlsafe_b64encode(os.urandom(n)).decode().rstrip("=")


if action == "init":
    write(os.path.join(secrets, "srt-control.txt"), rnd(32) + "\n" + "live_" + rnd(24) + "\n")
    write(os.path.join(secrets, "output-keys.txt"), "swlrun" + "".join(c for c in rnd(30) if c.isalnum())[:24] + "\n")
    write(os.path.join(secrets, "plugin-sessions.json"), "[]\n")
    print("[av-sync-test] run credentials written (control secret, stream key, output key, empty plugin sessions)")
else:
    keys = [l.strip() for l in open(os.path.join(secrets, "output-keys.txt")) if l.strip()]
    sid = 0
    while sid == 0:
        sid = int.from_bytes(os.urandom(8), "big")
    session_id = f"{sid:016x}"
    secret = rnd(32)
    # SWIRL-172: the ingest takes only entries created at or after its start.
    created_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    write(os.path.join(secrets, "plugin-sessions.json"),
          json.dumps([{"session_id": session_id, "secret": secret, "output_keys": keys,
                       "latency_ms": latency_ms, "created_at": created_at}]))
    if dev_conn != "-":
        write(dev_conn, json.dumps({"ingest": ingest, "session_id": session_id, "secret": secret,
                                    "latency_ms": latency_ms}, indent=2) + "\n")
    print(f"[av-sync-test] dev plugin session {session_id}: {len(keys)} output key, plugin -> "
          f"{ingest if dev_conn != '-' else '(no dev-connection.json, --no-obs)'}, latency {latency_ms} ms, created {created_at}")
PY
}

# ingest_has <text>: the ingest's log has the text (no grep -q: pipefail).
ingest_has() {
  if [ "$wsl_ingest" = 1 ]; then
    grep -F -e "$1" "$INGEST_RAW" >/dev/null 2>&1
  else
    docker logs "$ingest_id" 2>&1 | grep -F -e "$1" >/dev/null
  fi
}

# wait_ingest <text> <what>: up to 10 s for a line; fails when the ingest died.
wait_ingest() {
  local _
  for _ in $(seq 1 40); do
    ingest_has "$1" && return 0
    [ -z "$ingest_pid" ] || kill -0 "$ingest_pid" 2>/dev/null || break
    sleep 0.25
  done
  fail "the ingest has no '$2'$([ "$wsl_ingest" = 1 ] && echo " (log: $INGEST_RAW, removed on exit; the redacted copy is $RUN_DIR/ingest.log)")"
}

start_standin() {
  # The stand-in: the secret and stream key come from the per-run 0600 file,
  # the output keys from the session.
  [ -f "$SRT_CONTROL_FILE" ] && [ -f "$SECRETS/output-keys.txt" ] || fail "no SRT control secrets (old plugin-test-stack.sh?)"
  python3 -I "$STANDIN" --secrets-file "$SRT_CONTROL_FILE" --keys-file "$SECRETS/output-keys.txt" \
    --bind "$CONTROL_BIND" --port "$CONTROL_PORT" --ready-file "$RUN_DIR/.standin-ready" >"$RUN_DIR/control-standin.log" 2>&1 &
  standin_pid=$!
  for _ in $(seq 1 20); do [ -e "$RUN_DIR/.standin-ready" ] && break; kill -0 "$standin_pid" 2>/dev/null || break; sleep 0.25; done
  [ -e "$RUN_DIR/.standin-ready" ] || fail "the control stand-in did not start"
  swl_log "control stand-in on $CONTROL_BIND:$CONTROL_PORT (log: $RUN_DIR/control-standin.log)"
}

# The ingest as a process of this script, with the stand-in as its rest-api
# (phone sessions are not used here); plugin and SRT output on the WSL IP so
# the Windows OBS reaches them; SRT input and phone port on 127.0.0.1.
start_wsl_ingest() {
  local secret
  secret="$(sed -n '1p' "$SRT_CONTROL_FILE")"
  (umask 077 && : >"$INGEST_RAW")
  (
    export SWL_REST_API_URL="http://$CONTROL_BIND:$CONTROL_PORT" SWL_NODE_API_KEY="$secret"
    export SWL_LISTEN="127.0.0.1:$PHONE_PORT" SWL_PLUGIN_LISTEN="$WSL_IP:$PLUGIN_PORT" SWL_SRT_OUTPUT="$WSL_IP:$SRT_PORT"
    export SWL_SRT_INPUT="127.0.0.1:$SRT_IN_PORT" SWL_SRT_EGRESS_LATENCY_MS="$SRT_LATENCY_MS"
    export SWL_SRT_INGRESS_LATENCY_MS="$SRT_IN_LATENCY_MS" SWL_PLUGIN_DEV_SESSIONS="$SESSIONS_FILE"
    export SWL_PLUGIN_LATENCY_MS=300 SWL_RECORD=0 SWL_STATS_INTERVAL_MS=10000 NO_COLOR=1
    export RUST_LOG="${RUST_LOG:-info,ingest::plugin=debug}"
    [ -z "${SWL_SRT_PLUGIN_HOLD_MS:-}" ] || export SWL_SRT_PLUGIN_HOLD_MS
    [ "$TRACE" = 0 ] || export SWL_TRACE_DIR="$RUN_DIR/ingest-trace"
    exec "$INGEST_BIN" serve
  ) >>"$INGEST_RAW" 2>&1 &
  ingest_pid=$!
  wait_ingest "plugin connections listening" "plugin listener"
  wait_ingest "SRT output listening" "SRT output"
  wait_ingest "SRT input listening" "SRT input"
  swl_log "WSL ingest PID $ingest_pid: plugin $WSL_IP:$PLUGIN_PORT, SRT output $WSL_IP:$SRT_PORT, SRT input 127.0.0.1:$SRT_IN_PORT"
}

obs_log() {
  local f
  [ "$no_obs" = 0 ] || return 0
  f="$(ls -t "$PORTABLE_CONFIG"/logs/*.txt 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] && tr -d '\r' <"$f"
}

fail() {
  swl_log "FAIL: $*"
  stop_events
  stop_fake
  stop_sender
  stop_obs
  redact_obs_logs
  if [ "$mode" = srt ]; then
    [ -f "$RUN_DIR/control-standin.log" ] && { swl_log "--- control stand-in log (last 8 lines) ---"; tail -n 8 "$RUN_DIR/control-standin.log"; }
    [ -f "$RUN_DIR/sender.log" ] && { swl_log "--- sender log (last 8 lines, key redacted) ---"; tail -n 8 "$RUN_DIR/sender.log"; }
  fi
  if [ -n "$(obs_log)" ]; then
    swl_log "--- last 40 lines of the OBS log ---"
    obs_log | tail -n 40
  fi
  exit 1
}

# Runs av_sync_test.ps1 (copied to WIN_TEST_DIR: Windows PowerShell does not
# run scripts from \\wsl.localhost reliably); CR stripped, PowerShell's exit
# status returned.
av_ps() {
  local -a st=(1)
  mkdir -p "$WIN_TEST_DIR"
  install -m 0644 "$PS_SRC" "$WIN_TEST_DIR/av_sync_test.ps1"
  {
    (
      cd "$WIN_TEST_DIR"
      powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass \
        -File "$(swl_winpath "$WIN_TEST_DIR/av_sync_test.ps1")" -Port "$SWL_WS_PORT" -ObsPid "$obs_pid" "$@"
    ) | tr -d '\r'
    st=("${PIPESTATUS[@]}")
  } || true
  return "${st[0]}"
}

# The portable OBS profile: written before OBS starts, because the output
# mode and the recording container are read only at startup.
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
FPSCommon=30

[Audio]
SampleRate=48000
ChannelSetup=Stereo

[Output]
Mode=Advanced
FilenameFormatting=swl-avsync-%CCYY%MM%DD-%hh%mm%ss

[AdvOut]
RecType=Standard
RecFormat2=mkv
RecTracks=3
RecEncoder=obs_x264
RecFilePath=$(swl_winpath "$REC_WIN_DIR")
RecFileNameWithoutSpace=true
RecRB=false
Track1Bitrate=192
Track2Bitrate=192
EOF
  # CRF 16, keyframe every second: flat black/white frames stay exact.
  cat >"$dir/recordEncoder.json" <<'EOF'
{"rate_control": "CRF", "crf": 16, "keyint_sec": 1, "preset": "veryfast", "profile": "high", "tune": "", "x264opts": ""}
EOF
  swl_log "profile $PROFILE: Advanced output, MKV tracks 1+2, x264 CRF 16, 1920x1080 30 fps"
}

# --- SRT helpers (SWIRL-165) ----------------------------------------------------

# Pre-encode the coded sync video (make-sync-video.sh --code) once:
# H.264 1080p30 libx264 -bf 0, keyframe every 1 s, -tune zerolatency, AAC 48 kHz
# stereo, in Matroska: ffmpeg's TS demuxer hands out a PES only when the next
# one on its PID starts, so with a TS clip the last video frame before a hole
# left the live sender 10 s late, after the hole's audio (a 9.5 s PTS step
# back at the ingest). The live sender muxes TS with ffmpeg's defaults
# except -max_interleave_delta. With a hole: no video
# frames from hole_start to hole_start+hole_len (a select filter, timestamps
# kept with -fps_mode passthrough), a keyframe at the first frame after it.
# Sets srt_ts.
build_srt_clip() {
  local dur=$((LIVE_TIMEOUT_S + RECORD_S + 30)) src name tmp
  mkdir -p "$SRT_CACHE"
  src="$SRT_CACHE/sync-code-${dur}s.mp4"
  if [ ! -s "$src" ]; then
    swl_log "making the coded sync video, ${dur} s (once, cached in $SRT_CACHE)"
    "$SYNC_VIDEO" --code "$src.tmp.mp4" "$dur" >"$RUN_DIR/make-sync-video.log" 2>&1 || swl_die "make-sync-video.sh failed (see $RUN_DIR/make-sync-video.log)"
    mv "$src.tmp.mp4" "$src"
  fi
  name="srt-${dur}s"
  [ -z "$HOLE" ] || name+="-hole${hole_start}p${hole_len}"
  srt_ts="$SRT_CACHE/$name.mkv"
  if [ ! -s "$srt_ts" ]; then
    swl_log "pre-encoding $name.mkv (once, cached)"
    tmp="$srt_ts.tmp.mkv"
    local -a vf=()
    local -a fk=()
    if [ -n "$HOLE" ]; then
      vf=(-vf "select='lt(t\,${hole_start})+gte(t\,$((hole_start + hole_len)))'")
      fk=(-force_key_frames "$((hole_start + hole_len))")
    fi
    ffmpeg -hide_banner -loglevel error -y -i "$src" "${vf[@]}" -fps_mode passthrough \
      -c:v libx264 -preset veryfast -tune zerolatency -profile:v high -pix_fmt yuv420p -crf 20 \
      -bf 0 -g 30 -keyint_min 30 -sc_threshold 0 "${fk[@]}" \
      -c:a aac -b:a 128k -ar 48000 -ac 2 -f matroska "$tmp" || swl_die "pre-encoding the sender clip failed"
    mv "$tmp" "$srt_ts"
  fi
  swl_log "sender clip: $srt_ts ($(du -h "$srt_ts" | cut -f1))"
}

# ffprobe check of the clip: video 1080p30 H.264 without B-frames; with a hole
# the video PID has no packets in it while the audio continues.
check_srt_clip() {
  local info
  info="$(ffprobe -v error -show_entries stream=codec_name,codec_type,width,height,r_frame_rate,has_b_frames,sample_rate,channels \
    -of csv=p=0 "$srt_ts")" || swl_die "ffprobe failed on $srt_ts"
  grep -q '^h264,video,1920,1080,0,30/1' <<<"$info" || swl_die "the clip is not H.264 1920x1080 30 fps without B-frames: $info"
  grep -q '^aac,audio,48000,2,' <<<"$info" || swl_die "the clip has no AAC 48 kHz stereo audio: $info"
  swl_log "clip ok: H.264 1080p30 without B-frames, AAC 48 kHz stereo"
  [ -n "$HOLE" ] || return 0
  python3 -I - "$srt_ts" "$hole_start" "$hole_len" <<'PY' || swl_die "hole check failed"
import subprocess, sys

ts, start, length = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])

def pts(sel):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", sel, "-show_entries", "packet=pts_time,flags",
                          "-of", "csv=p=0", ts], capture_output=True, text=True, check=True).stdout
    rows = [l.split(",")[:2] for l in out.split() if l]
    return [(float(a), "K" in b) for a, b in rows if a not in ("N/A", "")]

v, a = pts("v:0"), pts("a:0")
t0 = min(v[0][0], a[0][0])
vt = [x for x, _ in v]
gaps = [(b - x, x) for x, b in zip(vt, vt[1:])]
big, at = max(gaps)
lo, hi = t0 + start, t0 + start + length
in_v = [x for x in vt if lo - 0.001 < x < hi - 0.001]
in_a = [x for x, _ in a if lo < x < hi]
first_after = next(((x, k) for x, k in v if x >= hi - 0.001), None)
print(f"[av-sync-test] hole check: stream starts at {t0:.3f} s; video gap {big:.2f} s starting at {at - t0:.2f} s; "
      f"video packets in the hole: {len(in_v)}; audio packets in the hole: {len(in_a)}; "
      f"first video packet after it at {first_after[0] - t0:.2f} s keyframe={first_after[1]}")
ok = not in_v and len(in_a) > 0.8 * length * 46 and abs(big - length) < 0.2 and first_after and first_after[1]
sys.exit(0 if ok else 1)
PY
}

# start_sender <log>: ffmpeg -re -c copy of the clip into the SRT input. The
# stream key goes from the 0600 file into the URL only, in a subshell; the log
# passes a filter that replaces it (ffmpeg prints URLs in connection errors).
# -max_interleave_delta 100 ms: ffmpeg's default (10 s) holds the audio back
# while the video has no packets (SWL_SYNC_SRT_VIDEO_HOLE) and sends it in a
# burst afterwards (measured: 419 late frames at the ingest, audio silent in
# both OBS paths). A real SRT app sends what it has.
start_sender() {
  (
    streamkey="$srt_key"
    exec ffmpeg -hide_banner -loglevel warning -nostdin -re -i "$srt_ts" -c copy -max_interleave_delta 100000 -f mpegts \
      "srt://127.0.0.1:${SRT_IN_PORT}?streamid=${streamkey}&latency=$((SRT_IN_LATENCY_MS * 1000))"
  ) 2> >(SWL_REDACT="$srt_key" python3 -I -c 'import os, sys
k = os.environ["SWL_REDACT"]
for line in sys.stdin:
    sys.stdout.write(line.replace(k, "<stream key>"))
    sys.stdout.flush()' >"$1") &
  sender_pid=$!
  [ -n "$stream_t0_epoch" ] || stream_t0_epoch="$EPOCHREALTIME"
}

# redact_stream <in> <out>: ANSI codes out, every known key and secret out.
redact_stream() {
  python3 -I - "$1" "$2" "$SECRETS/output-keys.txt" "$SRT_CONTROL_FILE" <<'PY'
import re, sys

src, dst, *key_files = sys.argv[1:]
secrets = []
for f in key_files:
    try:
        secrets += [l.strip() for l in open(f) if len(l.strip()) >= 8]
    except OSError:
        pass
text = open(src, errors="replace").read()
text = re.sub(r"\x1b\[[0-9;]*m", "", text)
for k in secrets:
    text = text.replace(k, k[:4] + "…")
open(dst, "w").write(text)
PY
}

# --- 1. build, fixture, credentials -------------------------------------------
if [ "$build" = 1 ] && [ "$no_obs" = 0 ]; then
  "$REPO_ROOT/scripts/obs-plugin/windows-cross-build.sh"
fi
if [ "$wsl_ingest" = 1 ]; then
  check_wsl_ports
  build_ingest
fi
fixture_video=""
fixture_audio=""
if [ "$mode" = fake ]; then
  fx="$("$FIXTURE" --size "$FIXTURE_SIZE" --duration "$FIXTURE_S" --fps "$FAKE_FPS")" || swl_die "fixture failed"
  grep '^\[sync-fixture\]' <<<"$fx" || true
  fixture_video="$(sed -n 's/^video=//p' <<<"$fx")"
  fixture_audio="$(sed -n 's/^audio=//p' <<<"$fx")"
  [ -f "$fixture_video" ] && [ -f "$fixture_audio" ] || swl_die "no fixture files"
  swl_log "fixture: $fixture_video + $fixture_audio"
  # SWL_ACCESS_TOKEN, SWL_STREAM_KEY, SWL_REST_API_URL: only via fd 3, into env.
  exports="$(python3 -I "$AUTH" --export-fd 3 3>&1 >/dev/null)" || swl_die "no local fake-phone credentials"
  eval "$exports"
  unset exports
  # Kept unexported for a restart; the fake phone gets them per start.
  fake_token="$SWL_ACCESS_TOKEN"
  fake_key="$SWL_STREAM_KEY"
  unset SWL_ACCESS_TOKEN SWL_STREAM_KEY
  (cd "$REPO_ROOT" && cargo build -q -p ingest --example fake-phone) || swl_die "fake-phone build failed"
fi
if [ "$srt_kind" = sender ]; then
  build_srt_clip
  check_srt_clip
fi

# --- 2. portable OBS, profile, plugin, ingest, session -------------------------
if [ "$no_obs" = 0 ]; then
  "$PORTABLE" setup
  EXE_WIN="$(swl_winpath "$PORTABLE_EXE")"
  "$PORTABLE" reset-config
  write_profile
  "$PORTABLE" install
fi
if [ "$wsl_ingest" = 1 ]; then
  (umask 077 && mkdir -p "$SECRETS") && chmod 0700 "$SECRETS"
  wsl_credentials init
  srt_key="$(sed -n '2p' "$SRT_CONTROL_FILE")"
  start_standin
  start_wsl_ingest
  # After the ingest started (created_at >= its start) and after reset-config
  # (the dev connection goes into the fresh config).
  wsl_credentials session
else
  stack up
  # After reset-config: the dev connection goes into the fresh config.
  stack session
  ingest_id="$(stack id)"
  [ -n "$ingest_id" ] || fail "no ingest container"
  wait_ingest "SRT output listening" "SRT output (old image? run plugin-test-stack.sh up)"
  if [ "$mode" = srt ]; then
    start_standin
    wait_ingest "SRT input listening" "SRT input (old image or old compose? plugin-test-stack.sh up with SWL_PLUGIN_TEST_SRT_INPUT=1)"
    srt_key="$(sed -n '2p' "$SRT_CONTROL_FILE")"
    [ -n "$srt_key" ] || fail "no stream key in $SRT_CONTROL_FILE"
  fi
fi
if [ "$no_obs" = 1 ]; then
  # Headless check: sender -> authorize -> SRT input -> plugin feed, no OBS.
  swl_log "--no-obs: ffmpeg SRT sender -> 127.0.0.1:$SRT_IN_PORT for $NO_OBS_S s (log: $RUN_DIR/sender.log, key redacted)"
  start_sender "$RUN_DIR/sender.log"
  for _ in $(seq 1 "$NO_OBS_S"); do
    kill -0 "$sender_pid" 2>/dev/null || break
    sleep 1
  done
  kill -0 "$sender_pid" 2>/dev/null || swl_log "WARNING: the sender ended early (sender.log)"
  no_obs_ok=1
  grep "authorize: 200" "$RUN_DIR/control-standin.log" >/dev/null && swl_log "ok: the stand-in authorized the sender" ||
    { swl_log "FAIL: the stand-in never authorized the sender"; no_obs_ok=0; }
  ingest_has "SRT input: plugin feed demuxes" && swl_log "ok: the ingest log has 'plugin feed demuxes'" ||
    { swl_log "FAIL: no 'plugin feed demuxes' in the ingest log"; no_obs_ok=0; }
  stop_sender
  for _ in $(seq 1 16); do ingest_has "SRT input: session ended" && break; sleep 0.5; done
  ingest_has "SRT input: session ended" && swl_log "ok: the SRT session ended cleanly after the sender stopped" ||
    swl_log "WARNING: no 'SRT input: session ended' line"
  stop_ingest
  redact_stream "$INGEST_RAW" "$RUN_DIR/ingest.log" && rm -f "$INGEST_RAW"
  grep -E "SRT input|plugin feed|plugin dev sessions" "$RUN_DIR/ingest.log" | cut -c1-220 | sed 's/^/[av-sync-test] ingest: /' | head -n 12 || true
  [ "$no_obs_ok" = 1 ] && { swl_log "no-obs check passed"; exit 0; }
  exit 1
fi
mkdir -p "$WIN_TEST_DIR"
install -m 0600 "$SECRETS/output-keys.txt" "$KEYS_WIN"

# --- 3. OBS ---------------------------------------------------------------------
swl_ps obs_process.ps1 -Action preflight -Exe "$EXE_WIN" -Port "$SWL_WS_PORT" ||
  swl_die "preflight failed: the portable OBS runs already or port $SWL_WS_PORT is taken"
obs_env=()
if [ "$TRACE" = 1 ]; then
  rm -rf "$PLUGIN_TRACE_WIN_DIR"
  mkdir -p "$PLUGIN_TRACE_WIN_DIR"
  obs_env=(-SetEnv "SWL_PLUGIN_TRACE_DIR=$(swl_winpath "$PLUGIN_TRACE_WIN_DIR")")
  swl_log "plugin frame trace: SWL_PLUGIN_TRACE_DIR=$(swl_winpath "$PLUGIN_TRACE_WIN_DIR") for this OBS"
fi
start_out="$(swl_ps obs_process.ps1 -Action start -Exe "$EXE_WIN" ${obs_env[@]+"${obs_env[@]}"})" || swl_die "start failed: $start_out"
obs_pid="$(sed -n 's/^pid=\([0-9][0-9]*\)$/\1/p' <<<"$start_out")"
[ -n "$obs_pid" ] || swl_die "no PID from start: $start_out"
swl_log "started the portable OBS: PID $obs_pid"

# --- 4. stream, scene, live -------------------------------------------------------
if [ "$mode" = fake ]; then
  swl_log "fake phone -> $FAKE_TO, $FAKE_LOOPS x $FIXTURE_S s at $FAKE_FPS fps, video ts jitter +-$FAKE_JITTER_US us (log: $RUN_DIR/fake-phone.log)"
  start_fake "$RUN_DIR/fake-phone.log"
elif [ "$mode" = srt ] && [ "$srt_kind" = sender ]; then
  swl_log "ffmpeg SRT sender -> 127.0.0.1:$SRT_IN_PORT, latency ${SRT_IN_LATENCY_MS} ms${HOLE:+, video hole $hole_start s + $hole_len s} (log: $RUN_DIR/sender.log, key redacted)"
  start_sender "$RUN_DIR/sender.log"
  stream_t0=$SECONDS
elif [ "$mode" = srt ]; then
  # The key goes only into a 0600 file, never into the log.
  (umask 077 && printf 'URL      srt://%s:%s\nSTREAMID %s\nLATENCY  %s ms (the SRT input takes the larger of this and the app'"'"'s)\n' \
    "$SRT_IN_IP" "$SRT_IN_PORT" "$srt_key" "$SRT_IN_LATENCY_MS" >"$SRT_APP_FILE")
  swl_log ">>> in the SRT app (IRL Pro / Larix, caller mode) enter the URL and the stream id from this 0600 file:"
  swl_log ">>>   $SRT_APP_FILE   (srt://$SRT_IN_IP:$SRT_IN_PORT, stream id on its STREAMID line)"
  swl_log ">>> the S24 films the sync video full screen (make-sync-video.sh --code); Windows firewall: allow UDP $SRT_IN_PORT in,"
  swl_log ">>> and Docker Desktop must publish it on $SRT_IN_IP (SWL_SRT_INPUT_PUBLISH_IP). Waiting up to $LIVE_TIMEOUT_S s for it to be live in OBS"
else
  swl_log ">>> start the phone stream now: the S24 films the sync video full screen, ingest <LAN IP>:7100,"
  swl_log ">>> the account's stream key; waiting up to $LIVE_TIMEOUT_S s for it to be live in OBS"
fi
av_ps -Action prepare -KeysFile "$(swl_winpath "$KEYS_WIN")" -RecDir "$(swl_winpath "$REC_WIN_DIR")" \
  -SrtHost "$SRT_OUT_HOST" -SrtPort "$SRT_PORT" -SrtLatencyMs "$SRT_LATENCY_MS" -BufferingMb "$BUFFERING_MB" -LiveTimeoutS "$LIVE_TIMEOUT_S" \
  $([ "$SECOND_PLUGIN" = 1 ] && echo -SecondPlugin) ||
  fail "websocket setup or live wait failed$([ "$mode" = fake ] && echo "; fake phone log: $RUN_DIR/fake-phone.log")$([ "$mode" = srt ] && echo "; did the sender authorize? see $RUN_DIR/control-standin.log and sender.log")"
if [ -n "$fake_pid" ] && ! kill -0 "$fake_pid" 2>/dev/null; then
  fail "the fake phone exited early: $(tail -n 3 "$RUN_DIR/fake-phone.log")"
fi
if [ -n "$sender_pid" ] && ! kill -0 "$sender_pid" 2>/dev/null; then
  fail "the SRT sender exited early"
fi
if [ "$mode" = srt ]; then
  grep "authorize: 200" "$RUN_DIR/control-standin.log" >/dev/null || fail "the stand-in never authorized a sender"
fi
# A few seconds for both paths to settle (OBS media source buffering).
sleep 3

# --- 5. record ------------------------------------------------------------------
# Phone mode: both sources are live; optionally wait until the person filming
# says go (aim the camera first), signalled by creating SWL_SYNC_GO_FILE.
if { [ "$mode" = phone ] || [ "$srt_kind" = app ]; } && [ -n "${SWL_SYNC_GO_FILE:-}" ]; then
  swl_log "live; waiting for $SWL_SYNC_GO_FILE before recording"
  until [ -e "$SWL_SYNC_GO_FILE" ]; do sleep 1; done
fi
av_ps -Action record-start || fail "recording did not start"
write_recording_env
start_events
swl_log "recording $RECORD_S s"
start_s=$SECONDS
rec_offset_s=$((SECONDS - ${stream_t0:-$SECONDS}))
end=$((SECONDS + RECORD_S))
restarted=0
faulted=0
while [ "$SECONDS" -lt "$end" ]; do
  while [ "$faulted" -lt "${#FAULT_AT[@]}" ] && [ $((SECONDS - start_s)) -ge "${FAULT_AT[$faulted]}" ]; do
    swl_log "fault at $((SECONDS - start_s)) s of recording: second plugin source ${FAULT_SET[$faulted]}=${FAULT_VAL[$faulted]}"
    av_ps -Action set-fault -FaultSetting "${FAULT_SET[$faulted]}" -FaultValue "${FAULT_VAL[$faulted]}" ||
      swl_log "WARNING: the fault was not set"
    faulted=$((faulted + 1))
  done
  if [ "$restarted" -lt "${#RESTART_LIST[@]}" ] && [ $((SECONDS - start_s)) -ge "${RESTART_LIST[$restarted]}" ]; then
    swl_log "stopping the fake phone at $((SECONDS - start_s)) s of recording; a new stream in $RESTART_GAP_S s"
    stop_fake
    sleep "$RESTART_GAP_S"
    restarted=$((restarted + 1))
    start_fake "$RUN_DIR/fake-phone-$((restarted + 1)).log"
    swl_log "fake phone restarted at $((SECONDS - start_s)) s (log: $RUN_DIR/fake-phone-$((restarted + 1)).log)"
  fi
  if [ -n "$fake_pid" ] && ! kill -0 "$fake_pid" 2>/dev/null; then
    swl_log "WARNING: the fake phone ended after $((RECORD_S - end + SECONDS)) s of recording"
    break
  fi
  if [ -n "$sender_pid" ] && ! kill -0 "$sender_pid" 2>/dev/null; then
    swl_log "WARNING: the SRT sender ended after $((RECORD_S - end + SECONDS)) s of recording (clip over or connection lost: sender.log)"
    break
  fi
  sleep 1
done
stop_events
stop_out="$(av_ps -Action record-stop)" || { echo "$stop_out"; fail "recording did not stop"; }
grep -v '^path=' <<<"$stop_out" || true
rec_win="$(sed -n 's/^path=//p' <<<"$stop_out")"
stop_fake
stop_sender
unset fake_token fake_key
[ -f "$RUN_DIR/fake-phone.log" ] && grep -E "^(session|streaming|done)" "$RUN_DIR/fake-phone.log" | sed 's/^/[av-sync-test] fake phone: /' || true
stop_obs
exit_hang=0
[ "$stop_result" = graceful ] || { swl_log "FAIL: OBS did not exit by itself ($stop_result), see the window lines above"; exit_hang=1; }
collect_plugin_trace

rec_wsl="$(wslpath -u "$rec_win")"
[ -f "$rec_wsl" ] || fail "no recording at $rec_win"
rec="$RUN_DIR/$(basename "$rec_wsl")"
cp "$rec_wsl" "$rec" && rm -f "$rec_wsl"
obs_log >"$RUN_DIR/obs.log" || true
if [ "$mode" = srt ]; then
  # The session-end line (it holds the scheduler numbers) follows the sender's close.
  if [ "$srt_kind" = sender ]; then
    for _ in $(seq 1 16); do
      ingest_has "SRT input: session ended" && break
      sleep 0.5
    done
  fi
  if [ "$wsl_ingest" = 1 ]; then stop_ingest; else docker logs "$ingest_id" >"$INGEST_RAW" 2>&1 || true; fi
  redact_stream "$INGEST_RAW" "$RUN_DIR/ingest.log" && rm -f "$INGEST_RAW"
  # The stand-in sees the end of the session when the sender closes; give the
  # ingest a moment, then take its log (session ended line).
else
  docker logs "$ingest_id" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' >"$RUN_DIR/ingest.log" || true
fi
swl_log "recording: $rec ($(du -h "$rec" | cut -f1)); logs in $RUN_DIR"

# --- 6. analysis ------------------------------------------------------------------
analyze_ok=0
analyze_recording "$rec" "$RUN_DIR" && analyze_ok=1
if [ "$mode" = srt ]; then
  srt_extras "$rec" "$RUN_DIR" || true
fi
if [ "$analyze_ok" = 1 ]; then
  swl_log "measurement done"
  [ "$exit_hang" = 0 ] || exit 4
  exit 0
fi
swl_log "FAIL: measurement did not work"
exit 1
