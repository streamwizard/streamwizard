#!/usr/bin/env bash
# Side-by-side stats recording (SWIRL-238), run inside the compare image
# (the test image plus ffmpeg) as the obs user, started by
# scripts/obs-plugin/stats-compare.sh. Writes to /out:
#
#   setup  OBS with the old plugin installed: stats_compare_record.py
#          --mode setup builds the scene collection and the profile through
#          obs-websocket; OBS saves them when it quits; --mode make-group
#          adds the group. The config dir is then snapshotted.
#   old    the snapshot, the old plugin installed in the cloud's per-user
#          layout (~/.config/obs-studio/plugins/streamwizard-obs-stats);
#          this plugin is installed too and steps aside (its warning is
#          checked). /out/old/events.jsonl, meta.json, obs-log.txt.
#   new    the same snapshot with the old plugin removed: this plugin
#          sends. /out/new/...
#
# Each record run has its own RTMP sink: ffmpeg -listen 1 on the container's
# loopback (127.0.0.1:1935), started before OBS, stopped after it. The
# stream key is a fixed dummy.
#
# Env: SWIRL_STATS_COMPARE_SECONDS (default 60), SWIRL_LOAD_TEST_TIMEOUT_S
# (default 120).
set -euo pipefail

MODULE=streamwizard-live
TEST_DIR=/opt/swirl-test
OLD_FIXTURE=/opt/swirl-old-stats
OUT=/out
CFG="$HOME/.config/obs-studio"
OLD_PLUGIN_DIR="$CFG/plugins/streamwizard-obs-stats"
WORK="$(mktemp -d)"
SNAP="$WORK/cfg-snapshot"
OBS_OUT="$WORK/obs-stdout.txt"
TIMEOUT_S="${SWIRL_LOAD_TEST_TIMEOUT_S:-120}"
SECONDS_RUN="${SWIRL_STATS_COMPARE_SECONDS:-60}"
RTMP_URL="rtmp://127.0.0.1:1935/live/swirl238-dummy"

log() { echo "[stats-compare] $*"; }

obs_pid=""
xvfb_pid=""
sink_pid=""
stop_obs() {
  if [ -n "$obs_pid" ]; then
    pkill -TERM -x obs 2>/dev/null || true
    for _ in $(seq 1 150); do
      pgrep -x obs >/dev/null || break
      sleep 0.1
    done
    if pgrep -x obs >/dev/null; then
      log "OBS did not quit on SIGTERM in 15 s; killing it"
      pkill -KILL -x obs 2>/dev/null || true
    fi
    kill -TERM "$obs_pid" 2>/dev/null || true
    wait "$obs_pid" 2>/dev/null || true
  fi
  obs_pid=""
}
stop_sink() {
  if [ -n "$sink_pid" ]; then
    kill -TERM "$sink_pid" 2>/dev/null || true
    wait "$sink_pid" 2>/dev/null || true
  fi
  sink_pid=""
}
cleanup() {
  stop_obs
  stop_sink
  if [ -n "$xvfb_pid" ]; then
    kill "$xvfb_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT

obs_log() {
  cat "$CFG"/logs/*.txt "$OBS_OUT" 2>/dev/null || true
}

fail() {
  log "FAIL: $*"
  log "--- last 60 lines of the OBS log ---"
  obs_log | tail -n 60
  log "--- stats lines of the OBS log ---"
  obs_log | grep -a -F -e "[$MODULE] stats:" -e "[StreamWizard Stats]" || true
  exit 1
}

log_line() { grep -a -m1 -F -- "$1" <<<"$(obs_log)"; }
log_has() { grep -a -q -F -- "$1" <<<"$(obs_log)"; }

[ -f "$OLD_FIXTURE/streamwizard-obs-stats.so" ] ||
  fail "no old plugin fixture at $OLD_FIXTURE (scripts/obs-plugin/build-old-stats-plugin.sh)"
command -v ffmpeg >/dev/null || fail "no ffmpeg in this image (the compare image adds it)"
old_version="$(cat "$OLD_FIXTURE/VERSION")"

# --- config (as stats-run.sh) -------------------------------------------------
mkdir -p "$CFG/plugin_config/obs-websocket"
install -m 0644 "$TEST_DIR/config/user.ini" "$CFG/user.ini"
install -m 0600 "$TEST_DIR/config/obs-websocket.json" "$CFG/plugin_config/obs-websocket/config.json"

export XDG_RUNTIME_DIR="$WORK/xdg"
mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

export DISPLAY=:99
export LIBGL_ALWAYS_SOFTWARE=1
export QT_QPA_PLATFORM=xcb
Xvfb "$DISPLAY" -screen 0 1280x720x24 -nolisten tcp >"$WORK/xvfb.txt" 2>&1 &
xvfb_pid=$!
for _ in $(seq 1 50); do
  [ -S /tmp/.X11-unix/X99 ] && break
  kill -0 "$xvfb_pid" 2>/dev/null || { cat "$WORK/xvfb.txt"; fail "Xvfb exited"; }
  sleep 0.1
done
[ -S /tmp/.X11-unix/X99 ] || fail "Xvfb did not come up"

install_old_plugin() {
  install -D -m 0644 "$OLD_FIXTURE/streamwizard-obs-stats.so" "$OLD_PLUGIN_DIR/bin/64bit/streamwizard-obs-stats.so"
  mkdir -p "$OLD_PLUGIN_DIR/data"
  cp -r "$OLD_FIXTURE/data/." "$OLD_PLUGIN_DIR/data/"
}

start_obs() {
  if pgrep -x obs >/dev/null; then
    fail "an OBS from the previous run is still running"
  fi
  rm -rf "$CFG/logs"
  : >"$OBS_OUT"
  local obs_cmd=(obs --multi --verbose --disable-missing-files-check)
  if command -v dbus-run-session >/dev/null 2>&1; then
    obs_cmd=(dbus-run-session -- "${obs_cmd[@]}")
  fi
  log "$1: starting ${obs_cmd[*]}"
  "${obs_cmd[@]}" >"$OBS_OUT" 2>&1 &
  obs_pid=$!
}

recorder() {
  python3 "$TEST_DIR/stats_compare_record.py" --url ws://127.0.0.1:4455 --timeout "$TIMEOUT_S" \
    ${obs_pid:+--obs-pid "$obs_pid"} --config-dir "$CFG" "$@"
}

start_sink() {
  local label="$1"
  ffmpeg -nostdin -hide_banner -loglevel warning -listen 1 -i "$RTMP_URL" -c copy -f null - \
    >"$OUT/$label/sink.txt" 2>&1 &
  sink_pid=$!
  for _ in $(seq 1 50); do
    grep -q ':078F ' /proc/net/tcp 2>/dev/null && return 0 # 1935 = 0x078F, listening
    kill -0 "$sink_pid" 2>/dev/null || { cat "$OUT/$label/sink.txt"; fail "the RTMP sink exited"; }
    sleep 0.1
  done
  fail "the RTMP sink does not listen on 127.0.0.1:1935"
}

restore_snapshot() {
  rm -rf "$CFG"
  cp -a "$SNAP" "$CFG"
}

# --- setup: build the scene collection once ----------------------------------
install_old_plugin
start_obs "setup (old plugin $old_version installed)"
recorder --mode setup || fail "setup failed"
stop_obs
recorder --mode make-group || fail "make-group failed"
mkdir -p "$OUT/setup"
cp "$CFG"/basic/scenes/*.json "$OUT/setup/"
cp -r "$CFG"/basic/profiles "$OUT/setup/profiles"
rm -rf "$CFG/logs"
cp -a "$CFG" "$SNAP"
log "snapshot of the config dir: $(cd "$SNAP" && find . -type f | grep -v -e '^./plugins/' | sort | tr '\n' ' ')"

record_run() {
  local label="$1"
  mkdir -p "$OUT/$label"
  start_sink "$label"
  start_obs "run $label"
  recorder --mode record --seconds "$SECONDS_RUN" --label "$label" --out "$OUT/$label" ||
    { obs_log >"$OUT/$label/obs-log.txt"; fail "run $label: recording failed"; }
  stop_obs
  stop_sink
  obs_log >"$OUT/$label/obs-log.txt"
}

# --- run OLD: the old plugin sends, this one steps aside ---------------------
restore_snapshot
[ -f "$OLD_PLUGIN_DIR/bin/64bit/streamwizard-obs-stats.so" ] || fail "the snapshot has no old plugin"
record_run old
aside="$(log_line "[$MODULE] stats: the old streamwizard-obs-stats plugin is installed; this plugin sends no stats")" ||
  fail "run old: no step-aside warning from this plugin in the OBS log"
log "run old, obs log: $aside"
old_line="$(log_line "[StreamWizard Stats] registered obs-websocket vendor 'streamwizard-stats'")" ||
  fail "run old: no vendor line from the old plugin in the OBS log"
log "run old, obs log: $old_line"
if log_has "[$MODULE] stats: obs-websocket vendor"; then
  fail "run old: this plugin registered the vendor too"
fi

# --- run NEW: the same config dir without the old plugin ---------------------
restore_snapshot
rm -rf "$OLD_PLUGIN_DIR"
record_run new
new_line="$(log_line "[$MODULE] stats: obs-websocket vendor 'streamwizard-stats'")" ||
  fail "run new: no vendor line from this plugin in the OBS log"
log "run new, obs log: $new_line"
if log_has "[StreamWizard Stats]"; then
  fail "run new: the old plugin is still loaded"
fi
if log_has "[$MODULE] stats: the old streamwizard-obs-stats plugin is installed"; then
  fail "run new: this plugin stepped aside"
fi

log "recordings in $OUT/old and $OUT/new"
log "DONE"
