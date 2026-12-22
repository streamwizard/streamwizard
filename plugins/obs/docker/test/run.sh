#!/usr/bin/env bash
# Load test for the StreamWizard OBS plugin, run inside the test image
# (plugins/obs/docker/Dockerfile, --target test) as the obs user:
#
# 1. Seeds a fresh ~/.config/obs-studio: user.ini with FirstRun=true (OBS
#    31+ keeps it there; "true" = first run done, so no auto-configuration
#    wizard; no global.ini, so no LastVersion and no pre-31 migration), and
#    obs-websocket enabled on 127.0.0.1:4455 without auth. Container-local:
#    the image publishes no ports and the host script runs it without a
#    network.
# 2. Starts Xvfb and OBS (Mesa llvmpipe, software GL).
# 3. load_test.py over obs-websocket: GetVersion, the source kind is
#    registered, CreateInput/GetInputSettings/RemoveInput.
# 4. The OBS log has the plugin's load line and no load failure for it.
#
# Exits non-zero on any failure.
set -euo pipefail

MODULE=streamwizard-live
TEST_DIR=/opt/swirl-test
CFG="$HOME/.config/obs-studio"
WORK="$(mktemp -d)"
OBS_OUT="$WORK/obs-stdout.txt"
TIMEOUT_S="${SWIRL_LOAD_TEST_TIMEOUT_S:-120}"

log() { echo "[load-test] $*"; }

obs_pid=""
xvfb_pid=""
cleanup() {
  if [ -n "$obs_pid" ] && kill -0 "$obs_pid" 2>/dev/null; then
    kill -TERM "$obs_pid" 2>/dev/null || true
    for _ in $(seq 1 100); do
      kill -0 "$obs_pid" 2>/dev/null || break
      sleep 0.1
    done
    kill -KILL "$obs_pid" 2>/dev/null || true
  fi
  if [ -n "$xvfb_pid" ]; then
    kill "$xvfb_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT

# Everything OBS logged: its log files plus stdout (OBS also logs there).
obs_log() {
  cat "$CFG"/logs/*.txt "$OBS_OUT" 2>/dev/null || true
}

fail() {
  log "FAIL: $*"
  log "--- last 80 lines of the OBS log ---"
  obs_log | tail -n 80
  exit 1
}

# --- 1. config --------------------------------------------------------------
mkdir -p "$CFG/plugin_config/obs-websocket"
install -m 0644 "$TEST_DIR/config/user.ini" "$CFG/user.ini"
install -m 0600 "$TEST_DIR/config/obs-websocket.json" "$CFG/plugin_config/obs-websocket/config.json"

export XDG_RUNTIME_DIR="$WORK/xdg"
mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

# --- 2. Xvfb + OBS ----------------------------------------------------------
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
log "Xvfb up on $DISPLAY"

# --verbose: libobs logs most module load failures at LOG_DEBUG, which the
# log file leaves out otherwise.
obs_cmd=(obs --multi --verbose --disable-missing-files-check)
if command -v dbus-run-session >/dev/null 2>&1; then
  obs_cmd=(dbus-run-session -- "${obs_cmd[@]}")
fi
log "starting: ${obs_cmd[*]}"
"${obs_cmd[@]}" >"$OBS_OUT" 2>&1 &
obs_pid=$!

# --- 3. websocket checks ----------------------------------------------------
if ! python3 "$TEST_DIR/load_test.py" --url ws://127.0.0.1:4455 --timeout "$TIMEOUT_S" \
  --obs-pid "$obs_pid"; then
  fail "websocket checks failed"
fi

# --- 4. log checks ----------------------------------------------------------
all_log="$(obs_log)"
if ! grep -qF "[$MODULE] loaded: plugin" <<<"$all_log"; then
  fail "no '[$MODULE] loaded' line in the OBS log"
fi
grep -m1 -F "[$MODULE] loaded: plugin" <<<"$all_log" | sed 's/^/[load-test] obs log: /'

# libobs (obs-module.c, platform-nix.c, OBS 32): "os_dlopen(<path>->...)"
# and "Module '<path>' not loaded" when dlopen fails, "Failed to load module
# file '<path>', ..." and "Skipping module '<name>', ...".
failure_patterns=(
  "os_dlopen\([^)]*$MODULE"
  "Module '[^']*$MODULE[^']*' not loaded"
  "Failed to load module file '[^']*$MODULE"
  "Skipping module '[^']*$MODULE"
  "Module '[^']*$MODULE[^']*' compiled with newer libobs"
  "Failed to initialize module '[^']*$MODULE"
  # The locale did not load: the data dir is missing or in the wrong place.
  "Failed to load '[^']*' text for module: '[^']*$MODULE"
)
pattern="$(IFS='|'; echo "${failure_patterns[*]}")"
if grep -E "$pattern" <<<"$all_log"; then
  fail "OBS reported a load failure for $MODULE"
fi
if ! grep -qE "^.*[[:space:]]$MODULE\.so$" <<<"$all_log"; then
  fail "$MODULE.so is not in the OBS 'Loaded Modules' list"
fi

log "PASS"
