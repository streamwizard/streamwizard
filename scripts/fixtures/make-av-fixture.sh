#!/usr/bin/env bash
# Generates the A/V test fixture for the ingest receiver tests (SWIRL-19):
#
#   crates/ingest/tests/fixtures/av.h264  5 s 320x240 30 fps testsrc, H.264
#                                         Annex B, baseline (no B-frames),
#                                         keyframe every 1 s, SPS/PPS repeated
#                                         before every keyframe
#   crates/ingest/tests/fixtures/av.aac   5 s 48 kHz stereo 440 Hz sine,
#                                         AAC-LC in ADTS
#
# Needs a local ffmpeg with libx264 and the native aac encoder. The output is
# committed; rerun only to change the fixture. Byte-for-byte output depends
# on the ffmpeg/x264 version, the tests do not.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/crates/ingest/tests/fixtures"
mkdir -p "$OUT"

command -v ffmpeg >/dev/null || { echo "ffmpeg not found" >&2; exit 1; }

# -bitexact keeps encoder version strings out of the SEI where possible.
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc=size=320x240:rate=30:duration=5" \
  -c:v libx264 -profile:v baseline -pix_fmt yuv420p -preset veryfast \
  -b:v 300k -maxrate 300k -bufsize 300k \
  -g 30 -keyint_min 30 -sc_threshold 0 -bf 0 \
  -x264-params "repeat-headers=1:aud=0" \
  -bitexact -f h264 "$OUT/av.h264"

ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=5" \
  -ac 2 -c:a aac -profile:a aac_low -b:a 96k \
  -bitexact -f adts "$OUT/av.aac"

ls -l "$OUT"/av.h264 "$OUT"/av.aac
