#!/usr/bin/env bash
# Turns the A/V sync test video (make-sync-video.sh) into a fake-phone
# fixture (SWIRL-27): what `cargo run -p ingest --example fake-phone --
# --video ... --audio ...` streams, like the app would.
#
#   sync.h264  H.264 Annex B, High profile without B-frames (-bf 0), 30 fps,
#              keyframe every 1 s (closed GOP, no scene cuts), SPS/PPS
#              before every keyframe, no AUDs
#   sync.aac   AAC-LC 48 kHz stereo in ADTS, sample aligned with the video:
#              the encoder's 1024 priming samples replace the first 1024
#              input samples, so decoded sample k (k >= 1024) is input
#              sample k, and the fake phone's timestamps (AU index * 1024 /
#              48000) put every beep exactly on its flash. Exactly
#              duration * 46.875 AUs. The beep at t = 0 is muted (its start
#              would fall into the priming samples and measure +20 ms), so
#              the first flash of every loop stays unpaired.
#
# The duration must be a multiple of 8 s: then the clip is a whole number of
# video frames and AAC frames and loops seamlessly (fake-phone --loop n;
# architecture §16, "A/V sync check through OBS").
#
# --fps other than 30 (SWIRL-101) films the sync video like a camera at
# that rate: frame i is captured at exactly i / fps and its brightness is
# the share of its exposure (the whole frame interval) that the flash is
# on, so analyze.py's sub-frame onset gives the flash time back and the
# measured offset is the path's own A/V error per picture (the content
# stays truthful: fake-phone --fps <same> stamps frame i with i / fps).
# Keyframe every 30 frames, no counter text; frames = floor(S * fps), so
# such a clip does not loop seamlessly: make it as long as the run instead.
#
# Usage: scripts/av-sync/make-sync-fixture.sh [--size 1920x1080|1280x720]
#                                             [--duration S] [--fps F] [--out DIR] [--force]
#   --size       default 1920x1080
#   --duration   seconds, a multiple of 8 (default 160: ~2.5 min, with
#                --loop 2 enough for a 2 min recording after the sources
#                come up)
#   --fps        camera frame rate (default 30), e.g. 30.014 (the S24)
#   --out        output dir (default: $XDG_CACHE_HOME/swl-av-sync/
#                fixture-<size>-<S>s[-<F>fps], i.e. ~/.cache/...; never the repo)
#   --force      rebuild even if the fixture exists
#
# Prints the two paths last, as `video=<path>` and `audio=<path>`. The
# source video (sync-<S>s.mp4) is cached in the parent dir of --out's
# default. Checks the result with ffprobe (no B-frames, 30 fps, keyframe
# interval, AU count) and fails if any check fails.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
size=1920x1080
dur=160
cam_fps=30
out=""
force=0
while [ $# -gt 0 ]; do
  case "$1" in
    --size) size="${2:?--size needs a value}"; shift 2 ;;
    --duration) dur="${2:?--duration needs a value}"; shift 2 ;;
    --fps) cam_fps="${2:?--fps needs a value}"; shift 2 ;;
    --out) out="${2:?--out needs a value}"; shift 2 ;;
    --force) force=1; shift ;;
    -h | --help) sed -n '2,44p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$size" in
  1920x1080 | 1280x720) ;;
  *) echo "--size must be 1920x1080 or 1280x720" >&2; exit 2 ;;
esac
[[ "$dur" =~ ^[0-9]+$ ]] && [ "$dur" -ge 8 ] && [ $((dur % 8)) = 0 ] ||
  { echo "--duration must be a multiple of 8 s (whole video and AAC frames)" >&2; exit 2; }
[[ "$cam_fps" =~ ^[0-9]+(\.[0-9]+)?$ ]] && awk -v f="$cam_fps" 'BEGIN { exit !(f >= 20 && f <= 60) }' ||
  { echo "--fps must be a number from 20 to 60" >&2; exit 2; }
camera=0
awk -v f="$cam_fps" 'BEGIN { exit !(f != 30) }' && camera=1
command -v ffmpeg >/dev/null || { echo "ffmpeg not found" >&2; exit 1; }
command -v ffprobe >/dev/null || { echo "ffprobe not found" >&2; exit 1; }

cache="${XDG_CACHE_HOME:-$HOME/.cache}/swl-av-sync"
if [ -z "$out" ]; then
  out="$cache/fixture-$size-${dur}s"
  [ "$camera" = 0 ] || out="$out-${cam_fps}fps"
fi
repo="$(cd "$here/../.." && pwd)"
case "$(realpath -m "$out")/" in
  "$repo"/*) echo "--out must be outside the repo ($repo)" >&2; exit 2 ;;
esac

fps=30
gop=30
rate=48000
frames=$((dur * fps))
[ "$camera" = 0 ] || frames="$(awk -v d="$dur" -v f="$cam_fps" 'BEGIN { printf "%d", d * f }')"
aus=$((dur * rate / 1024))
video="$out/sync.h264"
audio="$out/sync.aac"
stamp="$out/fixture.txt"
want_stamp="size=$size duration=$dur frames=$frames aus=$aus v=2"
[ "$camera" = 0 ] || want_stamp="$want_stamp fps=$cam_fps camera=1"

log() { echo "[sync-fixture] $*"; }

if [ "$force" = 0 ] && [ -f "$video" ] && [ -f "$audio" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$want_stamp" ]; then
  log "cached: $out"
else
  mkdir -p "$out" "$cache"
  src="$cache/sync-${dur}s.mp4"
  if [ ! -f "$src" ]; then
    log "generating the sync video ($dur s): $src"
    bash "$here/make-sync-video.sh" "$src" "$dur"
  fi
  rm -f "$stamp"
  if [ "$camera" = 0 ]; then
    log "video: $size, $fps fps, H.264 High without B-frames, keyframe every 1 s"
    ffmpeg -hide_banner -loglevel error -y -i "$src" -map 0:v:0 \
      -vf "scale=${size/x/:}:flags=bicubic,format=yuv420p" -r "$fps" -fps_mode cfr -frames:v "$frames" \
      -c:v libx264 -preset veryfast -profile:v high -crf 20 -maxrate 6M -bufsize 6M \
      -g "$gop" -keyint_min "$gop" -sc_threshold 0 -bf 0 \
      -x264-params "repeat-headers=1:aud=0:open-gop=0" \
      -f h264 "$video.tmp"
  else
    # Frame i covers [i/F, (i+1)/F); the flash is on in [k, k + 2/30) for
    # every whole second k (make-sync-video.sh). Brightness = lit share of
    # the frame, on limited-range luma (16 black, 235 white); rendered at
    # 16x16 and scaled (uniform frames).
    log "video: $size, camera at $cam_fps fps ($frames frames, exposure-integrated flash), H.264 High without B-frames, keyframe every $gop frames"
    p="(1/$cam_fps)"
    ov="max(0,min(T+$p,floor(T)+2/30)-max(T,floor(T)))+max(0,min(T+$p,floor(T)+1+2/30)-max(T,floor(T)+1))"
    ffmpeg -hide_banner -loglevel error -y \
      -f lavfi -i "color=c=black:s=16x16:r=$cam_fps,format=yuv420p" \
      -vf "geq=lum='16+219*min(1,($ov)/$p)':cb=128:cr=128,scale=${size/x/:}:flags=neighbor,format=yuv420p" \
      -frames:v "$frames" \
      -c:v libx264 -preset veryfast -profile:v high -crf 20 -maxrate 6M -bufsize 6M \
      -g "$gop" -keyint_min "$gop" -sc_threshold 0 -bf 0 \
      -x264-params "repeat-headers=1:aud=0:open-gop=0" \
      -f h264 "$video.tmp"
  fi
  log "audio: AAC-LC 48 kHz stereo ADTS, priming-aligned, $aus AUs"
  ffmpeg -hide_banner -loglevel error -y -i "$src" -map 0:a:0 \
    -af "aresample=$rate,volume=0:enable='lt(t,0.5)',atrim=start_sample=1024,asetpts=N/SR/TB" -ac 2 \
    -c:a aac -profile:a aac_low -b:a 160k -frames:a "$aus" \
    -f adts "$audio.tmp"
  mv "$video.tmp" "$video"
  mv "$audio.tmp" "$audio"
fi

# --- checks (ffprobe) ---------------------------------------------------------
fail() {
  echo "[sync-fixture] FAIL: $*" >&2
  exit 1
}
vinfo="$(ffprobe -v error -f h264 -framerate "$fps" -select_streams v:0 -show_entries stream=codec_name,profile,width,height,has_b_frames \
  -of default=nw=1 "$video")"
grep -qx "codec_name=h264" <<<"$vinfo" || fail "video is not H.264: $vinfo"
grep -qx "width=${size%x*}" <<<"$vinfo" && grep -qx "height=${size#*x}" <<<"$vinfo" || fail "video is not $size: $vinfo"
grep -qx "has_b_frames=0" <<<"$vinfo" || fail "video has B-frame reordering: $vinfo"
pict="$(ffprobe -v error -f h264 -framerate "$fps" -select_streams v:0 -show_entries frame=pict_type,key_frame -of csv=p=0 "$video")"
n_frames="$(grep -c . <<<"$pict")"
[ "$n_frames" = "$frames" ] || fail "video has $n_frames frames, want $frames"
grep -q "B" <<<"$pict" && fail "video has B-frames"
keys="$(awk -F, '$1 == 1 { print NR - 1 }' <<<"$pict")"
bad_keys="$(awk -v gop="$gop" '$1 % gop != 0' <<<"$keys" | head -n 3)"
[ -z "$bad_keys" ] || fail "keyframes off the $gop-frame grid at frames: $bad_keys"
want_keys=$(((frames + gop - 1) / gop))
[ "$(grep -c . <<<"$keys")" = "$want_keys" ] || fail "want $want_keys keyframes, got $(grep -c . <<<"$keys")"
ainfo="$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_name,profile,sample_rate,channels -of default=nw=1 "$audio")"
grep -qx "codec_name=aac" <<<"$ainfo" && grep -qx "profile=LC" <<<"$ainfo" || fail "audio is not AAC-LC: $ainfo"
grep -qx "sample_rate=$rate" <<<"$ainfo" && grep -qx "channels=2" <<<"$ainfo" || fail "audio is not 48 kHz stereo: $ainfo"
n_aus="$(ffprobe -v error -select_streams a:0 -count_packets -show_entries stream=nb_read_packets -of csv=p=0 "$audio")"
[ "$n_aus" = "$aus" ] || fail "audio has $n_aus AUs, want $aus"
echo "$want_stamp" >"$stamp"
log "ok: $frames frames ($want_keys keyframes, no B-frames), $aus AAC AUs, $(du -h "$video" | cut -f1) + $(du -h "$audio" | cut -f1)"
echo "video=$video"
echo "audio=$audio"
