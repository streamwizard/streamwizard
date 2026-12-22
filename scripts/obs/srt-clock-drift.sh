#!/usr/bin/env bash
# SWIRL-145: does a phone clock that runs fast or slow make OBS's Media Source
# on the SRT output fall behind, and what does it do to A/V sync? Without the
# phone, local only.
#
#   scripts/obs/srt-clock-drift.sh <out dir> <release|capture> <loops> <segment start s>...
#   scripts/obs/srt-clock-drift.sh /tmp/drift release 49 60 3600 7200
#
# What it does:
#   1. starts its own ingest in WSL (phone UDP $SWL_DRIFT_PHONE_PORT, default
#      7210; SRT output $SWL_DRIFT_SRT_PORT, default 9210) with
#      SWL_SRT_TIMESTAMPS=<mode>, never the Docker ingest on 7000/9000;
#   2. streams the 160 s A/V sync fixture (make-sync-fixture.sh: a flash and a
#      beep on every whole second) <loops> times with the fake phone, its
#      clock $SWL_DRIFT_PPM ppm fast (default 100), with recovery on, so a
#      frame the sender drops on a loaded machine does not end the run;
#   3. points the media source swl-145-srt in its own scene swl-145 of the
#      test OBS (OBS_PORT, default 4466) at that ingest (monitoring off; the
#      scene is the program scene during the run, the previous one after);
#   4. records $SWL_DRIFT_SEGMENT_S (default 180) s at every <segment start>
#      (seconds after the fake phone started), and measures in each:
#      - delay: each flash's time in OBS (record start + onset in the file,
#        wall clock) minus the time the fake phone sent that frame, modulo
#        one phone second (the fixture flashes every second). Only the
#        change between segments matters; it unwraps across the 1 s steps.
#      - A/V: analyze.py (beep - flash, ms).
#   5. prints one line per segment and a summary (delay change in ms and
#      ppm), and stops everything it started.
#
# The record start comes from GetRecordStatus.outputDuration polled over the
# websocket (best of 5 by round trip), so the delay is good to about one
# frame (33 ms). The OBS clock (Windows) and WSL's must run at the same rate:
# check `chronyc -n sources` shows `#* PHC0` (local-test-setup).
#
# Needs: the local rest-api and Supabase (scripts/av-sync/
# local-fake-phone-auth.py), the node key in infra/docker/ingest/.env.local of
# this checkout or the main one, bun, ffmpeg, the test OBS running with an
# MKV recording profile. Never prints a key.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ $# -ge 4 ] || { sed -n '2,36p' "$0"; exit 2; }
OUT="$1"; MODE="$2"; LOOPS="$3"; shift 3
SEGMENTS=("$@")
PHONE_PORT="${SWL_DRIFT_PHONE_PORT:-7210}"
SRT_PORT="${SWL_DRIFT_SRT_PORT:-9210}"
PPM="${SWL_DRIFT_PPM:-100}"
SEG_S="${SWL_DRIFT_SEGMENT_S:-180}"
SCENE="swl-145"
INPUT="swl-145-srt"
export OBS_PORT="${OBS_PORT:-4466}"
DB="${SWL_SUPABASE_DB:-supabase_db_streamwizard}"
USER_NAME="${SWL_PLUGIN_TEST_USER:-swirl46-a@local.test}"

log() { echo "[$(date +%H:%M:%S) drift] $*"; }
die() { echo "[drift] FAIL: $*" >&2; exit 1; }
stamp() { while IFS= read -r l; do printf '%s %s\n' "$(date +%s.%6N)" "$l"; done; }
obs() { bun "$REPO_ROOT/scripts/obs/obs.ts" "$@"; }
case "$MODE" in release|capture) ;; *) die "mode must be release or capture" ;; esac

mkdir -p "$OUT" || die "cannot create $OUT"
OUT="$(cd "$OUT" && pwd)"
cd "$REPO_ROOT" || exit 1
# The same base dir as scripts/obs-plugin/windows-common.sh.
if [ -z "${SWL_WIN_DIR:-}" ]; then
  profile="$(powershell.exe -NoProfile -NonInteractive -Command '[Environment]::GetFolderPath("UserProfile")' | tr -d '\r')"
  [ -n "$profile" ] || die "could not read the Windows user profile dir"
  SWL_WIN_DIR="$(wslpath -u "$profile")/swl"
fi
REC_DIR="$SWL_WIN_DIR/test/swirl145"
mkdir -p "$REC_DIR" || die "cannot create $REC_DIR"

ENV_FILE="${SWL_INGEST_ENV_FILE:-$REPO_ROOT/infra/docker/ingest/.env.local}"
if [ ! -f "$ENV_FILE" ]; then
  main="$(git -C "$REPO_ROOT" worktree list --porcelain | sed -n '1s/^worktree //p')"
  ENV_FILE="$main/infra/docker/ingest/.env.local"
fi
[ -f "$ENV_FILE" ] || die "no infra/docker/ingest/.env.local (node key)"

fixture="$(scripts/av-sync/make-sync-fixture.sh --duration 160 | sed -n 's/^video=//p;s/^audio=//p' | tr '\n' ' ')"
read -r VIDEO AUDIO <<<"$fixture"
[ -f "$VIDEO" ] && [ -f "$AUDIO" ] || die "no sync fixture"

log "building"
cargo build -q -p ingest --bins --examples || die "build failed"

eval "$(python3 -I scripts/av-sync/local-fake-phone-auth.py --export-fd 3 3>&1 >/dev/null 2>"$OUT/auth.log")"
[ -n "${SWL_STREAM_KEY:-}" ] || die "no fake-phone credentials (see $OUT/auth.log)"
OUTKEY="$(docker exec -i "$DB" psql -U postgres -d postgres -X -q -At -v user="$USER_NAME" -f - <<'SQL'
select o.output_key from public.ingest_output_keys o
  join public.ingest_stream_keys s on s.id = o.key_id
  join public.users u on u.id = o.user_id
 where u.name = :'user' and o.is_active and s.is_active
 order by o.created_at limit 1;
SQL
)"
[ -n "$OUTKEY" ] || die "no active output key for $USER_NAME"

PREV_SCENE="$(obs call GetCurrentProgramScene | sed -n 's/.*"currentProgramSceneName": "\(.*\)".*/\1/p' | head -1)"
[ -n "$PREV_SCENE" ] || die "test OBS not reachable on port $OBS_PORT"

PIDS=()
kill_tree() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done
  kill "$1" 2>/dev/null
}
cleanup() {
  obs call StopRecord >/dev/null 2>&1
  OBS_SRT_URL="srt://127.0.0.1:1" obs set-srt "$INPUT" >/dev/null 2>&1
  [ -n "$PREV_SCENE" ] && obs call SetCurrentProgramScene "{\"sceneName\":\"$PREV_SCENE\"}" >/dev/null 2>&1
  for p in "${PIDS[@]}"; do kill_tree "$p"; done
}
trap cleanup EXIT

(
  set -a; . "$ENV_FILE"; set +a
  unset SWL_ACCESS_TOKEN SWL_STREAM_KEY
  export SWL_REST_API_URL="${SWL_REST_API_URL:-http://localhost:8080}"
  export SWL_LISTEN="0.0.0.0:$PHONE_PORT" SWL_SRT_OUTPUT="0.0.0.0:$SRT_PORT" SWL_PLUGIN_LISTEN=off
  export SWL_SRT_TIMESTAMPS="$MODE" SWL_RECORD=0 SWL_STATS_INTERVAL_MS=10000 NO_COLOR=1
  export RUST_LOG="${RUST_LOG:-info}"
  exec target/debug/ingest serve >"$OUT/ingest.raw" 2>&1
) &
PIDS+=($!)
sleep 1.5

# Scene and source (created once, kept for later runs).
if ! obs call GetSceneItemList "{\"sceneName\":\"$SCENE\"}" >/dev/null 2>&1; then
  obs call CreateScene "{\"sceneName\":\"$SCENE\"}" >/dev/null || die "cannot create scene $SCENE"
fi
if ! obs call GetInputSettings "{\"inputName\":\"$INPUT\"}" >/dev/null 2>&1; then
  obs call CreateInput "{\"sceneName\":\"$SCENE\",\"inputName\":\"$INPUT\",\"inputKind\":\"ffmpeg_source\",\"inputSettings\":{\"is_local_file\":false,\"reconnect_delay_sec\":2,\"buffering_mb\":1}}" >/dev/null \
    || die "cannot create the OBS input $INPUT"
fi
obs monitoring-off "$INPUT" >/dev/null || die "cannot turn monitoring off for $INPUT"
obs call SetCurrentProgramScene "{\"sceneName\":\"$SCENE\"}" >/dev/null || die "cannot switch to $SCENE"

(NO_COLOR=1 exec target/debug/examples/fake-phone --to "127.0.0.1:$PHONE_PORT" \
  --video "$VIDEO" --audio "$AUDIO" --loop "$LOOPS" --clock-ppm "$PPM" \
  2>&1 | stamp >"$OUT/phone.log") &
PHONE=$!
PIDS+=("$PHONE")
T0="$(date +%s.%6N)"
echo "$T0" >"$OUT/phone-start.txt"
sleep 3

WSL_IP="$(hostname -I | awk '{print $1}')"
OBS_SRT_URL="srt://$WSL_IP:$SRT_PORT?streamid=$OUTKEY&latency=300000" obs set-srt "$INPUT" >/dev/null \
  || die "cannot set the OBS input URL"
unset OUTKEY SWL_STREAM_KEY SWL_ACCESS_TOKEN
log "mode $MODE, phone clock +$PPM ppm, $LOOPS loops of 160 s; segments at ${SEGMENTS[*]} s; logs in $OUT"

# Wall time (s) at which the recording's time 0 was, from outputDuration.
rec_start() {
  local best="" i a b dur
  for i in 1 2 3 4 5; do
    a="$(date +%s.%6N)"
    dur="$(obs call GetRecordStatus | sed -n 's/.*"outputDuration": \([0-9]*\).*/\1/p')"
    b="$(date +%s.%6N)"
    best="$(python3 -I -c "
import sys
a, b, d = float('$a'), float('$b'), int('${dur:-0}')
rtt = b - a
prev = '$best'
cand = (rtt, (a + b) / 2 - d / 1000)
if prev:
    r, s = map(float, prev.split())
    cand = min(cand, (r, s))
print(f'{cand[0]:.6f} {cand[1]:.6f}')")"
    sleep 0.3
  done
  echo "$best"
}

: >"$OUT/segments.txt"
for seg in "${SEGMENTS[@]}"; do
  wake="$(python3 -I -c "print(max(0.0, $T0 + $seg - $(date +%s.%6N)))")"
  log "waiting ${wake%.*} s for the segment at $seg s"
  sleep "$wake"
  kill -0 "$PHONE" 2>/dev/null || die "fake phone ended before the segment at $seg s"
  obs call StartRecord >/dev/null || die "StartRecord failed"
  sleep 5
  read -r rtt start <<<"$(rec_start)"
  sleep $((SEG_S - 7))
  path_win="$(obs call StopRecord | sed -n 's/.*"outputPath": "\(.*\)".*/\1/p' | sed 's/\\\\/\\/g')"
  [ -n "$path_win" ] || die "StopRecord gave no file"
  sleep 2
  src="$(wslpath -u "$path_win")"
  dst="$OUT/seg-$seg.mkv"
  mv "$src" "$dst" 2>/dev/null || cp "$src" "$dst" || die "cannot fetch $src"
  echo "$seg $start $rtt $dst" >>"$OUT/segments.txt"
  python3 -I scripts/av-sync/analyze.py "$dst" --pairs-csv "$OUT/seg-$seg-pairs.csv" \
    --json "$OUT/seg-$seg.json" >"$OUT/seg-$seg-analyze.txt" 2>&1 \
    || log "analyze.py failed on $dst (see seg-$seg-analyze.txt)"
  log "segment $seg s recorded (record start known to ±$(python3 -I -c "print(round($rtt*500, 1))") ms)"
done

wait "$PHONE"
sleep 3
cleanup
trap - EXIT
sed 's/\x1b\[[0-9;]*m//g' "$OUT/ingest.raw" >"$OUT/ingest.log"

# ----- report -----
python3 -I - "$OUT" "$T0" "$PPM" "$MODE" <<'PY'
import csv, json, math, statistics, sys
out, t0, ppm, mode = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
rate = 1 + ppm * 1e-6
rows = []
for line in open(f"{out}/segments.txt"):
    seg, start, rtt, path = line.split(maxsplit=3)
    seg, start = int(seg), float(start)
    try:
        pairs = list(csv.DictReader(open(f"{out}/seg-{seg}-pairs.csv")))
    except OSError:
        print(f"segment {seg}: no pairs"); continue
    # Phone seconds since the fake phone started, at each flash in OBS.
    ph = [((start + float(p["video_onset_s"])) - t0) * rate for p in pairs]
    frac = [x - math.floor(x) for x in ph]
    # Circular median around the first value, so a run near 0/1 doesn't split.
    ref = frac[0]
    rel = [((f - ref + 0.5) % 1) - 0.5 + ref for f in frac]
    av = [float(p["offset_ms"]) for p in pairs]
    rows.append((seg, statistics.median(rel), statistics.pstdev(rel), av, len(pairs)))
if not rows:
    sys.exit("no segments measured")
base = rows[0][1]
prev = base
print(f"mode {mode}, phone clock +{ppm:g} ppm")
print("segment_s  pairs  delay_change_ms (spread)  A/V mean ms  stdev  min..max")
first = None
for seg, med, sd, av, n in rows:
    # Unwrap against the previous segment (changes < 0.5 s between segments).
    med += round(prev - med)
    prev = med
    d = (med - base) * 1000
    first = first if first is not None else seg
    print(f"{seg:9d}  {n:5d}  {d:+9.1f} ({sd*1000:4.1f})        {statistics.mean(av):+7.1f}  {statistics.pstdev(av):5.1f}  {min(av):+.1f}..{max(av):+.1f}")
seg, med = rows[-1][0], prev
if seg != first:
    d = (med - base) * 1000
    print(f"delay change {d:+.1f} ms over {seg - first} s = {d / 1000 / (seg - first) * 1e6:+.1f} ppm"
          f" (capture times would give about {ppm * (seg - first) / 1000:+.0f} ms)")
PY
log "done"
