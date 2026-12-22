#!/usr/bin/env bash
# Rig OBS (SWIRL-215): a long-running headless OBS with the StreamWizard
# plugin, for A/V sync recordings in a per-session Docker rig. Entrypoint of
# plugins/obs/docker/Dockerfile --target rig, runs as the obs user.
#
# On every start it seeds a fresh ~/.config/obs-studio (nothing survives a
# restart, unless the SWIRL-230 keep marker is set, see 1.), starts Xvfb
# and OBS (Mesa llvmpipe, software GL) and waits until obs-websocket
# answers. Then OBS runs until it exits (`rig quit`) or the
# container is stopped (SIGTERM: OBS is stopped cleanly, a recording is
# finalized by OBS itself).
#
# Interface (env vars; defaults in brackets):
#   SWIRL_RIG_REC_DIR      recording dir, a mounted volume writable by uid
#                          1000 [/rec]
#   SWIRL_RIG_DEV_CONNECTION  optional dev-connection.json (mount it
#                          read-only); copied 0600 into
#                          plugin_config/streamwizard-live/ before OBS starts
#                          [/run/swirl/dev-connection.json]
#   SWIRL_RIG_WIDTH, SWIRL_RIG_HEIGHT, SWIRL_RIG_FPS   canvas, output and
#                          recording size and integer frame rate
#                          [1920, 1080, 30]
#   SWIRL_RIG_WS_PORT      obs-websocket port on the container's own
#                          interfaces [4455]; never publish it on the host
#   SWIRL_RIG_WS_PASSWORD  optional obs-websocket password (secret); empty =
#                          no auth (fine with --network none / docker exec)
#   SWIRL_RIG_PREVIEW      1 = render the OBS preview, 0 = preview off [0]
#   SWIRL_RIG_SRT_URL      secret, read by `rig scene` only: the SRT Media
#                          Source URL (holds the output key)
#   SWIRL_RIG_OUTPUT_KEY   secret, read by `rig scene` only: the plugin
#                          source's output key
#   SWIRL_RIG_READY_TIMEOUT_S  how long to wait for obs-websocket [120]
#   SWIRL_RIG_UDP_RELAY    optional LISTEN=TARGET, e.g.
#                          127.0.0.1:7001=ingest:7001 (SWIRL-223): a UDP
#                          relay (udp_relay.py) started before OBS, so the
#                          plugin reaches the ingest at the endpoint the
#                          local rest-api answers; its log in
#                          /tmp/swirl-rig/udp-relay.txt. Unset: no relay
# The plugin's own variables (SWL_API_URL, SWL_PLUGIN_TOKEN_FILE,
# SWL_PLUGIN_ALLOW_HTTP; rig.sh obs up --exchange) pass through to OBS.
# The secrets are removed from OBS's environment; OBS's own stdout goes to
# a file inside the container, never to the container log (OBS logs a media
# source's URL when an open fails). `rig logs` shows the OBS log redacted.
#
# Arguments: optional driver commands, run once obs-websocket is up, e.g.
#   ... swl-obs-rig:local scene + wait-live + record 60 + quit
# (see rig.py). If they fail, OBS is stopped and the container exits 1.
set -euo pipefail

MODULE=streamwizard-live
PROFILE=swl-avsync
CFG="$HOME/.config/obs-studio"
RUN=/tmp/swirl-rig
REC_DIR="${SWIRL_RIG_REC_DIR:-/rec}"
DEV_CONN="${SWIRL_RIG_DEV_CONNECTION:-/run/swirl/dev-connection.json}"
WIDTH="${SWIRL_RIG_WIDTH:-1920}"
HEIGHT="${SWIRL_RIG_HEIGHT:-1080}"
FPS="${SWIRL_RIG_FPS:-30}"
WS_PORT="${SWIRL_RIG_WS_PORT:-4455}"
PREVIEW="${SWIRL_RIG_PREVIEW:-0}"
READY_TIMEOUT_S="${SWIRL_RIG_READY_TIMEOUT_S:-120}"

log() { echo "[rig] $*"; }
die() { echo "[rig] FAIL: $*" >&2; exit 1; }

num() { [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -ge "$3" ] && [ "$2" -le "$4" ] || die "$1 must be $3..$4 (got '$2')"; }
num SWIRL_RIG_WIDTH "$WIDTH" 16 7680
num SWIRL_RIG_HEIGHT "$HEIGHT" 16 4320
num SWIRL_RIG_FPS "$FPS" 1 240
num SWIRL_RIG_WS_PORT "$WS_PORT" 1024 65535
num SWIRL_RIG_READY_TIMEOUT_S "$READY_TIMEOUT_S" 1 3600
case "$PREVIEW" in 0) preview=false ;; 1) preview=true ;; *) die "SWIRL_RIG_PREVIEW must be 0 or 1" ;; esac
[ -d "$REC_DIR" ] && [ -w "$REC_DIR" ] || die "recording dir $REC_DIR is missing or not writable by uid $(id -u)"
case "$REC_DIR" in /*) ;; *) die "SWIRL_RIG_REC_DIR must be an absolute path" ;; esac

# --- 1. fresh config ------------------------------------------------------------
# SWIRL-230: a restart of the same container keeps the config (scene
# collection, plugin settings) when the marker file is in it (made by
# scripts/obs-plugin/rig-feed-picker-test.sh); a new container never has it.
KEEP="$CFG/.swirl-rig-keep-config"
if [ -f "$KEEP" ]; then
rm -rf "$RUN"
install -d -m 0700 "$RUN"
log "config: kept from the last start ($KEEP)"
else
# user.ini [General] FirstRun=true: first run done, so no auto-configuration
# wizard and no first-run audio sources (no Desktop Audio / Mic, so nothing
# to monitor). No global.ini: no pre-31 migration (as in test/run.sh).
rm -rf "$CFG" "$RUN"
mkdir -p "$CFG/plugin_config/obs-websocket" "$CFG/plugin_config/$MODULE" \
  "$CFG/basic/profiles/$PROFILE" "$CFG/basic/scenes"
install -d -m 0700 "$RUN"

cat >"$CFG/user.ini" <<EOF
[General]
FirstRun=true
ConfirmOnExit=false

[Basic]
Profile=$PROFILE
ProfileDir=$PROFILE
SceneCollection=swl-rig
SceneCollectionFile=swl-rig

[BasicWindow]
PreviewEnabled=$preview
EOF

# The profile is written before OBS starts: the output mode and the
# recording container are read at startup. Same as the Windows A/V sync
# profile (scripts/obs-plugin/windows-av-sync-test.sh, write_profile).
cat >"$CFG/basic/profiles/$PROFILE/basic.ini" <<EOF
[General]
Name=$PROFILE

[Video]
BaseCX=$WIDTH
BaseCY=$HEIGHT
OutputCX=$WIDTH
OutputCY=$HEIGHT
FPSType=0
FPSCommon=$FPS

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
RecFilePath=$REC_DIR
RecFileNameWithoutSpace=true
RecRB=false
Track1Bitrate=192
Track2Bitrate=192
EOF
# CRF 16, keyframe every second: flat black/white frames stay exact.
cat >"$CFG/basic/profiles/$PROFILE/recordEncoder.json" <<'EOF'
{"rate_control": "CRF", "crf": 16, "keyint_sec": 1, "preset": "veryfast", "profile": "high", "tune": "", "x264opts": ""}
EOF

# obs-websocket: all of the container's interfaces (it has no bind
# option); the image publishes no port. The password (if any) goes through
# python's stdin-free env read, never through argv.
SWIRL_WS_PORT="$WS_PORT" python3 -I - "$CFG/plugin_config/obs-websocket/config.json" <<'PY'
import json, os, sys
pw = os.environ.get("SWIRL_RIG_WS_PASSWORD", "")
cfg = {"alerts_enabled": False, "auth_required": bool(pw), "first_load": False,
       "server_enabled": True, "server_password": pw,
       "server_port": int(os.environ["SWIRL_WS_PORT"])}
fd = os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    json.dump(cfg, f, indent=4)
PY

if [ -f "$DEV_CONN" ]; then
  install -m 0600 "$DEV_CONN" "$CFG/plugin_config/$MODULE/dev-connection.json"
  log "dev connection: copied from $DEV_CONN (contents not shown)"
else
  log "dev connection: none ($DEV_CONN not mounted); the plugin uses no dev session"
fi
log "config: profile $PROFILE (Advanced, MKV, x264 CRF 16, tracks 1+2 -> $REC_DIR), ${WIDTH}x${HEIGHT} ${FPS} fps, preview $preview, obs-websocket :$WS_PORT$([ -n "${SWIRL_RIG_WS_PASSWORD:-}" ] && echo ' (auth on)' || echo ' (no auth)')"
fi

# --- 2. Xvfb + OBS ------------------------------------------------------------------
export XDG_RUNTIME_DIR="$RUN/xdg"
install -d -m 0700 "$XDG_RUNTIME_DIR"
export DISPLAY=:99
export LIBGL_ALWAYS_SOFTWARE="${LIBGL_ALWAYS_SOFTWARE:-1}"
export QT_QPA_PLATFORM=xcb

# obs_pid: the process this script started (dbus-run-session, or OBS
# itself); real_pid: OBS (a child of dbus-run-session), which gets SIGTERM so
# that it shuts down cleanly (OBS handles SIGTERM like closing its window).
obs_pid=""
real_pid=""
xvfb_pid=""
relay_pid=""
find_obs() {
  local p comm
  for p in /proc/[0-9]*; do
    read -r comm <"$p/comm" 2>/dev/null || continue
    [ "$comm" = obs ] && { echo "${p#/proc/}"; return 0; }
  done
  return 1
}
stop_all() {
  if [ -n "$obs_pid" ] && kill -0 "$obs_pid" 2>/dev/null; then
    kill -TERM "${real_pid:-$obs_pid}" 2>/dev/null || true
    for _ in $(seq 1 300); do
      kill -0 "$obs_pid" 2>/dev/null || break
      sleep 0.1
    done
    kill -KILL "${real_pid:-$obs_pid}" "$obs_pid" 2>/dev/null || true
  fi
  if [ -n "$xvfb_pid" ]; then
    kill "$xvfb_pid" 2>/dev/null || true
  fi
  if [ -n "$relay_pid" ]; then
    kill "$relay_pid" 2>/dev/null || true
  fi
}
trap 'log "stop requested"; stop_all; exit 143' TERM INT
trap stop_all EXIT

rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 # left by a restart of the same container
Xvfb "$DISPLAY" -screen 0 1280x720x24 -nolisten tcp >"$RUN/xvfb.txt" 2>&1 &
xvfb_pid=$!
for _ in $(seq 1 50); do
  [ -S /tmp/.X11-unix/X99 ] && break
  kill -0 "$xvfb_pid" 2>/dev/null || { cat "$RUN/xvfb.txt" >&2; die "Xvfb exited"; }
  sleep 0.1
done
[ -S /tmp/.X11-unix/X99 ] || die "Xvfb did not come up"

# SWIRL-223: the UDP relay, bound before OBS starts so the plugin's first
# packet finds it.
if [ -n "${SWIRL_RIG_UDP_RELAY:-}" ]; then
  python3 -I /opt/swirl-rig/udp_relay.py --spec "$SWIRL_RIG_UDP_RELAY" >"$RUN/udp-relay.txt" 2>&1 &
  relay_pid=$!
  for _ in $(seq 1 50); do
    grep -q 'udp relay listening' "$RUN/udp-relay.txt" 2>/dev/null && break
    kill -0 "$relay_pid" 2>/dev/null || { cat "$RUN/udp-relay.txt" >&2; die "the UDP relay exited"; }
    sleep 0.1
  done
  grep -q 'udp relay listening' "$RUN/udp-relay.txt" || die "the UDP relay did not come up"
  log "$(grep -m1 'udp relay listening' "$RUN/udp-relay.txt")"
fi

# --verbose: libobs logs module load failures at LOG_DEBUG otherwise.
obs_cmd=(obs --multi --verbose --disable-missing-files-check --disable-shutdown-check)
if command -v dbus-run-session >/dev/null 2>&1; then
  obs_cmd=(dbus-run-session -- "${obs_cmd[@]}")
fi
log "starting OBS (stdout in $RUN/obs-stdout.txt, inside the container only)"
env -u SWIRL_RIG_SRT_URL -u SWIRL_RIG_OUTPUT_KEY -u SWIRL_RIG_WS_PASSWORD -u SWIRL_RIG_UDP_RELAY \
  "${obs_cmd[@]}" >"$RUN/obs-stdout.txt" 2>&1 &
obs_pid=$!
for _ in $(seq 1 100); do
  real_pid="$(find_obs)" && break
  kill -0 "$obs_pid" 2>/dev/null || break
  sleep 0.1
done
[ -n "$real_pid" ] || { tail -n 40 "$RUN/obs-stdout.txt" >&2 || true; die "OBS did not start"; }
echo "$real_pid" >"$RUN/obs.pid"

if ! /opt/swirl-rig/rig.py ready --timeout "$READY_TIMEOUT_S"; then
  /opt/swirl-rig/rig.py logs --tail 60 >&2 || true
  die "OBS did not come up"
fi
touch "$RUN/ready"

# --- 3. optional driver commands, then run until OBS exits -------------------------
if [ $# -gt 0 ]; then
  if ! /opt/swirl-rig/rig.py "$@"; then
    log "driver commands failed; stopping OBS"
    exit 1
  fi
fi

set +e
wait "$obs_pid"
status=$?
set -e
obs_pid=""
log "OBS exited ($status)"
exit "$status"
