#!/usr/bin/env bash
# SWIRL-188: the A/V sync regression test under disturbances. Runs scenarios
# (scripts/av-sync/scenarios/<name>.scn) one after another through
# scripts/obs-plugin/windows-av-sync-test.sh --fake-phone --no-build, then
# window-analyze.py on each recording and the scenario's checks
# (scenario.py), and prints one table: scenario x path (plugin, srt) x check,
# pass or FAIL with the numbers. Exit 0 only if every check passed.
#
# Usage: scripts/av-sync/run-scenarios.sh [--rig] [--rig-id ID] [--dry-run] [--out DIR] [name...]
#        scripts/av-sync/run-scenarios.sh --reanalyze DIR [name...]
#        scripts/av-sync/run-scenarios.sh --list
#   --rig          (SWIRL-215) run the scenarios in the caller's test rig
#                  instead: scripts/av-sync/rig-av-sync-test.sh --fake-phone
#                  --no-build (the rig's own ingest, fake phone, headless OBS
#                  and test user rig-<id>@local.test; the rig and its images
#                  are made when missing; the rig stays up at the end, the
#                  OBS does not). Same table, same checks
#   --rig-id ID    the rig (implies --rig; default: SWL_RIG_ID, else from the
#                  branch, as scripts/dev/rig.sh does)
#   name...        scenarios to run, in this order (default: all, in the order
#                  of ORDER below, then any other .scn file)
#   --dry-run      print the plan (each scenario, what windows-av-sync-test.sh
#                  makes of its settings, the expected run time) and start
#                  nothing
#   --out DIR      results (default ~/.cache/swl-av-sync/scenarios/<time>);
#                  one run dir per scenario: the recording, test.log,
#                  events.log, obs.log, windows.json, windows/<half>-pairs.csv,
#                  result.json, check.txt; summary.txt for the whole set
#   --reanalyze DIR  only window analysis + checks again on the run dirs in DIR
#                  (after a threshold change); starts no OBS, no stack
#   --list         the scenarios and what they do
#
# Per scenario it sets SWL_SYNC_RECORD_S, SWL_SYNC_FAKE_ARGS,
# SWL_SYNC_RESTART_AT_S / _GAP_S, SWL_SYNC_OUT_DIR and, when the scenario has
# `at` events, SWL_SYNC_EVENTS=scenario-events.sh + SWL_SCENARIO_FILE. Every
# other variable windows-av-sync-test.sh reads passes through unchanged
# (BUILD_DIR, SWL_INGEST_ENV_FILE, SWL_SUPABASE_DIR, SWL_WIN_DIR, ...; see its
# --help). SWL_SCENARIO_DIR and SWL_SCENARIO_TEST replace the scenario dir
# and the test script (for tests of this runner). SWL_PLUGIN_TEST_USER defaults to swirl46-a@local.test here: a run
# never uses the main account's stream key. With --rig the same variables go
# to rig-av-sync-test.sh (see its --help for what a rig supports), plus
# SWL_RIG_ID with --rig-id.
#
# Locks: with --rig none (a rig shares no OBS, stack, port or test user;
# SWL_PLUGIN_TEST_USER is not used and not set). Without --rig, before a real
# run hold (scripts/dev/lock.sh): obs (the Windows test OBS), stack (the
# plugin test stack, ports 7001/7100/9100), user-a (or user-b with
# SWL_PLUGIN_TEST_USER=swirl46-b@local.test). Either way
# the local rest-api and Supabase must run. This script takes no lock itself.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
SCN_DIR="${SWL_SCENARIO_DIR:-$HERE/scenarios}"
SCENARIO="$HERE/scenario.py"
WINDOWS="$HERE/window-analyze.py"
EVENTS="$HERE/scenario-events.sh"
ORDER=(steady clock-plus-80 clock-plus-500 clock-minus-300 drop-audio-250 squeeze-400k loss-jitter outage-8s outage-20s outage-fake reconnect)

log() { echo "[scenarios] $*"; }
die() {
  echo "[scenarios] FAIL: $*" >&2
  exit 2
}

dry_run=0
out=""
reanalyze=""
list=0
rig=0
names=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1; shift ;;
    --out) out="${2:?--out needs a dir}"; shift 2 ;;
    --reanalyze) reanalyze="${2:?--reanalyze needs a dir}"; shift 2 ;;
    --list) list=1; shift ;;
    --rig) rig=1; shift ;;
    --rig-id) rig=1; export SWL_RIG_ID="${2:?--rig-id needs an id}"; shift 2 ;;
    -h | --help) awk 'NR > 1 && /^#/ { print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) names+=("$1"); shift ;;
  esac
done
if [ "$rig" = 1 ]; then
  TEST="${SWL_SCENARIO_TEST:-$HERE/rig-av-sync-test.sh}"
  TEST_NAME=rig-av-sync-test.sh
else
  TEST="${SWL_SCENARIO_TEST:-$REPO_ROOT/scripts/obs-plugin/windows-av-sync-test.sh}"
  TEST_NAME=windows-av-sync-test.sh
fi

command -v python3 >/dev/null 2>&1 || die "python3 not found"
all=("${ORDER[@]}")
for f in "$SCN_DIR"/*.scn; do
  n="$(basename "$f" .scn)"
  case " ${all[*]} " in *" $n "*) ;; *) all+=("$n") ;; esac
done
[ "${#names[@]}" -gt 0 ] || names=("${all[@]}")
for n in "${names[@]}"; do
  [ -f "$SCN_DIR/$n.scn" ] || die "no scenario '$n' (see --list)"
done
files=()
for n in "${names[@]}"; do files+=("$SCN_DIR/$n.scn"); done
if ! problems="$(python3 -I "$SCENARIO" validate "${files[@]}" 2>&1)"; then
  echo "$problems" | sed 's/^/[scenarios] /' >&2
  die "scenario file problems (above)"
fi

if [ "$list" = 1 ]; then
  for n in "${all[@]}"; do python3 -I "$SCENARIO" describe "$SCN_DIR/$n.scn" | head -n 2; done
  exit 0
fi

if [ "$rig" = 1 ]; then
  # The rig has its own test user; rig-av-sync-test.sh refuses this variable.
  unset SWL_PLUGIN_TEST_USER
  USER_NOTE="the rig's own test user rig-<id>@local.test; no lock needed (a rig)"
else
  export SWL_PLUGIN_TEST_USER="${SWL_PLUGIN_TEST_USER:-swirl46-a@local.test}"
  USER_NOTE="test user $SWL_PLUGIN_TEST_USER"
fi

# scenario_env <name>: the env assignments for windows-av-sync-test.sh, into
# the array senv (from scenario.py plan: scn_* variables).
scenario_env() {
  local scn="$SCN_DIR/$1.scn" run="$2" plan
  plan="$(python3 -I "$SCENARIO" plan "$scn")" || die "cannot plan $1"
  eval "$plan"
  senv=(SWL_SYNC_RECORD_S="$scn_record_s" SWL_SYNC_FAKE_ARGS="$scn_fake_args"
    SWL_SYNC_RESTART_AT_S="$scn_restart_at" SWL_SYNC_RESTART_GAP_S="$scn_restart_gap"
    SWL_SYNC_OUT_DIR="$run" SWL_SCENARIO_FILE="$scn")
  if [ "$scn_events" -gt 0 ]; then senv+=(SWL_SYNC_EVENTS="$EVENTS"); else senv+=(SWL_SYNC_EVENTS=); fi
}

# analyze_one <name> <run dir>: window-analyze.py + scenario.py check;
# result.json in the run dir either way.
analyze_one() {
  local name="$1" run="$2" scn="$SCN_DIR/$1.scn" rec kind wname s len
  local -a wargs=()
  rec="$(ls -t "$run"/swl-avsync-*.mkv 2>/dev/null | head -n 1 || true)"
  if [ -z "$rec" ]; then
    log "$name: no recording in $run (see test.log)"
  else
    local wlist
    if ! wlist="$(python3 -I "$SCENARIO" windows "$scn" "$run")"; then
      log "$name: cannot place the windows (recording.env?)"
    else
      while read -r kind wname s len; do
        [ -n "$kind" ] || continue
        wargs+=("--$kind" "$wname:$s:$len")
      done <<<"$wlist"
      log "$name: window analysis of $(basename "$rec") (${#wargs[@]} / 2 windows)"
      rm -f "$run/windows.json"
      nice -n 19 python3 -I "$WINDOWS" "$rec" "${wargs[@]}" --json "$run/windows.json" \
        --pairs-dir "$run/windows" --workdir "$run/windows" 2>&1 | tee "$run/window-analyze.txt" || true
    fi
  fi
  python3 -I "$SCENARIO" check "$scn" "$run" --json "$run/result.json" | tee "$run/check.txt" || true
  if [ ! -f "$run/result.json" ]; then
    # scenario.py could not even judge (bad recording.env): a failing result.
    python3 -I - "$name" "$run" <<'PY'
import json, os, sys
name, run = sys.argv[1:3]
json.dump({"scenario": name, "run_dir": run, "pass": False,
           "rows": [{"path": "-", "check": "run", "pass": False, "detail": "no result (see check.txt / test.log)"}]},
          open(os.path.join(run, "result.json"), "w"), indent=2)
PY
  fi
}

summary() {
  local dir="$1" n
  local -a res=()
  shift
  for n in "$@"; do res+=("$dir/$n/result.json"); done
  echo
  log "summary (${#res[@]} scenarios, $dir)"
  local st=0
  python3 -I "$SCENARIO" summary "${res[@]}" | tee "$dir/summary.txt" || st=1
  return "$st"
}

if [ -n "$reanalyze" ]; then
  [ -d "$reanalyze" ] || die "no dir $reanalyze"
  done_names=()
  for n in "${names[@]}"; do
    [ -d "$reanalyze/$n" ] || continue
    analyze_one "$n" "$reanalyze/$n"
    done_names+=("$n")
  done
  [ "${#done_names[@]}" -gt 0 ] || die "no scenario run dirs in $reanalyze"
  summary "$reanalyze" "${done_names[@]}"
  exit $?
fi

out="${out:-${XDG_CACHE_HOME:-$HOME/.cache}/swl-av-sync/scenarios/$(date +%Y%m%d-%H%M%S)}"

if [ "$dry_run" = 1 ]; then
  total_rec=0
  log "dry run: nothing is started. ${#names[@]} scenario(s), results would go to $out/<name>"
  if [ "$rig" = 1 ]; then
    log "$USER_NOTE; rig-av-sync-test.sh in the rig ${SWL_RIG_ID:-of this branch}; rest-api + Supabase running"
  else
    log "$USER_NOTE; needs the locks obs, stack, user-a (or user-b); rest-api + Supabase running"
  fi
  for n in "${names[@]}"; do
    echo
    python3 -I "$SCENARIO" describe "$SCN_DIR/$n.scn"
    scenario_env "$n" "$out/$n"
    total_rec=$((total_rec + scn_record_s))
    echo "  env               ${senv[*]}"
    echo "  runs              $TEST --fake-phone --no-build"
    plan_out="$(env "${senv[@]}" "$TEST" --fake-phone --no-build --dry-run 2>&1)" || {
      echo "$plan_out" | sed 's/^/    /'
      die "$TEST_NAME --dry-run failed for $n"
    }
    grep -E "dry run|fake phone ->|fake args|restart |events hook|recording  " <<<"$plan_out" | sed 's/^/    | /' || true
    echo "  then              window-analyze.py on the windows, scenario.py check"
  done
  # Measured with the audit chain (fakechain.log): about 60 s + 20 % of the
  # recording per run for setup and the script's own analysis; the window
  # analysis adds about 15 %.
  est=$((total_rec * 135 / 100 + ${#names[@]} * 60))
  echo
  log "recording total $((total_rec / 60)) min $((total_rec % 60)) s; whole run about $((est / 60)) min"
  if [ -x "$REPO_ROOT/scripts/dev/lock.sh" ]; then
    log "lock status now:"
    "$REPO_ROOT/scripts/dev/lock.sh" status 2>&1 | sed 's/^/    /' || true
  fi
  exit 0
fi

[ -x "$TEST" ] || die "no $TEST"
mkdir -p "$out"
log "results in $out; $USER_NOTE; scenarios: ${names[*]}"
trap 'log "interrupted"; exit 130' INT TERM HUP
for n in "${names[@]}"; do
  run="$out/$n"
  mkdir -p "$run"
  scenario_env "$n" "$run"
  log "=== $n: $(date +%H:%M:%S), ${scn_record_s} s recording -> $run"
  st=(1)
  {
    env "${senv[@]}" "$TEST" --fake-phone --no-build 2>&1 | tee "$run/test.log"
    st=("${PIPESTATUS[@]}")
  } || true
  # Exit 1 can still leave a good recording (the script's whole-file analysis
  # fails when a disturbance freezes a half): the windows decide.
  log "$n: $TEST_NAME exit ${st[0]}"
  analyze_one "$n" "$run"
done
summary "$out" "${names[@]}"
