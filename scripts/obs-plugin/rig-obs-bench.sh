#!/usr/bin/env bash
# SWIRL-215 Part A: can a headless rig OBS (software GL, Mesa llvmpipe)
# record the A/V sync scene in real time? No ingest, no stream: a stand-in
# scene with the same load shape as the real one (two 1920x1080 30 fps video
# sources side by side, audio on tracks 1 and 2, x264 CRF 16 MKV of the
# whole canvas), recorded for --seconds, then measured.
#
# Usage: scripts/obs-plugin/rig-obs-bench.sh [--cpus N] [--parallel M] [--seconds S]
#                                            [--cpu-mode cpuset|quota] [--cpuset-start K]
#                                            [--content sync|busy] [--no-build] [--keep]
#   --cpus N         CPUs per container (default 6: the rig size, SWIRL-215)
#   --cpu-mode       cpuset (default): --cpuset-cpus with N CPUs, container i
#                    gets K+i*N .. K+i*N+N-1 (nproc inside = N, so llvmpipe and
#                    x264 size their thread pools to N); quota: --cpus N (CFS
#                    quota, all host CPUs visible, LP_NUM_THREADS=N)
#   --cpuset-start K first CPU of the first container (default 0)
#   --parallel M     M containers at once, recorded at the same time (default 1)
#   --seconds S      recording length (default 60)
#   --content        sync (default): the A/V sync video (make-sync-video.sh
#                    --code, flash + beep, mostly black, like the fixture the
#                    rig will record); busy: ffmpeg testsrc2 with noise at
#                    8 Mbit/s (closer to camera content, harder for x264)
#   --no-build       use the existing image (default: build --target rig)
#   --keep           keep the run dir and recordings (default: deleted)
#   SWIRL_RIG_IMAGE  image tag (default swl-obs-rig:local)
#   SWIRL_RIG_BENCH_DIR  run dirs go here (default ~/.cache/swl-rig-bench)
#
# Each container: unique name, --rm, --network none (driven with docker
# exec), no published port, the clip mounted read-only, a fresh recording
# dir. Reports per container: render lagged and output skipped frames (OBS
# GetStats, during the recording), the recording's duration and frame count
# (ffprobe), CPU cores used (cgroup cpu.stat over the recording, plus
# docker stats samples), peak memory (cgroup memory.peak), and one summary
# line per container that starts with RESULT. Touches no other container.
# This is a timing measurement: other work on the machine shows in its
# numbers (the load average is in the report).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${SWIRL_RIG_IMAGE:-swl-obs-rig:local}"
BENCH_ROOT="${SWIRL_RIG_BENCH_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/swl-rig-bench}"
CLIP_DIR="$BENCH_ROOT/clips"

cpus=6
cpu_mode=cpuset
cpuset_start=0
parallel=1
seconds=60
content=sync
build=1
keep=0

log() { echo "[rig-bench] $*"; }
die() { echo "[rig-bench] FAIL: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --cpus) cpus="${2:?}"; shift 2 ;;
    --cpu-mode) cpu_mode="${2:?}"; shift 2 ;;
    --cpuset-start) cpuset_start="${2:?}"; shift 2 ;;
    --parallel) parallel="${2:?}"; shift 2 ;;
    --seconds) seconds="${2:?}"; shift 2 ;;
    --content) content="${2:?}"; shift 2 ;;
    --no-build) build=0; shift ;;
    --keep) keep=1; shift ;;
    -h | --help) sed -n '2,37p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ "$cpus" =~ ^[1-9][0-9]*$ ]] || die "--cpus must be a positive integer"
[[ "$parallel" =~ ^[1-9][0-9]*$ ]] || die "--parallel must be a positive integer"
[[ "$seconds" =~ ^[1-9][0-9]*$ ]] || die "--seconds must be a positive integer"
[[ "$cpuset_start" =~ ^[0-9]+$ ]] || die "--cpuset-start must be a number"
case "$cpu_mode" in cpuset | quota) ;; *) die "--cpu-mode must be cpuset or quota" ;; esac
case "$content" in sync | busy) ;; *) die "--content must be sync or busy" ;; esac
for t in docker ffmpeg ffprobe python3; do command -v "$t" >/dev/null || die "$t not found"; done
host_cpus="$(docker info --format '{{.NCPU}}')"
if [ "$cpu_mode" = cpuset ] && [ $((cpuset_start + parallel * cpus)) -gt "$host_cpus" ]; then
  die "cpuset $cpuset_start + $parallel x $cpus CPUs does not fit in the Docker host's $host_cpus CPUs"
fi

log "timing measurement; load average now: $(cut -d' ' -f1-3 /proc/loadavg)"

# --- image and clip ------------------------------------------------------------------
if [ "$build" = 1 ]; then
  docker build -f "$REPO_ROOT/plugins/obs/docker/Dockerfile" --target rig -t "$IMAGE" "$REPO_ROOT"
fi
docker image inspect "$IMAGE" >/dev/null 2>&1 || die "no image $IMAGE (run without --no-build)"

mkdir -p "$CLIP_DIR"
clip="$CLIP_DIR/$content-1080p30-32s.mp4"
if [ ! -s "$clip" ]; then
  log "making the $content clip: $clip"
  case "$content" in
    sync) "$REPO_ROOT/scripts/av-sync/make-sync-video.sh" --code "$clip.tmp.mp4" 32 >/dev/null ;;
    # testsrc2 (moving) + temporal noise at a phone-like 8 Mbit/s; a 1 kHz
    # tone at -12 dBFS (sine defaults to amplitude 1/8) so the meters see audio.
    busy) ffmpeg -nostdin -hide_banner -loglevel error -y \
            -f lavfi -i "testsrc2=size=1920x1080:rate=30,noise=alls=12:allf=t+u,format=yuv420p" \
            -f lavfi -i "sine=frequency=1000:sample_rate=48000,volume=2,aformat=channel_layouts=stereo" \
            -t 32 -c:v libx264 -preset veryfast -b:v 8M -maxrate 8M -bufsize 8M -g 30 -bf 0 \
            -c:a aac -b:a 128k -ar 48000 -movflags +faststart "$clip.tmp.mp4" ;;
  esac
  mv "$clip.tmp.mp4" "$clip"
fi
probe_clip="$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate,bit_rate -of csv=p=0 "$clip")"
log "clip: $clip ($probe_clip)"

# --- containers ----------------------------------------------------------------------
stamp="$(date +%Y%m%d-%H%M%S)-$$"
RUN_DIR="$BENCH_ROOT/run-$stamp"
mkdir -p "$RUN_DIR"
names=()
cleanup() {
  local n
  for n in "${names[@]}"; do
    docker rm -f "$n" >/dev/null 2>&1 || true
  done
  [ -n "${sampler_pid:-}" ] && kill "$sampler_pid" 2>/dev/null || true
  if [ "$keep" = 0 ]; then
    rm -rf "$RUN_DIR"
  else
    log "kept: $RUN_DIR"
  fi
}
trap cleanup EXIT

for i in $(seq 0 $((parallel - 1))); do
  name="swl-obs-rig-bench-$stamp-$i"
  rec="$RUN_DIR/rec-$i"
  mkdir -p "$rec"
  chmod 0777 "$rec" # the container's obs user (uid 1000) writes here
  cpu_args=()
  if [ "$cpu_mode" = cpuset ]; then
    first=$((cpuset_start + i * cpus))
    cpu_args=(--cpuset-cpus "$first-$((first + cpus - 1))")
  else
    cpu_args=(--cpus "$cpus" -e "LP_NUM_THREADS=$cpus")
  fi
  docker run -d --rm --init \
    --name "$name" \
    --network none \
    --shm-size 512m \
    "${cpu_args[@]}" \
    -v "$rec:/rec" \
    -v "$CLIP_DIR:/media:ro" \
    "$IMAGE" >/dev/null
  names+=("$name")
  log "started $name (${cpu_args[*]})"
done

for n in "${names[@]}"; do
  docker exec "$n" rig ready --timeout 120 >/dev/null || { docker logs "$n" 2>&1 | tail -n 20; die "$n: OBS did not come up"; }
  docker exec "$n" rig scene --left "file:/media/$(basename "$clip")" --right "file:/media/$(basename "$clip")" \
    + wait-live --timeout 60 | sed "s/^/[$n] /"
done
for n in "${names[@]}"; do
  docker exec "$n" nproc | sed "s/^/[$n] nproc in the container: /"
done
log "warm-up 10 s"
sleep 10

cgroup() { docker exec "$1" cat /sys/fs/cgroup/cpu.stat; }
usage_usec() { sed -n 's/^usage_usec //p'; }
throttled_usec() { sed -n 's/^throttled_usec //p'; }

# docker stats samples (one call covers all containers; each takes ~1-2 s)
stats_file="$RUN_DIR/docker-stats.txt"
(
  while true; do
    docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' "${names[@]}" 2>/dev/null || true
  done
) >"$stats_file" &
sampler_pid=$!

declare -A cpu0 thr0
for n in "${names[@]}"; do
  s="$(cgroup "$n")"
  cpu0[$n]="$(usage_usec <<<"$s")"
  thr0[$n]="$(throttled_usec <<<"$s")"
done
t0="$EPOCHREALTIME"
pids=()
for n in "${names[@]}"; do
  docker exec "$n" rig record "$seconds" --json >"$RUN_DIR/$n.record.txt" 2>&1 &
  pids+=($!)
done
rc=0
for p in "${pids[@]}"; do wait "$p" || rc=1; done
t1="$EPOCHREALTIME"
kill "$sampler_pid" 2>/dev/null || true
wait "$sampler_pid" 2>/dev/null || true
sampler_pid=""
for n in "${names[@]}"; do sed "s/^/[$n] /" "$RUN_DIR/$n.record.txt"; done
[ "$rc" = 0 ] || die "a recording failed"

for n in "${names[@]}"; do
  s="$(cgroup "$n")"
  cpu1="$(usage_usec <<<"$s")"
  thr1="$(throttled_usec <<<"$s")"
  peak="$(docker exec "$n" cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo 0)"
  docker exec "$n" rig gpu-info >"$RUN_DIR/$n.gpu.txt" 2>&1 || true
  docker exec "$n" rig logs --out "/rec/logs" >/dev/null 2>&1 || true
  path_in="$(sed -n 's/^path=//p' "$RUN_DIR/$n.record.txt")"
  idx="${n##*-}"
  mkv="$RUN_DIR/rec-$idx/$(basename "$path_in")"
  [ -s "$mkv" ] || die "$n: recording $mkv not found on the host"
  ffprobe -v error -count_packets \
    -show_entries format=duration:stream=index,codec_type,nb_read_packets,r_frame_rate,width,height \
    -of json "$mkv" >"$RUN_DIR/$n.probe.json"
  python3 -I - "$n" "$seconds" "$t0" "$t1" "${cpu0[$n]}" "$cpu1" "${thr0[$n]}" "$thr1" "$peak" \
    "$stats_file" "$RUN_DIR/$n.record.txt" "$cpus" "$cpu_mode" "$content" "$parallel" \
    "$RUN_DIR/$n.probe.json" <<'PY' | tee -a "$RUN_DIR/results.txt"
import json, re, sys
(name, seconds, t0, t1, c0, c1, th0, th1, peak, stats_file, rec_file, cpus, mode, content, parallel,
 probe_file) = sys.argv[1:]
probe = json.load(open(probe_file))
wall = float(t1) - float(t0)
cores = (int(c1) - int(c0)) / 1e6 / wall
throttled = (int(th1 or 0) - int(th0 or 0)) / 1e6
delta = {}
for line in open(rec_file):
    if line.startswith("stats_delta="):
        delta = json.loads(line.split("=", 1)[1])
v = [s for s in probe["streams"] if s["codec_type"] == "video"]
a = [s for s in probe["streams"] if s["codec_type"] == "audio"]
dur = float(probe["format"]["duration"])
frames = int(v[0]["nb_read_packets"]) if v else 0
want = int(round(delta.get("wall_s", float(seconds)) * 30))
samples = []
for line in open(stats_file):
    p = line.split()
    if len(p) >= 3 and p[0] == name and p[1].endswith("%"):
        samples.append(float(p[1].rstrip("%")) / 100)
mem_samples = []
units = {"B": 1, "KiB": 2**10, "MiB": 2**20, "GiB": 2**30}
for line in open(stats_file):
    p = line.split()
    if len(p) >= 3 and p[0] == name:
        m = re.match(r"([\d.]+)(B|KiB|MiB|GiB)", p[2])
        if m:
            mem_samples.append(float(m.group(1)) * units[m.group(2)])
res = {
    "name": name, "cpus": int(cpus), "cpu_mode": mode, "content": content, "parallel": int(parallel),
    "render_lagged": delta.get("render_lagged"), "render_total": delta.get("render_total"),
    "render_pct": delta.get("render_pct"),
    "output_skipped": delta.get("output_skipped"), "output_total": delta.get("output_total"),
    "output_pct": delta.get("output_pct"),
    "avg_frame_render_ms": delta.get("avg_frame_render_ms"),
    "rec_wall_s": delta.get("wall_s"), "mkv_duration_s": round(dur, 3), "mkv_video_frames": frames,
    "mkv_frames_expected": want, "mkv_audio_tracks": len(a),
    "size": f"{v[0].get('width')}x{v[0].get('height')}" if v else None,
    "cores_used_avg": round(cores, 2),
    "cores_docker_stats_min_max": [round(min(samples), 2), round(max(samples), 2)] if samples else None,
    "docker_stats_samples": len(samples),
    "throttled_s": round(throttled, 2),
    "mem_peak_mb": round(int(peak) / 2**20),
    "mem_docker_stats_max_mb": round(max(mem_samples) / 2**20) if mem_samples else None,
}
print("RESULT " + json.dumps(res))
print(
    f"[rig-bench] {name}: {cpus} CPUs ({mode}), {content}, {parallel} at once: "
    f"render lagged {res['render_lagged']}/{res['render_total']} ({res['render_pct']} %), "
    f"output skipped {res['output_skipped']}/{res['output_total']} ({res['output_pct']} %), "
    f"avg render {res['avg_frame_render_ms']:.2f} ms; MKV {dur:.2f} s, {frames} video frames "
    f"(expected {want}), {len(a)} audio tracks; CPU {cores:.2f} cores avg "
    f"(docker stats {res['cores_docker_stats_min_max']}), throttled {throttled:.1f} s; "
    f"memory peak {res['mem_peak_mb']} MB"
)
PY
done
for n in "${names[@]}"; do
  sed "s/^/[$n] /" "$RUN_DIR/$n.gpu.txt"
  docker exec "$n" rig quit >/dev/null 2>&1 || true
done
log "done"
