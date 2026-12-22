#!/usr/bin/env bash
# SWIRL-161: OBS's delay on the SRT output before and after a video outage,
# without the phone. Local only.
#
#   scripts/obs/video-gap-delay.sh <out dir> [fake-phone args...]
#   scripts/obs/video-gap-delay.sh /tmp/gap --video-gap 30+10 \
#       --mute 20+2 --mute 50+2 --mute 65+2 --mute 80+2
#
# What it does:
#   1. starts its own ingest in WSL (phone UDP $SWL_GAP_PHONE_PORT, default
#      7200; SRT output $SWL_GAP_SRT_PORT, default 9200), never the Docker
#      ingest on 7000/9000. Ingest settings (e.g. SWL_SRT_VIDEO_OUTAGE=off)
#      pass through from the environment;
#   2. streams the A/V fixture with the fake phone ($SWL_GAP_LOOPS times,
#      default 22, about 5 s each) with the given --video-gap / --mute args;
#   3. points the media source $SWL_GAP_INPUT (default swl-161-gap, created
#      in the current scene when missing, monitoring off) of the test OBS
#      (OBS_PORT, default 4466) at that ingest and logs its volume meter;
#   4. prints, per --mute marker, how long after the fake phone unmuted the
#      sound came back in OBS (1 s steps, so an upper bound: about 4 s is
#      normal), and stops everything it started.
#
# A mute marker is the measuring stick: put one before the gap and some
# after it, at least 10 s after the gap's end. The raw meter transitions
# are printed too; trust those when the pairing looks off.
#
# Needs: the local rest-api and Supabase (scripts/av-sync/
# local-fake-phone-auth.py), the node key in infra/docker/ingest/.env.local of
# this checkout or the main one, bun, the test OBS running. Never prints a
# key: the SRT URL goes to obs.ts by environment only.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ $# -ge 1 ] || { sed -n '2,30p' "$0"; exit 2; }
OUT="$1"; shift
PHONE_PORT="${SWL_GAP_PHONE_PORT:-7200}"
SRT_PORT="${SWL_GAP_SRT_PORT:-9200}"
INPUT="${SWL_GAP_INPUT:-swl-161-gap}"
LOOPS="${SWL_GAP_LOOPS:-22}"
export OBS_PORT="${OBS_PORT:-4466}"
DB="${SWL_SUPABASE_DB:-supabase_db_streamwizard}"
USER_NAME="${SWL_PLUGIN_TEST_USER:-swirl46-a@local.test}"

log() { echo "[gap-delay] $*"; }
die() { echo "[gap-delay] FAIL: $*" >&2; exit 1; }
stamp() { while IFS= read -r l; do printf '%s %s\n' "$(date +%s.%3N)" "$l"; done; }
obs() { bun "$REPO_ROOT/scripts/obs/obs.ts" "$@"; }

mkdir -p "$OUT" || die "cannot create $OUT"
OUT="$(cd "$OUT" && pwd)"
cd "$REPO_ROOT" || exit 1

ENV_FILE="${SWL_INGEST_ENV_FILE:-$REPO_ROOT/infra/docker/ingest/.env.local}"
if [ ! -f "$ENV_FILE" ]; then
  main="$(git -C "$REPO_ROOT" worktree list --porcelain | sed -n '1s/^worktree //p')"
  ENV_FILE="$main/infra/docker/ingest/.env.local"
fi
[ -f "$ENV_FILE" ] || die "no infra/docker/ingest/.env.local (node key)"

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

PIDS=()
# A killed subshell leaves its pipeline running: children first.
kill_tree() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done
  kill "$1" 2>/dev/null
}
cleanup() {
  OBS_SRT_URL="srt://127.0.0.1:1" obs set-srt "$INPUT" >/dev/null 2>&1
  for p in "${PIDS[@]}"; do kill_tree "$p"; done
}
trap cleanup EXIT

(
  set -a; . "$ENV_FILE"; set +a
  unset SWL_ACCESS_TOKEN SWL_STREAM_KEY
  export SWL_REST_API_URL="${SWL_REST_API_URL:-http://localhost:8080}"
  export SWL_LISTEN="0.0.0.0:$PHONE_PORT" SWL_SRT_OUTPUT="0.0.0.0:$SRT_PORT" SWL_PLUGIN_LISTEN=off
  export SWL_STATS_INTERVAL_MS=2000 SWL_OUTPUT_DIR="$OUT/rec" NO_COLOR=1
  export RUST_LOG="${RUST_LOG:-info,ingest::srt_out::caller_stats=debug}"
  exec target/debug/ingest serve >"$OUT/ingest.raw" 2>&1
) &
PIDS+=($!)
sleep 1.5

(NO_COLOR=1 exec target/debug/examples/fake-phone --to "127.0.0.1:$PHONE_PORT" \
  --loop "$LOOPS" --no-recover "$@" >"$OUT/phone.raw" 2>&1) &
PHONE=$!
PIDS+=("$PHONE")
(tail -F "$OUT/phone.raw" 2>/dev/null | stamp >"$OUT/phone.log") &
PIDS+=($!)
sleep 3

if ! obs call GetInputSettings "{\"inputName\":\"$INPUT\"}" >/dev/null 2>&1; then
  scene="$(obs call GetCurrentProgramScene | sed -n 's/.*"currentProgramSceneName": "\(.*\)".*/\1/p' | head -1)"
  obs call CreateInput "{\"sceneName\":\"$scene\",\"inputName\":\"$INPUT\",\"inputKind\":\"ffmpeg_source\",\"inputSettings\":{\"is_local_file\":false,\"reconnect_delay_sec\":2}}" >/dev/null \
    || die "cannot create the OBS input $INPUT"
fi
obs monitoring-off "$INPUT" >/dev/null || die "cannot turn monitoring off for $INPUT"
WSL_IP="$(hostname -I | awk '{print $1}')"
OBS_SRT_URL="srt://$WSL_IP:$SRT_PORT?streamid=$OUTKEY&latency=300000" obs set-srt "$INPUT" >/dev/null \
  || die "cannot set the OBS input URL"
unset OUTKEY SWL_STREAM_KEY SWL_ACCESS_TOKEN
(obs meters "$INPUT" 100000 2>&1 | stamp >"$OUT/meters.log") &
PIDS+=($!)

log "streaming; logs in $OUT"
wait "$PHONE"
sleep 4
cleanup
trap - EXIT
sed 's/\x1b\[[0-9;]*m//g' "$OUT/ingest.raw" >"$OUT/ingest.log"
sed -i 's/\x1b\[[0-9;]*m//g' "$OUT/phone.log"

# ----- report -----
tr_file="$OUT/meter-transitions.txt"
awk '{ v = ($NF == "dBFS") ? $(NF-1) : "x"
       s = (v == "-inf" || v + 0 < -70) ? "SILENT" : "SOUND"
       if (s != p) { print $1, s; p = s } }' "$OUT/meters.log" >"$tr_file"
echo "fake phone:"
grep -E "video gap (starts|ends)" "$OUT/phone.log" | awk '{printf "  %.1f %s\n", $1, substr($0, index($0, "video gap"))}'
echo "OBS silent spans (meter, 1 s steps):"
awk '$2 == "SILENT" { s = $1 } $2 == "SOUND" && s { printf "  %.1f .. %.1f  (%.0f s)\n", s, $1, $1 - s; s = 0 }' "$tr_file"
echo "delay per mute marker (unmute at the fake phone -> sound back in OBS):"
grep "mute marker" "$OUT/phone.log" | awk '
  { for (i = 1; i <= NF; i++) { if ($i ~ /^media_s=/) m = substr($i, 9); if ($i ~ /^muted=/) st = substr($i, 7) }
    if (st == "true") { on = $1 } else { print on, $1, m } }' |
while read -r on off media; do
  awk -v on="$on" -v off="$off" -v media="$media" '
    $2 == "SILENT" { s = $1 }
    $2 == "SOUND" && s > on && $1 > off { printf "  media %7.1f s: %5.1f s\n", media, $1 - off; f = 1; exit }
    END { if (!f) printf "  media %7.1f s: not seen in OBS before the end\n", media }' "$tr_file"
done
echo "ingest:"
grep -E "SRT output: (video outage|video is back|caller closed)" "$OUT/ingest.log" | sed 's/^[^ ]* *//; s/^/  /' | cut -c1-200
log "done"
