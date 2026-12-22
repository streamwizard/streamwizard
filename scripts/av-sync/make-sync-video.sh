#!/usr/bin/env bash
# Generates the A/V sync test video (SWIRL-17): black 1080p30, and once per
# second, exactly on the second boundary, a full-white flash of 2 frames
# together with a 30 ms 1 kHz beep that starts on the same sample. A large
# counter shows the seconds (hidden under the flash). Audio is silent
# otherwise. Play it full screen on the PC, film it with the phone
# (Camera test -> Start recording) and run analyze.py on the recording.
#
# Usage: scripts/av-sync/make-sync-video.sh [--code] <output.mp4> [duration_s]
#   duration_s   default 1920 (32 min: a 30 min recording plus margin)
#   --code       (SWIRL-101) code the flash length per second: 2 frames for
#                a 0, 6 frames (200 ms) for a 1, from a 127 s m-sequence
#                (LFSR x^7 + x^6 + 1, state 1111111, bit = state & 1). The
#                flash still starts exactly on the second with its beep, so
#                analyze.py works unchanged; glass-to-glass.py compares the
#                codes of two views to resolve whole seconds of latency.
#                Without --code the output is as before.
#
# Output: H.264 High (yuv420p, keyframe every second) + AAC-LC 48 kHz
# stereo, MP4 with faststart; plays in the Windows "Media Player" / VLC.
# The file is large-ish (32 min: ~100 MB); keep it out of the repo.
set -euo pipefail

code=0
if [ "${1:-}" = --code ]; then
  code=1
  shift
fi
out="${1:?usage: $0 [--code] <output.mp4> [duration_s]}"
dur="${2:-1920}"
[[ "$dur" =~ ^[0-9]+$ && "$dur" -ge 5 ]] || { echo "duration must be an integer >= 5 s" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg not found" >&2; exit 1; }

font="${SYNC_FONT:-$(fc-match -f '%{file}' 'DejaVu Sans:bold' 2>/dev/null || true)}"
[[ -f "$font" ]] || { echo "no font found; set SYNC_FONT=/path/to/font.ttf" >&2; exit 1; }

fps=30
rate=48000
# Counter first, flash on top: flash frames are fully white (frame n is
# white when n mod 30 is 0 or 1, i.e. it starts exactly at t = k s).
vf="drawtext=fontfile=${font}:text='%{eif\:floor(t)\:d}':fontsize=360:fontcolor=0x808080:x=(w-tw)/2:y=(h-th)/2"
if [ "$code" = 1 ]; then
  # Seconds k (mod 127) whose bit is 1: their flash lasts 6 frames.
  ones=""
  s=127
  for ((k = 0; k < 127; k++)); do
    if [ $((s & 1)) = 1 ]; then ones+="${ones:++}eq(mod(floor(n/${fps})\,127)\,$k)"; fi
    s=$(((s >> 1) | ((((s >> 0) ^ (s >> 1)) & 1) << 6)))
  done
  flash="lt(mod(n\,${fps})\,2+4*(${ones}))"
  label='SWIRL A/V sync  1 flash + 1 kHz beep per second  coded 2/6 frames'
else
  flash="lt(mod(n\,${fps})\,2)"
  label='SWIRL A/V sync  1 flash + 1 kHz beep per second'
fi
vf+=",drawtext=fontfile=${font}:text='${label}':fontsize=36:fontcolor=0x606060:x=(w-tw)/2:y=h-90"
vf+=",drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='${flash}'"
vf+=",format=yuv420p"

# 1 kHz sine for 30 ms from every whole second, starting at phase 0 on the
# exact sample k*48000 (integer sample index n avoids float drift in t).
beep="if(lt(mod(n\,${rate})\,$((rate * 30 / 1000)))\,0.5*sin(2*PI*1000*mod(n\,${rate})/${rate})\,0)"

ffmpeg -hide_banner -loglevel warning -stats -y \
  -f lavfi -i "color=c=black:s=1920x1080:r=${fps}:d=${dur}" \
  -f lavfi -i "aevalsrc=exprs=${beep}|${beep}:s=${rate}:d=${dur}" \
  -vf "$vf" \
  -c:v libx264 -preset veryfast -crf 20 -profile:v high -g "$fps" -keyint_min "$fps" -sc_threshold 0 -bf 2 \
  -c:a aac -b:a 192k -ar "$rate" -ac 2 \
  -movflags +faststart -shortest "$out"

ls -l "$out"
