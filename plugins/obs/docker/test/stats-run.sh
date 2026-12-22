#!/usr/bin/env bash
# Stats test for the StreamWizard OBS plugin (SWIRL-236, SWIRL-237), run
# inside the test image (plugins/obs/docker/Dockerfile, --target test)
# as the obs user, started by scripts/obs-plugin/stats-test.sh.
#
# Seeds ~/.config/obs-studio like run.sh (first run done, obs-websocket on
# 127.0.0.1:4455 without auth; container-local, no network), starts Xvfb
# once and then OBS several times (Mesa llvmpipe, software GL), each time
# with other settings files in place; stats_test.py drives each run over
# obs-websocket:
#
#   run 1, no settings file: the vendor events SourceStats / OutputStats
#     (fields, types, rate, order, nesting; SWIRL-236), then
#     a. GetStatus has the defaults,
#     b. SetEnabled {enabled:false} stops the events and saves stats.json,
#        {enabled:true} brings them back,
#     c. SetEnabled with gpuProfiling alone keeps enabled and saves; {}
#        changes nothing; ends with enabled false saved.
#   d. run 2, stats.json from run 1 (enabled false): no events, both
#      requests answer.
#   e. run 3, only the old plugin's config.json (enabled false): honoured;
#      run 4, both files with different values: stats.json wins. The old
#      file is byte-identical afterwards.
#   f. run 5, the old plugin installed as well (/opt/swirl-old-stats, from
#      scripts/obs-plugin/build-old-stats-plugin.sh): exactly one sender,
#      this plugin's step-aside warning and the old plugin's vendor line.
#
# Prints one line per case at the end. Exits non-zero on any failure.
set -euo pipefail

MODULE=streamwizard-live
TEST_DIR=/opt/swirl-test
OLD_FIXTURE=/opt/swirl-old-stats
CFG="$HOME/.config/obs-studio"
NEW_CFG="$CFG/plugin_config/$MODULE/stats.json"
OLD_CFG="$CFG/plugin_config/streamwizard-obs-stats/config.json"
OLD_PLUGIN_DIR="$CFG/plugins/streamwizard-obs-stats"
WORK="$(mktemp -d)"
OBS_OUT="$WORK/obs-stdout.txt"
CASES="$WORK/cases.txt"
TIMEOUT_S="${SWIRL_LOAD_TEST_TIMEOUT_S:-120}"
SECONDS_COLLECT="${SWIRL_STATS_TEST_SECONDS:-10}"

log() { echo "[stats-test] $*"; }

obs_pid=""
xvfb_pid=""
# obs_pid can be dbus-run-session, which does not pass SIGTERM on: stop the
# obs process itself (this container's only one), or the next run's test
# would talk to the previous OBS, which still holds port 4455.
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
cleanup() {
  stop_obs
  if [ -n "$xvfb_pid" ]; then
    kill "$xvfb_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# The current run's log only (start_obs clears the old ones).
obs_log() {
  cat "$CFG"/logs/*.txt "$OBS_OUT" 2>/dev/null || true
}

fail() {
  log "FAIL: $*"
  log "--- last 80 lines of the OBS log ---"
  obs_log | tail -n 80
  log "--- stats lines of the OBS log ---"
  obs_log | grep -a -F -e "[$MODULE] stats:" -e "[StreamWizard Stats]" || true
  log "--- settings files ---"
  ls -la "$(dirname "$NEW_CFG")" "$(dirname "$OLD_CFG")" 2>&1 || true
  cat "$NEW_CFG" "$OLD_CFG" 2>&1 || true
  if [ -s "$CASES" ]; then
    log "--- cases before the failure ---"
    cat "$CASES"
  fi
  exit 1
}

pass() {
  echo "[stats-test] case $1: PASS - $2" | tee -a "$CASES"
}

# --- config -------------------------------------------------------------------
mkdir -p "$CFG/plugin_config/obs-websocket"
install -m 0644 "$TEST_DIR/config/user.ini" "$CFG/user.ini"
install -m 0600 "$TEST_DIR/config/obs-websocket.json" "$CFG/plugin_config/obs-websocket/config.json"

export XDG_RUNTIME_DIR="$WORK/xdg"
mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

# --- Xvfb -------------------------------------------------------------------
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

# --- OBS runs ---------------------------------------------------------------
run_no=0
start_obs() {
  run_no=$((run_no + 1))
  if pgrep -x obs >/dev/null; then
    fail "an OBS from the previous run is still running"
  fi
  rm -rf "$CFG/logs"
  : >"$OBS_OUT"
  # --multi: no single-instance check and no unclean-shutdown dialog.
  local obs_cmd=(obs --multi --verbose --disable-missing-files-check)
  if command -v dbus-run-session >/dev/null 2>&1; then
    obs_cmd=(dbus-run-session -- "${obs_cmd[@]}")
  fi
  log "run $run_no ($1): starting ${obs_cmd[*]}"
  "${obs_cmd[@]}" >"$OBS_OUT" 2>&1 &
  obs_pid=$!
}

drive() {
  python3 "$TEST_DIR/stats_test.py" --url ws://127.0.0.1:4455 --timeout "$TIMEOUT_S" \
    --seconds "$SECONDS_COLLECT" --obs-pid "$obs_pid" --config-dir "$CFG" "$@"
}

log_has() { grep -F -q -- "$1" <<<"$(obs_log)"; }
log_line() { grep -m1 -F -- "$1" <<<"$(obs_log)"; }

# This plugin's own line: the vendor registered, the requests too.
check_own_vendor_line() {
  local line
  line="$(log_line "[$MODULE] stats: obs-websocket vendor 'streamwizard-stats'")" ||
    fail "no '[$MODULE] stats: obs-websocket vendor' line in the OBS log"
  grep -q "requests GetStatus and SetEnabled" <<<"$line" || fail "vendor line without the requests: $line"
  log "obs log: $line"
  if grep -F "[$MODULE] stats:" <<<"$(obs_log)" | grep -F -e "warning:" -e "no stats" -e "no source profiler"; then
    fail "the plugin logged a stats warning"
  fi
}

# Which settings file the plugin read ("" for none).
check_settings_source() {
  local want="$1" line
  if [ -z "$want" ]; then
    line="$(log_line "[$MODULE] stats: no settings file")" || fail "no 'no settings file' line in the OBS log"
  else
    line="$(log_line "[$MODULE] stats: settings read from $want")" ||
      fail "no 'settings read from $want' line in the OBS log (have: $(obs_log | grep -F "[$MODULE] stats: " | head -n 3))"
  fi
  log "obs log: $line"
}

# Run 1: no settings file; the SWIRL-236 checks and cases a, b, c.
[ ! -e "$NEW_CFG" ] && [ ! -e "$OLD_CFG" ] || fail "a settings file exists before run 1"
start_obs "no settings file"
drive --mode main --cases "$CASES" || fail "run 1 (events, cases a-c) failed"
check_own_vendor_line
check_settings_source ""
stop_obs
[ -f "$NEW_CFG" ] || fail "no $NEW_CFG after run 1"

# Run 2 (case d): stats.json from run 1 says enabled false.
log "stats.json after run 1: $(cat "$NEW_CFG")"
start_obs "case d: stats.json enabled false"
drive --mode off --case d --expect-gpu false --cases "$CASES" || fail "case d failed"
check_own_vendor_line
check_settings_source "$NEW_CFG"
stop_obs
pass d "restart with enabled false saved: no events from the start, GetStatus false, both requests answer"

# Run 3 (case e, part 1): only the old plugin's file.
rm -f "$NEW_CFG"
mkdir -p "$(dirname "$OLD_CFG")"
printf '{"enabled":false,"gpuProfiling":true}\n' >"$OLD_CFG"
old_sum="$(sha256sum "$OLD_CFG" | cut -d' ' -f1)"
start_obs "case e: only the old config.json (enabled false, gpuProfiling true)"
drive --mode off --case e1 --expect-gpu true --then-enable --cases "$CASES" || fail "case e (old file only) failed"
check_settings_source "$OLD_CFG"
stop_obs
[ "$(sha256sum "$OLD_CFG" | cut -d' ' -f1)" = "$old_sum" ] || fail "the old config.json changed in run 3"
[ -f "$NEW_CFG" ] || fail "SetEnabled in run 3 wrote no $NEW_CFG"

# Run 4 (case e, part 2): both files, different values; stats.json wins.
printf '{"enabled":true,"gpuProfiling":false}\n' >"$NEW_CFG"
start_obs "case e: both files (stats.json enabled true, config.json enabled false)"
drive --mode on --case e2 --cases "$CASES" || fail "case e (both files) failed"
check_settings_source "$NEW_CFG"
stop_obs
[ "$(sha256sum "$OLD_CFG" | cut -d' ' -f1)" = "$old_sum" ] || fail "the old config.json changed in run 4"
pass e "old config.json alone honoured (enabled false, gpuProfiling true); with both files stats.json wins; old file byte-identical (sha256 ${old_sum:0:12})"

# Run 5 (case f): the old plugin installed too, the cloud's per-user layout.
[ -f "$OLD_FIXTURE/streamwizard-obs-stats.so" ] ||
  fail "case f: no old plugin fixture at $OLD_FIXTURE (scripts/obs-plugin/build-old-stats-plugin.sh)"
old_version="$(cat "$OLD_FIXTURE/VERSION")"
rm -f "$NEW_CFG" "$OLD_CFG"
install -D -m 0644 "$OLD_FIXTURE/streamwizard-obs-stats.so" "$OLD_PLUGIN_DIR/bin/64bit/streamwizard-obs-stats.so"
mkdir -p "$OLD_PLUGIN_DIR/data"
cp -r "$OLD_FIXTURE/data/." "$OLD_PLUGIN_DIR/data/"
start_obs "case f: old plugin $old_version installed in $OLD_PLUGIN_DIR"
drive --mode old --case f --expect-version "$old_version" --cases "$CASES" || fail "case f failed"
aside="$(log_line "[$MODULE] stats: the old streamwizard-obs-stats plugin is installed; this plugin sends no stats")" ||
  fail "case f: no step-aside warning from this plugin in the OBS log"
log "obs log: $aside"
old_line="$(log_line "[StreamWizard Stats] registered obs-websocket vendor 'streamwizard-stats'")" ||
  fail "case f: no 'registered obs-websocket vendor' line from the old plugin in the OBS log"
log "obs log: $old_line"
if log_has "[$MODULE] stats: obs-websocket vendor"; then
  fail "case f: this plugin registered the vendor although the old plugin is installed"
fi
if log_has "[$MODULE] stats: settings read from" || log_has "[$MODULE] stats: no settings file"; then
  fail "case f: this plugin read its settings although it steps aside"
fi
stop_obs
pass f "old plugin $old_version installed too: one SourceStats and one OutputStats per second (from the old plugin), step-aside warning and the old plugin's vendor line in the log"

log "--- cases ---"
cat "$CASES"
log "PASS"
