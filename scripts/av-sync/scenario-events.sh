#!/usr/bin/env bash
# SWIRL-188: the events hook of an A/V sync scenario. windows-av-sync-test.sh
# starts it (SWL_SYNC_EVENTS) when the recording starts:
#
#   scenario-events.sh <ingest container> <phone port in it> <run dir>
#
# and it runs the scenario's `at <s> <link-shape command>` lines
# (SWL_SCENARIO_FILE, parsed by scenario.py) at <s> seconds after its own
# start, each through link-shape.sh on that container and port, one after
# another. Every event logs one line with the clock time and the recording
# time (t=); the windows-av-sync-test.sh puts this output in
# <run dir>/events.log. On SIGTERM / SIGINT it stops the running link-shape.sh
# (which removes its shaping) and exits.
#
#   SWL_SCENARIO_FILE  the scenario (required)
#   SWL_LINK_SHAPE     the shaping tool (default: link-shape.sh next to this
#                      script; tests use a stub)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
container="${1:?usage: $0 <ingest container> <phone port in it> <run dir>}"
port="${2:?usage: $0 <ingest container> <phone port in it> <run dir>}"
run_dir="${3:?usage: $0 <ingest container> <phone port in it> <run dir>}"
scn="${SWL_SCENARIO_FILE:?SWL_SCENARIO_FILE is not set}"
shape="${SWL_LINK_SHAPE:-$here/link-shape.sh}"

t0="$EPOCHREALTIME"
rel() { awk -v a="$EPOCHREALTIME" -v b="$t0" 'BEGIN { printf "%.1f", a - b }'; }
say() { echo "$(date +%H:%M:%S) t=$(rel)s $*"; }

child=""
stop() {
  say "stopped (signal)"
  if [ -n "$child" ] && kill -0 "$child" 2>/dev/null; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  exit 143
}
trap stop TERM INT HUP

events="$(python3 -I "$here/scenario.py" events "$scn")" || { say "FAIL: cannot read the events of $scn"; exit 2; }
say "start: scenario $(basename "$scn"), container $container, port $port, run dir $run_dir"
if [ -z "$events" ]; then
  say "no events"
  exit 0
fi
if [ "$container" = - ]; then
  say "FAIL: no ingest container (a WSL ingest?): link shaping needs the Docker stack"
  exit 2
fi
st=0
while read -r at cmd; do
  # Wait until <at> s after the start (fractional sleeps; signals end them).
  while :; do
    left="$(awk -v at="$at" -v a="$EPOCHREALTIME" -v b="$t0" 'BEGIN { d = at - (a - b); printf "%.3f", (d > 0 ? d : 0) }')"
    [ "$left" != 0.000 ] || break
    sleep "$(awk -v d="$left" 'BEGIN { printf "%.3f", (d > 1 ? 1 : d) }')" &
    child=$!
    wait "$child" || true
    child=""
  done
  say "event at ${at} s: $cmd"
  # shellcheck disable=SC2086 # the command is words: squeeze 400 30
  "$shape" --container "$container" --port "$port" $cmd </dev/null &
  child=$!
  rc=0
  wait "$child" || rc=$?
  child=""
  if [ "$rc" = 0 ]; then say "event done: $cmd"; else say "WARNING: event failed (exit $rc): $cmd"; st=1; fi
done <<<"$events"
say "all events done"
exit "$st"
