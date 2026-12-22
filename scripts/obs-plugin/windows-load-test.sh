#!/usr/bin/env bash
# SWIRL-100 load test on Windows: the StreamWizard plugin from the MinGW
# cross build in a portable OBS 32.1.1 on the Windows host.
#
# Usage: scripts/obs-plugin/windows-load-test.sh [--no-build]
#   --no-build                    use the existing BUILD_DIR/dist (default: run
#                                 windows-cross-build.sh first)
#   SWL_LOAD_TEST_TIMEOUT_S=<s>   how long to wait for obs-websocket (default 120)
#   SWL_WIN_DIR, BUILD_DIR, OBS_DIR  see windows-portable-obs.sh / windows-cross-build.sh
#
# Steps: build; set up the portable OBS (windows-portable-obs.sh setup, first
# run downloads it); reset its config; install the plugin; start its
# obs64.exe (--portable --multi) and record the PID; run load_test.ps1 over
# obs-websocket on 127.0.0.1:4466; close that OBS (CloseMainWindow, 15 s,
# then kill that PID only); check its log for the plugin's load line and
# no module load failure. Exits non-zero on any failure.
#
# Never touches another OBS process (the user's OBS keeps running) and
# writes only under SWL_WIN_DIR on Windows.
set -euo pipefail

SWL_LOG_TAG=load-test
# shellcheck source=scripts/obs-plugin/windows-common.sh
. "$(dirname "${BASH_SOURCE[0]}")/windows-common.sh"

build=1
case "${1:-}" in
  --no-build) build=0 ;;
  -h | --help) sed -n '2,21p' "$0"; exit 0 ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; exit 2 ;;
esac
TIMEOUT_S="${SWL_LOAD_TEST_TIMEOUT_S:-120}"
PORTABLE="$REPO_ROOT/scripts/obs-plugin/windows-portable-obs.sh"
EXE_WIN="$(swl_winpath "$PORTABLE_EXE" 2>/dev/null || true)"
LOG_COPY="$BUILD_DIR/load-test-obs.log"

obs_pid=""
stop_result=""
stop_obs() {
  [ -n "$obs_pid" ] || return 0
  local out
  out="$(swl_ps obs_process.ps1 -Action stop -Exe "$EXE_WIN" -ObsPid "$obs_pid" -GraceS 15)" || {
    echo "$out"
    swl_log "WARNING: stopping PID $obs_pid failed"
  }
  grep -v '^stop=' <<<"$out" || true
  stop_result="$(sed -n 's/^stop=//p' <<<"$out")"
  swl_log "OBS PID $obs_pid stopped: ${stop_result:-unknown}"
  obs_pid=""
}
trap stop_obs EXIT

# This run's OBS log (portable config, logs/*.txt, newest), without CRs.
obs_log() {
  local f
  f="$(ls -t "$PORTABLE_CONFIG"/logs/*.txt 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] && tr -d '\r' <"$f"
}

fail() {
  swl_log "FAIL: $*"
  stop_obs
  if [ -n "$(obs_log)" ]; then
    swl_log "--- last 80 lines of the OBS log ---"
    obs_log | tail -n 80
  fi
  exit 1
}

# --- 1. build, portable OBS, plugin -----------------------------------------
if [ "$build" = 1 ]; then
  "$REPO_ROOT/scripts/obs-plugin/windows-cross-build.sh"
fi
"$PORTABLE" setup
EXE_WIN="$(swl_winpath "$PORTABLE_EXE")"
# Fresh config every run, like the Linux test: no scene collection or
# sentinel from an earlier run (an old .sentinel/run_* file would bring up
# the unclean-shutdown dialog; OBS 32.1.1 has no flag to skip it).
"$PORTABLE" reset-config
"$PORTABLE" install

# --- 2. start ---------------------------------------------------------------
swl_ps obs_process.ps1 -Action preflight -Exe "$EXE_WIN" -Port "$SWL_WS_PORT" ||
  swl_die "preflight failed: the portable OBS runs already or port $SWL_WS_PORT is taken"
start_out="$(swl_ps obs_process.ps1 -Action start -Exe "$EXE_WIN")" || swl_die "start failed: $start_out"
obs_pid="$(sed -n 's/^pid=\([0-9][0-9]*\)$/\1/p' <<<"$start_out")"
[ -n "$obs_pid" ] || swl_die "no PID from start: $start_out"
swl_log "started $EXE_WIN --portable --multi --disable-updater --disable-missing-files-check --verbose: PID $obs_pid"

# --- 3. websocket checks ----------------------------------------------------
if ! swl_ps load_test.ps1 -Port "$SWL_WS_PORT" -ObsPid "$obs_pid" -TimeoutS "$TIMEOUT_S"; then
  fail "websocket checks failed"
fi

# --- 4. shut down, then log checks -----------------------------------------
stop_obs
[ "$stop_result" = graceful ] || swl_log "WARNING: OBS did not exit gracefully ($stop_result)"

all_log="$(obs_log)"
[ -n "$all_log" ] || fail "no OBS log in $PORTABLE_CONFIG/logs"
printf '%s\n' "$all_log" >"$LOG_COPY"
swl_log "OBS log copied to $LOG_COPY"

grep -qF "[$MODULE] loaded: plugin" <<<"$all_log" || fail "no '[$MODULE] loaded' line in the OBS log"
grep -m1 -F "[$MODULE] loaded: plugin" <<<"$all_log" | sed 's/^/[load-test] obs log: /'
grep -qF "Portable mode: true" <<<"$all_log" || fail "OBS did not run in portable mode"

# libobs 32.1.1 on Windows (obs-module.c, util/platform-windows.c):
# "LoadLibrary failed for '<path>': ..." and "Module '<path>' not loaded"
# when LoadLibrary fails, "Failed to load module file '<path>', ...",
# "Skipping module '<name>', ...", plus the version, init and locale
# failures. --verbose keeps the LOG_DEBUG ones in the log.
failure_patterns=(
  "LoadLibrary failed for '[^']*$MODULE"
  "Module '[^']*$MODULE[^']*' not loaded"
  "Failed to load module file '[^']*$MODULE"
  "Skipping module '[^']*$MODULE"
  "Module '[^']*$MODULE[^']*' compiled with newer libobs"
  "Failed to initialize module '[^']*$MODULE"
  # The default locale (en-US) did not load: data dir missing or misplaced.
  # A miss for the UI locale (e.g. en-GB) only means OBS falls back to
  # en-US, which ships.
  "Failed to load 'en-US' text for module: '[^']*$MODULE"
)
pattern="$(IFS='|'; echo "${failure_patterns[*]}")"
if grep -E "$pattern" <<<"$all_log"; then
  fail "OBS reported a load failure for $MODULE"
fi
grep -qE "^[0-9:.]+: +$MODULE\.dll$" <<<"$all_log" || fail "$MODULE.dll is not in the OBS 'Loaded Modules' list"
grep -m1 -E "^[0-9:.]+: +$MODULE\.dll$" <<<"$all_log" | sed 's/^/[load-test] obs log: /'
if grep -qF "Crash or unclean shutdown detected" <<<"$all_log"; then
  fail "OBS saw an unclean shutdown at start"
fi

swl_log "PASS"
