#!/bin/sh
# Regenerates the small MPEG-TS fixtures of the SRT-input demuxer tests
# (SWIRL-165, src/ts_demux.rs). 2 s of 160x90 test pattern at 30 fps with a
# keyframe every second, and 48 kHz stereo AAC-LC, as an SRT sender (ffmpeg,
# OBS) muxes them. Run from this directory with ffmpeg 6 (libx264, libx265).
set -eu
common_in="-f lavfi -i testsrc2=size=160x90:rate=30:duration=2 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=2"
audio="-c:a aac -b:a 64k -ac 2"
# shellcheck disable=SC2086
ffmpeg -nostdin -y -hide_banner -loglevel error $common_in \
  -c:v libx264 -preset veryfast -profile:v high -bf 0 -g 30 -keyint_min 30 -sc_threshold 0 -b:v 150k \
  $audio -f mpegts h264-nobf.ts
# shellcheck disable=SC2086
ffmpeg -nostdin -y -hide_banner -loglevel error $common_in \
  -c:v libx264 -preset veryfast -profile:v high -bf 2 -g 30 -keyint_min 30 -sc_threshold 0 -b:v 150k \
  $audio -f mpegts h264-bf.ts
# x264's veryfast defaults (OBS's x264 defaults): 3 B-frames, B-pyramid
# (SWIRL-174).
# shellcheck disable=SC2086
ffmpeg -nostdin -y -hide_banner -loglevel error $common_in \
  -c:v libx264 -preset veryfast -profile:v high -x264-params bframes=3:b-pyramid=normal -g 30 -keyint_min 30 -sc_threshold 0 -b:v 150k \
  $audio -f mpegts h264-bf3-pyramid.ts
# Its video as Annex B and its "pts,dts," per access unit (90 kHz), for
# the OBS plugin's decode test (plugins/obs/tests).
ffmpeg -nostdin -y -hide_banner -loglevel error -i h264-bf3-pyramid.ts -map 0:v -c copy -f h264 h264-bf3-pyramid.h264
ffprobe -v error -select_streams v -show_entries packet=pts,dts -of csv=p=0 h264-bf3-pyramid.ts >h264-bf3-pyramid.times
# The same without the SPS's VUI bitstream_restriction (reorder depth), as
# some hardware encoders send it.
python3 -I strip-vui-reorder.py h264-bf3-pyramid.h264 h264-bf3-pyramid-novui.h264
# shellcheck disable=SC2086
ffmpeg -nostdin -y -hide_banner -loglevel error $common_in \
  -c:v libx265 -preset veryfast -x265-params bframes=0:keyint=30:min-keyint=30:scenecut=0:log-level=error -b:v 150k \
  $audio -f mpegts hevc-nobf.ts
