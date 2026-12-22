#!/usr/bin/env bash
# Drive the Android emulator that runs natively on Windows (real GPU) from WSL.
#
# The emulator lives on Windows because inside WSL it only gets SwiftShader
# software rendering, which Twitch's login rejects as a bot browser. WSL
# talks to it through Windows' own adb.exe; `adb reverse` makes the local
# Supabase (published by Docker Desktop on Windows localhost:54321) reachable
# from the app as http://localhost:54321.
#
# Usage: scripts/android/emu.sh <command>
#   start     start the AVD on Windows (if not running) and wait for boot
#   install   build the debug APK, install it, set up reverse, launch the app
#   reverse   (re)create adb reverse for local Supabase (54321) and rest-api (8080)
#   launch    start the app
#   adb ...   run Windows adb with the given arguments
#
# This drives the shared emulator-5554. Rig work gets its own emulator with
# `scripts/dev/rig.sh emu ...` (SWIRL-299).
#
# Also works for a phone on USB: Windows adb sees it directly (no usbipd).
# Without SWIRL_DEVICE the emulator ($SWIRL_EMU_SERIAL, default emulator-5554)
# is the target whenever it is attached; `start` always checks the emulator.
# For a phone, or with more than one device, pick one by serial:
#   SWIRL_DEVICE=<serial from `emu.sh adb devices`> scripts/android/emu.sh install
set -euo pipefail

AVD="${SWIRL_AVD:-irl_pixel_36}"
WIN_SDK="${SWIRL_WIN_SDK:-}"
if [[ -z "$WIN_SDK" ]]; then
  win_localappdata="$(cmd.exe /c 'echo %LOCALAPPDATA%' 2>/dev/null | tr -d '\r')"
  WIN_SDK="$(wslpath "$win_localappdata")/Android/Sdk"
fi
ADB="$WIN_SDK/platform-tools/adb.exe"
EMULATOR="$WIN_SDK/emulator/emulator.exe"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ANDROID_DIR="$REPO_ROOT/mobile/android"
APK="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
PACKAGE="com.streamwizard.irl"
SUPABASE_PORT=54321
REST_API_PORT=8080

[[ -x "$ADB" ]] || { echo "Windows adb not found at $ADB (set SWIRL_WIN_SDK)" >&2; exit 1; }

EMU_SERIAL="${SWIRL_EMU_SERIAL:-emulator-5554}"
# >/dev/null, not grep -q: an early exit is SIGPIPE under pipefail.
listed() { "$ADB" devices | tr -d '\r' | grep "^$1[[:space:]]" >/dev/null; }

# Without SWIRL_DEVICE, target the emulator when it is attached, so a phone on
# USB (often held by another session's `s24` lock) is never picked by accident.
SERIAL_ARGS=()
if [[ -n "${SWIRL_DEVICE:-}" ]]; then SERIAL_ARGS=(-s "$SWIRL_DEVICE")
elif listed "$EMU_SERIAL"; then SERIAL_ARGS=(-s "$EMU_SERIAL"); fi

# Unscoped adb could reach a rig emulator (rig.sh emu, 5556..5584) or the S24.
adb_win() {
  # `devices` reaches no device: it is how one finds the serial to set.
  if [ ${#SERIAL_ARGS[@]} = 0 ] && [ "$*" = devices ]; then "$ADB" devices | tr -d '\r'; return; fi
  [ ${#SERIAL_ARGS[@]} -gt 0 ] ||
    { echo "$EMU_SERIAL is not attached: set SWIRL_DEVICE=<serial> (emu.sh never picks a device by itself)" >&2; exit 1; }
  "$ADB" "${SERIAL_ARGS[@]}" "$@" | tr -d '\r'
}

# Always asks the emulator, never whichever device adb would pick.
booted() { [[ "$("$ADB" -s "$EMU_SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == "1" ]]; }

cmd_start() {
  if booted; then echo "emulator already running ($EMU_SERIAL)"; return; fi
  if listed "$EMU_SERIAL"; then
    echo "emulator $EMU_SERIAL attached, still booting: waiting"
  else
    echo "starting $AVD on Windows..."
    # Detached so it outlives this shell; output goes to the Windows side.
    # -port: the shared AVD never lands on a rig port (5556..5584) when 5554 is busy.
    (cd /tmp && nohup "$EMULATOR" -avd "$AVD" -port "${EMU_SERIAL#emulator-}" -gpu host >/dev/null 2>&1 &)
  fi
  for _ in $(seq 1 120); do booted && { echo "booted"; return; }; sleep 2; done
  echo "emulator did not boot in time" >&2; exit 1
}

cmd_reverse() {
  adb_win reverse "tcp:$SUPABASE_PORT" "tcp:$SUPABASE_PORT" >/dev/null
  echo "adb reverse tcp:$SUPABASE_PORT -> Windows localhost:$SUPABASE_PORT"
  adb_win reverse "tcp:$REST_API_PORT" "tcp:$REST_API_PORT" >/dev/null
  echo "adb reverse tcp:$REST_API_PORT -> Windows localhost:$REST_API_PORT"
}

cmd_launch() { adb_win shell am start -n "$PACKAGE/.MainActivity" >/dev/null && echo "launched $PACKAGE"; }

cmd_install() {
  (cd "$ANDROID_DIR" && ./gradlew -q assembleDebug)
  adb_win install -r "$(wslpath -w "$APK")" | tail -1
  cmd_reverse
  cmd_launch
}

case "${1:-}" in
  start) cmd_start ;;
  install) cmd_install ;;
  reverse) cmd_reverse ;;
  launch) cmd_launch ;;
  adb) shift; adb_win "$@" ;;
  *) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
