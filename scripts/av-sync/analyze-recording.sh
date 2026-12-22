# shellcheck shell=bash
# The whole-recording analysis of an A/V sync run (SWIRL-27/213), shared by
# scripts/obs-plugin/windows-av-sync-test.sh and
# scripts/av-sync/rig-av-sync-test.sh (SWIRL-215). Source it:
#
#   . scripts/av-sync/analyze-recording.sh
#   av_analyze_recording <rec.mkv> <run dir> [<skip s>]
#
# analyze.py on the left half + audio track 0 (plugin) and on the right half
# + audio track 1 (SRT), av-sync-slew.py on the plugin's result (needs
# obs.log and recording.env in the run dir), then both side by side. Writes
# plugin.json, plugin-pairs.csv, plugin-analyze.txt, srt.json,
# srt-pairs.csv, srt-analyze.txt and summary.json into the run dir. Status 0
# when both paths gave >= 30 % of the expected flash/beep pairs.
#
# <skip s> (default 0: the whole recording, as on Windows): analyse only
# the part after that second. It is a stream copy like window-analyze.py's
# cuts (ffmpeg -ss <skip + 1> -i REC -c copy -copyts: timestamps stay
# recording time). An input seek starts at the last indexed keyframe at or
# before its target; the rig's x264 writes one every second (keyint_sec 1),
# so the cut starts within (skip, skip + 1] s. Should it start at or
# before <skip>, the seek moves on by a second (up to skip + 5): nothing
# before <skip> s is used. For the rig OBS, whose x264 skips frames in the
# first seconds of a recording (research note rig-obs).
# Log lines: "[$SWL_LOG_TAG] ..." (default av-sync-test).

_AV_HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AV_ANALYZE="$_AV_HERE/analyze.py"
AV_SLEW="$_AV_HERE/../obs-plugin/av-sync-slew.py"

_av_log() { echo "[${SWL_LOG_TAG:-av-sync-test}] $*"; }

av_analyze_recording() {
  local rec="$1" RUN_DIR="$2" skip="${3:-0}" streams duration st=0 src
  _av_log "analysing $rec$([ "$skip" = 0 ] || echo " from $skip s on")"
  streams="$(ffprobe -v error -show_entries stream=codec_type,width,height -of csv=p=0 "$rec")"
  grep -q "^video,1920,1080" <<<"$streams" || { _av_log "FAIL: the recording is not 1920x1080 video: $streams"; return 1; }
  [ "$(grep -c '^audio' <<<"$streams")" -ge 2 ] || { _av_log "FAIL: the recording has fewer than 2 audio tracks: $streams"; return 1; }
  duration="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$rec")"
  src="$rec"
  if [ "$skip" != 0 ]; then
    [[ "$skip" =~ ^[0-9]+(\.[0-9]+)?$ ]] || { _av_log "FAIL: skip must be a number of seconds, got '$skip'"; return 1; }
    src="$RUN_DIR/.measured.mkv"
    local seek first="" extra
    # The seek lands on a keyframe at or before its target (as indexed by
    # the file): one more second until the cut starts after <skip>.
    for extra in 1 2 3 4 5; do
      seek="$(awk -v s="$skip" -v e="$extra" 'BEGIN { printf "%.3f", s + e }')"
      if ! ffmpeg -hide_banner -loglevel error -y -ss "$seek" -i "$rec" -map 0 -c copy -copyts "$src" 2>"$RUN_DIR/.measured.err"; then
        _av_log "FAIL: could not cut the recording after $skip s: $(tail -n 2 "$RUN_DIR/.measured.err")"
        rm -f "$src" "$RUN_DIR/.measured.err"
        return 1
      fi
      first="$(ffprobe -v error -select_streams v:0 -show_entries packet=pts_time -of csv=p=0 -read_intervals '%+#1' "$src" | head -n 1)"
      if awk -v f="$first" -v s="$skip" 'BEGIN { exit !(f != "" && f + 0 > s + 0) }'; then break; fi
      first=""
    done
    rm -f "$RUN_DIR/.measured.err"
    if [ -z "$first" ]; then
      _av_log "FAIL: no cut of the recording starts within 5 s after $skip s (keyframes?)"
      rm -f "$src"
      return 1
    fi
    _av_log "measured part: from $first s (recording time) to the end"
    duration="$(awk -v d="$duration" -v f="$first" 'BEGIN { printf "%.3f", d - f }')"
  fi
  python3 -I "$AV_ANALYZE" "$src" --crop 960:1080:0:0 --audio-track 0 \
    --json "$RUN_DIR/plugin.json" --pairs-csv "$RUN_DIR/plugin-pairs.csv" >"$RUN_DIR/plugin-analyze.txt" 2>&1 || true
  # SWIRL-213: the plugin's clock follows the ingest clock (SWIRL-102), which a
  # short recording shows as A/V drift; judge the drift that is left after the
  # slew the plugin logged (needs obs.log and recording.env in the run dir).
  python3 -I "$AV_SLEW" "$RUN_DIR" >>"$RUN_DIR/plugin-analyze.txt" 2>&1 || true
  python3 -I "$AV_ANALYZE" "$src" --crop 960:1080:960:0 --audio-track 1 \
    --json "$RUN_DIR/srt.json" --pairs-csv "$RUN_DIR/srt-pairs.csv" >"$RUN_DIR/srt-analyze.txt" 2>&1 || true
  [ "$src" = "$rec" ] || rm -f "$src"
  python3 -I - "$RUN_DIR" "$duration" <<'PY' || st=$?
import csv, json, os, statistics, sys

run, duration = sys.argv[1], float(sys.argv[2])
expected = max(1, int(duration) - 1)

def load(name):
    p = os.path.join(run, f"{name}.json")
    s = json.load(open(p)) if os.path.exists(p) else {"error": "no result (see the analyze log)"}
    flashes = []
    c = os.path.join(run, f"{name}-pairs.csv")
    if os.path.exists(c):
        flashes = [float(r["video_onset_s"]) for r in csv.DictReader(open(c))]
    gaps = [b - a for a, b in zip(flashes, flashes[1:])]
    s["flash_gap_max_s"] = round(max(gaps), 3) if gaps else None
    s["flash_gaps_off"] = sum(1 for g in gaps if abs(g - 1.0) > 0.040)
    return s

paths = {"plugin": load("plugin"), "srt": load("srt")}
rows = [("pairs", "pairs", "{}"), ("mean (ms)", "mean_ms", "{:+.2f}"), ("stdev (ms)", "stdev_ms", "{:.2f}"),
        ("min (ms)", "min_ms", "{:+.2f}"), ("max (ms)", "max_ms", "{:+.2f}"), ("start (ms)", "start_ms", "{:+.2f}"),
        ("middle (ms)", "middle_ms", "{:+.2f}"), ("end (ms)", "end_ms", "{:+.2f}"),
        ("drift (ms/10 min)", "drift_ms_per_10min", "{:+.2f}"),
        ("  of it clock slew", "clock_slew_drift_ms_per_10min", "{:+.2f}"),
        ("  after clock slew", "drift_after_slew_ms_per_10min", "{:+.2f}"), ("flash gap max (s)", "flash_gap_max_s", "{}"),
        ("flash gaps not 1 s", "flash_gaps_off", "{}")]
print(f"\n[av-sync-test] A/V offset audio - video (+ = audio late), recording {duration:.1f} s, "
      f"~{expected} flashes expected per path")
print(f"  {'':22} {'plugin (left, track 1)':>24} {'SRT (right, track 2)':>24}")
for label, key, fmt in rows:
    cells = []
    for p in ("plugin", "srt"):
        v = paths[p].get(key)
        cells.append(fmt.format(v) if v is not None else "-")
    print(f"  {label:22} {cells[0]:>24} {cells[1]:>24}")
ok = True
for p, s in paths.items():
    if "error" in s:
        print(f"  {p}: {s['error']}")
    n = s.get("pairs", 0) or 0
    if n < 0.3 * expected:
        print(f"  {p}: only {n} of ~{expected} pairs: measurement did not work")
        ok = False
if ok:
    a, b = paths["plugin"], paths["srt"]
    spread = lambda s: s["max_ms"] - s["min_ms"]
    print(f"\n  plugin vs SRT: |mean| {abs(a['mean_ms']):.2f} vs {abs(b['mean_ms']):.2f} ms, "
          f"stdev {a['stdev_ms']:.2f} vs {b['stdev_ms']:.2f} ms, spread {spread(a):.2f} vs {spread(b):.2f} ms, "
          f"|drift| {abs(a['drift_ms_per_10min']):.2f} vs {abs(b['drift_ms_per_10min']):.2f} ms/10 min")
    better = abs(a["mean_ms"]) <= abs(b["mean_ms"]) + 1.0 and a["stdev_ms"] <= b["stdev_ms"] + 1.0
    print(f"  plugin equal or better (|mean| and stdev within 1 ms of SRT or lower): {'yes' if better else 'no'}")
json.dump(paths, open(os.path.join(run, "summary.json"), "w"), indent=2)
print(f"  details: {run}/plugin-analyze.txt, srt-analyze.txt, summary.json")
sys.exit(0 if ok else 1)
PY
  return "$st"
}
