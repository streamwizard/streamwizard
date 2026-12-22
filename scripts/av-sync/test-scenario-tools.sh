#!/usr/bin/env bash
# SWIRL-188: tests of the A/V sync scenario tools without OBS, Docker or a
# network: link-shape.sh (with a stub docker: the shaping is removed after a
# normal end, SIGTERM and SIGHUP), scenario-events.sh (timing, order, SIGTERM
# stops a running event), the SWL_SYNC_FAKE_ARGS / SWL_SYNC_EVENTS checks of
# windows-av-sync-test.sh (--dry-run), scenario.py --self-test,
# run-scenarios.sh --dry-run for every scenario, and (unless --quick)
# window-analyze.py --self-test plus one end-to-end run-scenarios.sh pass with
# a stub test script that makes synthetic side-by-side recordings: one good
# scenario, one with link-shape events, one that must fail exactly two checks.
#
# Usage: scripts/av-sync/test-scenario-tools.sh [--quick] [--keep]
# Runs everything under nice -n 19 in a temp dir (kept with --keep). Exit 0
# when every test passed. Starts nothing outside the temp dir.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
quick=0
keep=0
for a in "$@"; do
  case "$a" in
    --quick) quick=1 ;;
    --keep) keep=1 ;;
    -h | --help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown argument $a" >&2; exit 2 ;;
  esac
done
T="$(mktemp -d "${TMPDIR:-/tmp}/scenario-tools-test.XXXXXX")"
[ "$keep" = 1 ] || trap 'rm -rf "$T"' EXIT
pass=0
failn=0
ok() { echo "  ok   $*"; pass=$((pass + 1)); }
bad() { echo "  FAIL $*"; failn=$((failn + 1)); }
check() { # check <label> <command...>
  local label="$1"
  shift
  if "$@" >"$T/last.out" 2>&1; then ok "$label"; else bad "$label"; sed 's/^/       | /' "$T/last.out" | tail -n 15; fi
}

echo "== syntax"
for f in "$HERE"/link-shape.sh "$HERE"/scenario-events.sh "$HERE"/run-scenarios.sh "$HERE"/test-scenario-tools.sh \
  "$REPO_ROOT"/scripts/obs-plugin/windows-av-sync-test.sh "$HERE"/rig-av-sync-test.sh "$HERE"/analyze-recording.sh; do
  check "bash -n $(basename "$f")" bash -n "$f"
done
if command -v shellcheck >/dev/null 2>&1; then
  check "shellcheck" shellcheck -x "$HERE"/link-shape.sh "$HERE"/scenario-events.sh "$HERE"/run-scenarios.sh
else
  echo "  (shellcheck not installed: skipped)"
fi

echo "== scenario.py"
check "scenario.py --self-test" python3 -I "$HERE/scenario.py" --self-test
check "av-sync-slew.py --self-test" python3 -I "$HERE/../obs-plugin/av-sync-slew.py" --self-test
check "every scenario file is valid" python3 -I "$HERE/scenario.py" validate "$HERE"/scenarios/*.scn

echo "== link-shape.sh"
# A stub docker: logs the sidecar's shell script (its last argument), one
# record per call, and takes a moment like a real sidecar.
cat >"$T/docker" <<'EOF'
#!/usr/bin/env bash
{ echo "--- call"; echo "${@: -1}"; } >>"$STUB_LOG"
sleep 0.2
EOF
chmod +x "$T/docker"
LS="$HERE/link-shape.sh"
calls() { grep -c '^--- call' "$1" 2>/dev/null || echo 0; }
last_is_remove() { tail -n 1 "$1" | grep -q '^tc qdisc del dev eth0 ingress' && ! awk '/^--- call/{n++} n==2' "$1" | grep -q 'qdisc replace'; }
for spec in "squeeze 400 30|tbf rate 400kbit burst 4000 limit 100000" "loss 3 30 20 180|netem loss 3% delay 30ms 20ms" \
  "outage 8|netem loss 100%"; do
  cmd="${spec%%|*}"
  want="${spec#*|}"
  # shellcheck disable=SC2086
  check "dry run: $cmd -> $want on udp dport 7100" bash -c "'$LS' --container c1 --dry-run $cmd | grep -F -- 'root $want' | grep -q 'dport 7100 0xffff'"
done
for wrong in "squeeze 4 30" "squeeze 400" "loss 0 30 20 10" "loss 3 x 20 10" "outage 0" "jump 1" ; do
  # shellcheck disable=SC2086
  check "rejects '$wrong'" bash -c "! '$LS' --container c1 --dry-run $wrong"
done
check "rejects a missing / odd container" bash -c "! '$LS' squeeze 400 1 && ! '$LS' --container 'a;b' squeeze 400 1"
export STUB_LOG="$T/docker-normal.log"
check "normal end: applied, then removed (2 sidecars)" bash -c \
  "SWL_SHAPE_DOCKER='$T/docker' '$LS' --container c1 --port 7123 squeeze 400 1 && [ \$(grep -c '^--- call' '$STUB_LOG') = 2 ] \
   && grep -q 'dport 7123 0xffff' '$STUB_LOG' && tail -n 1 '$STUB_LOG' | grep -q '^tc qdisc del'"
# Not INT: a background job of a script starts with SIGINT ignored (bash), so
# Ctrl-C reaches link-shape.sh as the SIGTERM of the script that started it.
for sig in TERM HUP; do
  export STUB_LOG="$T/docker-$sig.log"
  SWL_SHAPE_DOCKER="$T/docker" "$LS" --container c1 outage 30 >"$T/ls-$sig.out" 2>&1 &
  p=$!
  sleep 1
  kill -"$sig" "$p"
  t0=$SECONDS
  wait "$p" || true
  if [ "$(calls "$STUB_LOG")" = 2 ] && last_is_remove "$STUB_LOG" && [ $((SECONDS - t0)) -le 3 ]; then
    ok "SIG$sig during the shaping: removed at once (2 sidecars)"
  else
    bad "SIG$sig during the shaping"; cat "$STUB_LOG" "$T/ls-$sig.out" | sed 's/^/       | /'
  fi
done
export STUB_LOG="$T/docker-clear.log"
check "clear: one removing sidecar" bash -c "SWL_SHAPE_DOCKER='$T/docker' '$LS' --container c1 clear && [ \$(grep -c '^--- call' '$STUB_LOG') = 1 ]"

echo "== scenario-events.sh"
mkdir -p "$T/scn" "$T/run"
printf 'name ev\nrecord_s 60\nat 1 squeeze 400 2\nat 2 outage 1\nwindow w 10 20\n' >"$T/scn/ev.scn"
export STUB_LOG="$T/docker-ev.log"
SWL_SHAPE_DOCKER="$T/docker" SWL_SCENARIO_FILE="$T/scn/ev.scn" "$HERE/scenario-events.sh" c1 7100 "$T/run" >"$T/ev.log" 2>&1 || true
# Event 1 at ~1 s for 2 s, event 2 right after it (~3 s): 4 sidecars.
t1="$(sed -n 's/.* t=\([0-9.]*\)s event at 1 s: squeeze 400 2/\1/p' "$T/ev.log")"
t2="$(sed -n 's/.* t=\([0-9.]*\)s event at 2 s: outage 1/\1/p' "$T/ev.log")"
if [ "$(calls "$STUB_LOG")" = 4 ] && awk -v a="$t1" -v b="$t2" 'BEGIN { exit !(a >= 0.9 && a <= 1.6 && b >= 3.0 && b <= 4.2) }' &&
  grep -q "all events done" "$T/ev.log"; then
  ok "two events in order, on time (t=$t1 s, t=$t2 s), each applied and removed"
else
  bad "events timing / order"; sed 's/^/       | /' "$T/ev.log"
fi
printf 'name long\nrecord_s 60\nat 0 squeeze 400 30\nwindow w 40 15\n' >"$T/scn/long.scn"
export STUB_LOG="$T/docker-evterm.log"
SWL_SHAPE_DOCKER="$T/docker" SWL_SCENARIO_FILE="$T/scn/long.scn" "$HERE/scenario-events.sh" c1 7100 "$T/run" >"$T/evterm.log" 2>&1 &
p=$!
sleep 1.5
kill -TERM "$p"
t0=$SECONDS
rc=0
wait "$p" || rc=$?
if [ "$rc" = 143 ] && [ "$(calls "$STUB_LOG")" = 2 ] && last_is_remove "$STUB_LOG" && [ $((SECONDS - t0)) -le 3 ]; then
  ok "SIGTERM during an event: the shaping is removed, exit 143"
else
  bad "SIGTERM during an event (exit $rc)"; cat "$T/evterm.log" "$STUB_LOG" | sed 's/^/       | /'
fi
check "no container (-): fails without shaping" bash -c "! SWL_SCENARIO_FILE='$T/scn/ev.scn' '$HERE/scenario-events.sh' - 7100 '$T/run'"

echo "== windows-av-sync-test.sh settings (--dry-run only)"
AV="$REPO_ROOT/scripts/obs-plugin/windows-av-sync-test.sh"
check "SWL_SYNC_FAKE_ARGS shows in the plan" bash -c "SWL_SYNC_FAKE_ARGS='--clock-ppm 80 --loss 1' '$AV' --fake-phone --no-build --dry-run | grep -q 'fake args  *--clock-ppm 80 --loss 1'"
check "SWL_SYNC_FAKE_ARGS refuses --to" bash -c "! SWL_SYNC_FAKE_ARGS='--to 1.2.3.4:5' '$AV' --fake-phone --no-build --dry-run"
check "SWL_SYNC_FAKE_ARGS needs --fake-phone" bash -c "! SWL_SYNC_FAKE_ARGS='--clock-ppm 1' '$AV' --phone --no-build --dry-run"
check "SWL_SYNC_EVENTS must be executable" bash -c "! SWL_SYNC_EVENTS='$T/nope' '$AV' --fake-phone --no-build --dry-run"
check "SWL_SYNC_EVENTS shows in the plan" bash -c "SWL_SYNC_EVENTS='$HERE/scenario-events.sh' '$AV' --fake-phone --no-build --dry-run | grep -q 'events hook .*scenario-events.sh'"
check "no settings: no fake args / events lines" bash -c "out=\$(env -u SWL_SYNC_FAKE_ARGS -u SWL_SYNC_EVENTS '$AV' --fake-phone --no-build --dry-run) && ! grep -qE 'fake args|events hook' <<<\"\$out\""

echo "== rig-av-sync-test.sh settings (--dry-run only, SWIRL-215)"
RAV="$HERE/rig-av-sync-test.sh"
check "rig: SWL_SYNC_FAKE_ARGS shows in the plan" bash -c "SWL_SYNC_FAKE_ARGS='--clock-ppm 80' '$RAV' --id t9 --dry-run | grep -q 'fake args  *--clock-ppm 80'"
check "rig: SWL_SYNC_FAKE_ARGS refuses --to" bash -c "! SWL_SYNC_FAKE_ARGS='--to 1.2.3.4:5' '$RAV' --id t9 --dry-run"
check "rig: SWL_SYNC_EVENTS must be executable" bash -c "! SWL_SYNC_EVENTS='$T/nope' '$RAV' --id t9 --dry-run"
check "rig: the events hook gets this rig's ingest container" bash -c "
  SWL_SYNC_EVENTS='$HERE/scenario-events.sh' '$RAV' --id t9 --dry-run | grep -q 'events hook .*scenario-events.sh <ingest container of swl-rig-t9> 7100'"
check "rig: the restart list shows in the plan" bash -c "SWL_SYNC_RESTART_AT_S=30,90 '$RAV' --id t9 --dry-run | grep -q 'restart  *stop at 30 90 s'"
check "rig: the recording leads the measured part by 11 s" bash -c "SWL_SYNC_RECORD_S=60 '$RAV' --id t9 --dry-run | grep -q 'recording  *71 s (11 s lead + 60 s measured)'"
for v in SWL_SYNC_SECOND_PLUGIN=1 SWL_SYNC_PLUGIN_TRACE=1 SWL_SYNC_FAULTS=1:fault_decode_stall_ms=1 SWL_SYNC_GO_FILE=/x \
  SWL_SYNC_SRT_VIDEO_HOLE=40+10 SWL_PLUGIN_TEST_USER=swirl46-a@local.test SWL_FAKE_PHONE_TO=1.2.3.4:7100; do
  check "rig: refuses $v (not available in a rig, exit 2)" bash -c "env $v '$RAV' --id t9 --dry-run >/dev/null 2>&1; [ \$? = 2 ]"
done
check "rig: --phone is refused" bash -c "! '$RAV' --id t9 --phone --dry-run"
check "rig: SWL_RIG_SYNC_SKIP_S below 5 is refused" bash -c "! SWL_RIG_SYNC_SKIP_S=3 '$RAV' --id t9 --dry-run"

echo "== run-scenarios.sh --dry-run"
check "dry run of every scenario" "$HERE/run-scenarios.sh" --dry-run
check "unknown scenario refused" bash -c "! '$HERE/run-scenarios.sh' --dry-run no-such-scenario"
check "--rig dry run of every scenario: the rig test, no locks, no SWL_PLUGIN_TEST_USER" bash -c "
  out=\$(SWL_PLUGIN_TEST_USER=swirl46-b@local.test '$HERE/run-scenarios.sh' --rig-id t9 --dry-run) \
  && grep -q 'no lock needed' <<<\"\$out\" && grep -q 'rig-av-sync-test.sh --fake-phone --no-build' <<<\"\$out\" \
  && grep -q 'dry run, rig swl-rig-t9' <<<\"\$out\" && ! grep -q 'needs the locks' <<<\"\$out\" \
  && [ \$(grep -c 'recording  ' <<<\"\$out\") = \$(ls '$HERE'/scenarios/*.scn | wc -l) ]"
check "without --rig the Windows test as before" bash -c "
  '$HERE/run-scenarios.sh' --dry-run steady | grep -q 'windows-av-sync-test.sh --fake-phone --no-build'"

if [ "$quick" = 1 ]; then
  echo "== media tests skipped (--quick)"
else
  echo "== window-analyze.py --self-test"
  check "window-analyze.py --self-test" nice -n 19 python3 -I "$HERE/window-analyze.py" --self-test --workdir "$T/wa"

  echo "== run-scenarios.sh end to end with a stub test script"
  # Three scenarios: good (clean), shaped (link-shape events through the
  # events hook and the stub docker), bad (SRT audio 30 ms later from 30.5 s
  # and an OBS TS_SMOOTHING line for the plugin at 40 s: exactly the srt
  # offset_stable and plugin obs_events checks fail).
  mkdir -p "$T/e2e/scn" "$T/e2e/cache"
  printf 'name good\nrecord_s 60\nwindow w1 5 25\nwindow w2 32 25\n' >"$T/e2e/scn/good.scn"
  printf 'name shaped\nrecord_s 60\nat 1 squeeze 400 2\nset guard_s 1\nwindow w1 5 25\nwindow w2 32 25\n' >"$T/e2e/scn/shaped.scn"
  printf 'name bad\nrecord_s 60\nwindow w1 5 25\nwindow w2 32 25\n' >"$T/e2e/scn/bad.scn"
  cat >"$T/e2e/stub-test.sh" <<'EOF'
#!/usr/bin/env bash
# Stands in for windows-av-sync-test.sh --fake-phone --no-build: a synthetic
# 1920x1080 side-by-side recording, obs.log, recording.env, the events hook.
set -euo pipefail
run="$SWL_SYNC_OUT_DIR"
name="$(basename "$SWL_SCENARIO_FILE" .scn)"
mkdir -p "$run"
echo "stub: $* record=$SWL_SYNC_RECORD_S fake=[$SWL_SYNC_FAKE_ARGS] restart=$SWL_SYNC_RESTART_AT_S events=[${SWL_SYNC_EVENTS:-}] user=$SWL_PLUGIN_TEST_USER"
printf 'rec_start_epoch=%s\nstream_offset_s=12.000\n' "$EPOCHREALTIME" >"$run/recording.env"
ev=""
if [ -n "${SWL_SYNC_EVENTS:-}" ]; then "$SWL_SYNC_EVENTS" stubc 7100 "$run" >>"$run/events.log" 2>&1 & ev=$!; fi
src="$STUB_CACHE/sync.mp4"
[ -s "$src" ] || nice -n 19 bash "$STUB_HERE/make-sync-video.sh" "$src" 64 >/dev/null 2>&1
step="anull"
[ "$name" != bad ] || step="asplit[p][q];[p]atrim=0:30.5[x];[q]atrim=30.5,asetpts=PTS-STARTPTS,adelay=1440S:all=1[y];[x][y]concat=n=2:v=0:a=1"
nice -n 19 ffmpeg -hide_banner -loglevel error -y -i "$src" -filter_complex \
  "[0:v]scale=960:1080,split[l][r];[l][r]hstack=inputs=2,format=yuv420p[v];[0:a]asplit[a0][a1s];[a1s]${step}[a1]" \
  -map "[v]" -map "[a0]" -map "[a1]" -c:v libx264 -preset ultrafast -crf 23 -g 30 -bf 0 -c:a aac -b:a 128k \
  -t "$SWL_SYNC_RECORD_S" "$run/swl-avsync-20261124-120000.mkv"
{
  echo "12:00:00.000: ==== Recording Start ==============================================="
  for i in 0 1 2 3 4 5; do
    printf '12:00:%02d.500: [streamwizard-live] source '"'"'swl-avsync-plugin'"'"': live, latency %s ms (min 1 max 2)\n' $((i * 10)) "2370.$i"
  done
  [ "$name" != bad ] || echo "12:00:40.000: Audio timestamp for 'swl-avsync-plugin' exceeded TS_SMOOTHING_THRESHOLD, diff=70010442 ns"
  echo "12:01:00.000: ==== Recording Stop ================================================"
} | sed 's/$/\r/' >"$run/obs.log"
[ -z "$ev" ] || wait "$ev" || true
echo "stub: done"
EOF
  chmod +x "$T/e2e/stub-test.sh"
  export STUB_LOG="$T/docker-e2e.log" STUB_CACHE="$T/e2e/cache" STUB_HERE="$HERE"
  rc=0
  env -u SWL_PLUGIN_TEST_USER SWL_SHAPE_DOCKER="$T/docker" SWL_SCENARIO_DIR="$T/e2e/scn" SWL_SCENARIO_TEST="$T/e2e/stub-test.sh" \
    "$HERE/run-scenarios.sh" --out "$T/e2e/out" good shaped bad >"$T/e2e.log" 2>&1 || rc=$?
  sum="$T/e2e/out/summary.txt"
  fails="$({ grep -E '  FAIL  ' "$sum" 2>/dev/null || true; } | awk '{print $1 "/" $2 "/" $3}' | sort | tr '\n' ' ')"
  if [ "$rc" = 1 ] && [ "$fails" = "bad/plugin/obs_events bad/srt/offset_stable " ] &&
    grep -q "^good .*offset_stable  pass" "$sum" && grep -q "^shaped .*obs_events" "$sum" &&
    grep -q "31 of 33 checks passed" "$sum"; then
    ok "good + shaped pass, bad fails exactly srt offset_stable and plugin obs_events; exit 1"
  else
    bad "end to end (exit $rc, failed: $fails)"; sed 's/^/       | /' "$T/e2e.log" | tail -n 40
  fi
  if grep -q "\[link-shape\] on: squeeze 400 kbit/s for 2 s (container stubc, udp dport 7100" "$T/e2e/out/shaped/events.log" &&
    grep -q "\[link-shape\] off: squeeze" "$T/e2e/out/shaped/events.log" && grep -q "user=swirl46-a@local.test" "$T/e2e/out/good/test.log" &&
    grep -q "events=\[\]" "$T/e2e/out/good/test.log" && grep -q "events=\[.*scenario-events.sh\]" "$T/e2e/out/shaped/test.log"; then
    ok "events hook ran link-shape in the shaped scenario only; test user swirl46-a@local.test by default"
  else
    bad "events hook / env pass-through"; cat "$T/e2e/out/shaped/events.log" "$T/e2e/out/good/test.log" 2>/dev/null | sed 's/^/       | /'
  fi
  rc=0
  SWL_SCENARIO_DIR="$T/e2e/scn" "$HERE/run-scenarios.sh" --reanalyze "$T/e2e/out" good bad >"$T/e2e-re.log" 2>&1 || rc=$?
  if [ "$rc" = 1 ] && grep -q "20 of 22 checks passed" "$T/e2e/out/summary.txt"; then
    ok "--reanalyze gives the same verdict without running anything"
  else
    bad "--reanalyze (exit $rc)"; sed 's/^/       | /' "$T/e2e-re.log" | tail -n 20
  fi

  echo "== run-scenarios.sh --rig end to end: the real rig-av-sync-test.sh on a stub rig (SWIRL-215)"
  # Stub rig.sh, docker, rig-user.py, fake-phone auth and fixture: the rig
  # test runs its real flow (fixture, rig, user, OBS, fake phone, scene,
  # record with the events hook, logs, analysis) on a synthetic 1920x1080
  # side-by-side recording, in real time (a 20 s scenario).
  R="$T/rigstub"
  mkdir -p "$R/scn" "$R/secrets/stubrig/obs/rec" "$R/fx"
  touch "$R/fx/sync.h264" "$R/fx/sync.aac"
  printf 'name rigshort\nrecord_s 20\nat 2 squeeze 400 2\nset guard_s 1\nwindow w 8 11\n' >"$R/scn/rigshort.scn"
  cat >"$R/rig.sh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIR/rig-calls.log"
id="${SWL_RIG_ID:-?}"
case "$1" in
  name) echo "$id" ;;
  id) echo "cid-$id" ;;
  user) echo "rig-$id@local.test" ;;
  up) echo "[rig] up" ;;
  status) echo "obs     cpus 8-13" ;;
  logs) echo "ingest-1 | INFO session started session=0123" ;;
  phone)
    echo "PHONE token=${SWL_ACCESS_TOKEN:+set} key=${SWL_STREAM_KEY:+set} name=${SWL_RIG_PHONE_NAME:-} fixture=${SWL_RIG_FIXTURE_DIR:-} args=${*:2}" >>"$STUB_DIR/rig-calls.log"
    echo "session 0123456789abcdef (protocol v1)"
    echo $$ >"$STUB_DIR/phone.pid"
    exec sleep 600 ;;
  obs)
    case "$2" in
      build | up | down) echo "[rig] obs $2" ;;
      logs) cat "$STUB_DIR/obs.log" ;;
      exec)
        case "$3" in
          scene) echo "[rig] ok: live on both after 1.0 s" ;;
          record)
            n="${4%.*}"
            t0=$SECONDS
            echo "[rig] ok: recording for $n s"
            out="$SWL_RIG_SECRETS_ROOT/$id/obs/rec/swl-avsync-20261126-120000.mkv"
            nice -n 19 ffmpeg -hide_banner -loglevel error -y -i "$STUB_CACHE/sync.mp4" -filter_complex \
              "[0:v]scale=960:1080,split[l][r];[l][r]hstack=inputs=2,format=yuv420p[v];[0:a]asplit[a0][a1]" \
              -map "[v]" -map "[a0]" -map "[a1]" -c:v libx264 -preset ultrafast -crf 23 -g 30 -bf 0 -c:a aac -b:a 128k \
              -t "$n" "$out"
            {
              echo "12:00:00.000: ==== Recording Start ==============================================="
              for i in 0 1 2; do
                printf '12:00:%02d.500: [streamwizard-live] source '"'"'swl-avsync-plugin'"'"': live, latency %s ms (min 1 max 2)\n' $((i * 10)) "2370.$i"
              done
              printf '12:00:%02d.000: ==== Recording Stop ================================================\n' "$n"
            } >"$STUB_DIR/obs.log"
            left=$((n - (SECONDS - t0)))
            [ "$left" -le 0 ] || sleep "$left"
            echo 'stats_delta={"wall_s": 1.0, "render_lagged": 0, "render_total": 30, "output_skipped": 0, "output_total": 30, "render_pct": 0.0, "output_pct": 0.0, "samples": []}'
            echo "path=/rec/swl-avsync-20261126-120000.mkv" ;;
          *) echo "[rig] ok: $3" ;;
        esac ;;
    esac ;;
esac
EOF
  cat >"$R/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIR/docker-calls.log"
case " $* " in
  " rm -f "*) [ -f "$STUB_DIR/phone.pid" ] && kill "$(cat "$STUB_DIR/phone.pid")" 2>/dev/null; rm -f "$STUB_DIR/phone.pid" ;;
  *"{{.State.Running}}"*) echo true ;;
  *"{{range .Config.Env}}"*) printf 'SWL_SRT_EGRESS_LATENCY_MS=300\nRUST_LOG=info\n' ;;
esac
exit 0
EOF
  cat >"$R/auth.py" <<'EOF'
import os, sys
fd = int(sys.argv[sys.argv.index("--export-fd") + 1])
with os.fdopen(fd, "w") as f:
    f.write("export SWL_ACCESS_TOKEN=tok-SECRET-7\nexport SWL_STREAM_KEY=key-SECRET-8-0123456789\nexport SWL_REST_API_URL=http://localhost:8080\n")
EOF
  cat >"$R/rig-user.py" <<'EOF'
import os, sys
fd = int(sys.argv[sys.argv.index("--export-fd") + 1])
with os.fdopen(fd, "w") as f:
    f.write("export SWL_OUTPUT_KEY=outkey-SECRET-9-0123456789\n")
print(sys.argv[sys.argv.index("--name") + 1])
EOF
  printf '#!/usr/bin/env bash\necho video=%s\necho audio=%s\n' "$R/fx/sync.h264" "$R/fx/sync.aac" >"$R/fixture.sh"
  chmod +x "$R/rig.sh" "$R/docker" "$R/fixture.sh"
  rc=0
  env -u SWL_PLUGIN_TEST_USER STUB_DIR="$R" STUB_LOG="$T/docker-rig.log" SWL_SHAPE_DOCKER="$T/docker" SWL_SCENARIO_DIR="$R/scn" \
    SWL_RIG_SH="$R/rig.sh" SWL_RIG_DOCKER="$R/docker" SWL_RIG_USER_PY="$R/rig-user.py" SWL_RIG_SYNC_AUTH="$R/auth.py" \
    SWL_RIG_SYNC_FIXTURE="$R/fixture.sh" SWL_RIG_SYNC_REST_CHECK=0 SWL_RIG_SECRETS_ROOT="$R/secrets" XDG_CACHE_HOME="$R/cache" \
    "$HERE/run-scenarios.sh" --rig-id stubrig --out "$R/out" rigshort >"$R/e2e.log" 2>&1 || rc=$?
  run="$R/out/rigshort"
  if [ "$rc" = 0 ] && grep -q "^rigshort .*offset_stable  pass" "$R/out/summary.txt"; then
    ok "--rig: the stub rig's scenario runs and passes (exit 0)"
  else
    bad "--rig end to end (exit $rc)"; sed 's/^/       | /' "$R/e2e.log" | tail -n 40
  fi
  check "--rig: the Windows run-dir layout (recording, recording.env, logs, analysis, windows, result)" bash -c "
    cd '$run' && for f in swl-avsync-20261126-120000.mkv recording.env fake-phone.log obs.log ingest.log events.log \
      plugin.json srt.json plugin-pairs.csv srt-pairs.csv summary.json obs-stats.json host-load.log windows.json \
      result.json check.txt; do
      [ -s \"\$f\" ] || { echo \"missing \$f\"; exit 1; }; done"
  check "--rig: the events hook shaped this rig's ingest container (rig.sh id), port 7100" \
    grep -q '\[link-shape\] on: squeeze 400 kbit/s for 2 s (container cid-stubrig, udp dport 7100' "$run/events.log"
  check "--rig: the fake phone got the rig user's credentials from its environment, the rig's defaults" bash -c "
    grep -q 'PHONE token=set key=set name=swl-rig-stubrig-avsync-phone fixture=$R/fx args=--video /fixture/sync.h264 --audio /fixture/sync.aac --loop 1 --fps 30 --video-ts-jitter-us 0' '$R/rig-calls.log'"
  check "--rig: whole-recording analysis after the first 10 s only (first pair after 10 s, recording time)" bash -c "
    grep -q 'measured part: from 1[0-9]\\.' '$run/test.log' && awk -F, 'NR == 2 { exit !(\$1 > 10.0) }' '$run/plugin-pairs.csv'"
  check "--rig: no secret in any rig.sh / docker argv, log or run-dir text file" bash -c "
    ! grep -rl -e SECRET-7 -e SECRET-8 -e SECRET-9 '$R/rig-calls.log' '$R/docker-calls.log' '$R/e2e.log' '$run' --include='*.log' --include='*.json' --include='*.txt' --include='*.env' --include='*.csv'"
  check "--rig: OBS down at the end, the rig's recording dir empty, no phone left" bash -c "
    grep -q '^obs down' '$R/rig-calls.log' && [ -z \"\$(ls '$R/secrets/stubrig/obs/rec')\" ] && [ ! -f '$R/phone.pid' ]"
fi

echo
echo "$pass passed, $failn failed$([ "$keep" = 1 ] && echo "; files in $T")"
[ "$failn" = 0 ]
