#!/usr/bin/env bash
# One power-breakdown run: battery watts + temperatures + app power logs + a
# 30 s scheduler summary at 120 s.
#
#   scripts/android/power-run.sh <serial> <run-name> [seconds=360]
#   scripts/android/power-run.sh --self-test
#
# Set the phone up first (stream, switches, unplugged); this taps nothing.
# Writes ${SWIRL_POWER_OUT:-dist/power-runs}/<run-name>/:
# battery.txt, heat.csv, heat.csv.run.txt (modem and Wi-Fi radio times of this
# run: the phone's battery statistics are reset at the start), heat-summary.txt,
# pipepower.txt, sched.txt(+.pftrace), power.battery.csv (1 s battery power),
# power.pftrace, power-summary.txt.
# Reads dumpsys battery, thermalservice, logcat tags PipePower/CamPower, perfetto.
# Leaves nothing on the phone (sched-summary.py deletes its trace there).
# Refuses a plugged-in phone unless SWIRL_ALLOW_PLUGGED=1. adb goes through
# emu.sh, or $SWIRL_ADB (Linux adb) like heat-log.py.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-}" == "--self-test" ]]; then
  python3 "$here/sched-summary.py" --self-test
  python3 "$here/heat-log.py" --self-test
  python3 "$here/power-trace.py" --self-test
  bash -n "$here/power-run.sh"
  echo "power-run self-test ok"
  exit 0
fi
[[ $# -ge 2 ]] || { sed -n '2,13p' "$0"; exit 1; }
serial="$1"; name="$2"; seconds="${3:-360}"
dir="${SWIRL_POWER_OUT:-dist/power-runs}/$name"

# SWIRL_DEVICE picks the phone for emu.sh; SWIRL_ADB is a direct adb.
adb() {
  if [[ -n "${SWIRL_ADB:-}" ]]; then "$SWIRL_ADB" -s "$serial" "$@"
  else SWIRL_DEVICE="$serial" "$here/emu.sh" adb "$@"; fi
}

battery="$(adb shell dumpsys battery)"
if grep -Eq '(AC|USB|Wireless|Dock) powered: true' <<<"$battery" && [[ "${SWIRL_ALLOW_PLUGGED:-}" != 1 ]]; then
  echo "$serial is plugged in: the power figure would be wrong (SWIRL_ALLOW_PLUGGED=1 to override)" >&2
  exit 1
fi
mkdir -p "$dir"
{ echo "$battery"; echo "brightness: $(adb shell settings get system screen_brightness)"; } > "$dir/battery.txt"

# Own sessions (setsid) so the trap can kill each whole process group.
start="$(adb shell "date '+%m-%d %H:%M:%S.000'" | tr -d '\r')"
setsid python3 "$here/heat-log.py" --run-stats "$serial" "$dir/heat.csv" "$seconds" > "$dir/heat-summary.txt" &
heat=$!
setsid bash -c 'sleep 120; exec python3 "$1" "$2" "$3" 30 > /dev/null' _ \
  "$here/sched-summary.py" "$serial" "$dir/sched.txt" &
sched=$!
# Battery current once a second for the whole run (heat.csv gets a new value only every ~30 s).
setsid python3 "$here/power-trace.py" "$serial" "$dir/power" "$seconds" > "$dir/power-summary.txt" 2>&1 &
power=$!
trap 'kill -- -"$heat" -"$sched" -"$power" 2>/dev/null || true' EXIT INT TERM

wait "$sched" || echo "sched-summary failed" >&2
wait "$power" || echo "power-trace failed: $(tail -1 "$dir/power-summary.txt")" >&2
wait "$heat"
adb logcat -d -T "$start" -s PipePower:I CamPower:I > "$dir/pipepower.txt" || echo "logcat failed" >&2

tail -n +2 "$dir/heat-summary.txt"
tail -n 1 "$dir/power-summary.txt"
echo "--- sched summary (top 8) ---"
head -n 8 "$dir/sched.txt" 2>/dev/null || echo "(no sched summary)"
