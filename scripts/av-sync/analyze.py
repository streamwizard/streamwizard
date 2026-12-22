#!/usr/bin/env python3
"""A/V sync analysis for SWIRL-17 recordings of the sync test video.

The sync video (make-sync-video.sh) shows a full-white flash and plays a
1 kHz beep at the same instant once per second. This script finds the flash
onsets in the video and the beep onsets in the audio of a recording, pairs
them per second and reports the offset audio - video in ms: at start,
middle and end, mean, stdev, min/max and the linear drift (ms per 10 min).
Positive offset: audio is late.

Inputs (stdlib + ffmpeg/ffprobe only; run with python3 -I):

  analyze.py REC.mp4                   an MP4 with video and audio
  analyze.py REC_DIR                   a phone recording folder: video.mp4
  analyze.py --raw REC_DIR             the folder's raw streams: video.hevc or
                                       video.h264 + audio.aac, timed by the
                                       capture timestamps in frames.csv
  analyze.py --self-test [--workdir D] generate a short sync video and check
                                       that the analysis measures 0 ms on it,
                                       +80 ms on an audio-delayed copy, the
                                       drift of a resampled copy, and --crop /
                                       --audio-track on a side-by-side MKV

Options for a media file (MP4, MKV, ...):
  --crop W:H:X:Y     measure the video luma only in this region (pixels of the
                     decoded frame), e.g. one half of a side-by-side OBS
                     recording: --crop 960:1080:0:0 (left), 960:1080:960:0
                     (right)
  --audio-track N    use the N-th audio stream of the file (0-based; an OBS
                     MKV with tracks 1+2 has audio streams 0 and 1)
  --json OUT         write the summary as JSON (with input, crop, audio_track)
  --pairs-csv OUT    write every flash/beep pair as CSV

  --region auto|off  auto (default): the flash is measured only in the part of the
                     picture (32x18 cells, inside --crop) that flashes once per
                     second, so a camera that also sees the room, a wall lit by
                     the flash or another screen measures the sync video and
                     nothing else; the region is printed. off: whole picture

No offsets are printed, and the result is an error, when fewer than 80 % of
the flashes are a whole number of seconds apart or fewer than 80 % have a
beep within 450 ms: offsets are only known modulo one second, so such a run
would give numbers that look precise and are wrong.

Detection:
  video  mean luma per frame over the flash region (32x18 gray cells). An
         onset is the first frame at least 10 % of the way from the local
         black level to the local white level; a partly lit frame (exposure
         overlapping the flash start) moves the onset into that frame by
         the unlit fraction, assuming the exposure spans the frame interval.
  audio  600-1600 Hz band, RMS over 1 ms windows (one 1 kHz period, so
         phase-independent; ffmpeg astats). An onset is the first window
         above half the beep level; a partly filled window moves it by the
         filled fraction (energy ratio). A sound that stays up for less than
         10 ms or more than 90 ms is not a beep (30 ms) and is left out.

Measurement limits: the PC's own playback A/V offset (display vs audio
output latency) is part of the measured offset; the drift is not affected.
"""

import argparse
import csv
import json
import math
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile

VIDEO_W, VIDEO_H = 96, 54
GRID_W, GRID_H = 32, 18  # cells for the flash region search (--region auto)
FLASH_PERIOD_S = 1.0  # the sync video: one flash and one beep per second
BEEP_MIN_S, BEEP_MAX_S = 0.010, 0.090  # a beep is 30 ms; anything else in the band is not one
WINDOW_S = 0.001  # audio RMS window
PAIR_MAX_S = 0.45  # flash/beep pairing window (offsets must stay below this)


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, **kw)


def need(tool):
    if shutil.which(tool) is None:
        sys.exit(f"{tool} not found")


# --------------------------------------------------------------------------
# Extraction (ffmpeg)

SHOWINFO_RE = re.compile(r"n:\s*(\d+).*?pts_time:\s*([-\d.e]+).*?mean:\[(\d+)")


CROP_RE = re.compile(r"^(\d+):(\d+):(\d+):(\d+)$")


def parse_crop(text):
    """'W:H:X:Y' in pixels -> (w, h, x, y); raises ValueError."""
    m = CROP_RE.match(text or "")
    if not m:
        raise ValueError(f"--crop wants W:H:X:Y in whole pixels, got {text!r}")
    w, h, x, y = map(int, m.groups())
    if w < 2 or h < 2:
        raise ValueError(f"--crop region too small: {text!r}")
    return w, h, x, y


def video_cells(path, crop=None):
    """([pts seconds], [bytes of GRID_W * GRID_H cell lumas]) per frame; crop = (w, h, x, y)."""
    vf = f"scale={GRID_W}:{GRID_H}:flags=area,format=gray,showinfo"
    if crop:
        w, h, x, y = crop
        vf = f"crop={w}:{h}:{x}:{y}:exact=1," + vf
    p = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-copyts", "-threads", "0", "-i", path,
         # passthrough: one output frame per decoded frame. The default for rawvideo is CFR, which
         # repeats or drops frames on a VFR file (the phone's video.mp4) and shifts every later
         # frame against its showinfo pts by one frame (SWIRL-274).
         "-map", "0:v:0", "-vf", vf, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
        stderr=subprocess.PIPE, stdout=subprocess.PIPE)
    err = p.stderr.decode("utf-8", "replace")
    if p.returncode != 0:
        tail = "\n".join(l for l in err.splitlines() if "Parsed_showinfo" not in l)[-600:]
        sys.exit(f"ffmpeg could not decode the video of {path}"
                 f"{' with crop ' + ':'.join(map(str, crop)) if crop else ''}:\n{tail}")
    pts = []
    for line in err.splitlines():
        if "Parsed_showinfo" not in line:
            continue
        m = SHOWINFO_RE.search(line)
        if m:
            pts.append(float(m.group(2)))
    size = GRID_W * GRID_H
    n = min(len(pts), len(p.stdout) // size)
    if n == 0:
        sys.exit(f"no video frames decoded from {path}")
    return pts[:n], [p.stdout[i * size:(i + 1) * size] for i in range(n)]


def crossings(ts, lum, min_gap_s=0.5):
    """Times where lum rises through the middle between its low and high level."""
    lo, hi = percentile(lum, 0.05), percentile(lum, 0.995)
    if hi - lo < 20:
        return [], 0.0
    rise = lo + 0.5 * (hi - lo)
    out = []
    last = -1e9
    for i in range(1, len(lum)):
        if lum[i] >= rise > lum[i - 1] and ts[i] - last > min_gap_s:
            out.append(ts[i])
            last = ts[i]
    return out, hi - lo


def on_rhythm(times, tol_s=0.08):
    """Share of the gaps between consecutive times that are a whole number of flash periods."""
    gaps = [b - a for a, b in zip(times, times[1:])]
    if not gaps:
        return 0.0
    good = sum(1 for g in gaps if round(g / FLASH_PERIOD_S) >= 1
               and abs(g - round(g / FLASH_PERIOD_S) * FLASH_PERIOD_S) <= tol_s)
    return good / len(gaps)


def flash_region(pts, cells):
    """Cells that show the sync video: they flash once per period, at least half as strongly as
    the strongest such cell. A real camera also sees the room, the wall lit by the flash and
    other screens; their luma changes must not move the onset (a TV in view did, 2026-11-25).
    Returns (cell indexes, description); every cell when no cell flashes on the rhythm."""
    size = GRID_W * GRID_H
    stats = []
    for c in range(size):
        lum = [f[c] for f in cells]
        times, amp = crossings(pts, lum)
        if len(times) >= 3 and on_rhythm(times) >= 0.8:
            stats.append((amp, c))
    if not stats:
        return list(range(size)), "whole picture (no cell flashes once per second)"
    top = max(a for a, _ in stats)
    chosen = sorted(c for a, c in stats if a >= 0.5 * top)
    xs = [c % GRID_W for c in chosen]
    ys = [c // GRID_W for c in chosen]
    if len(chosen) == size:
        return chosen, "whole picture"
    return chosen, (f"{len(chosen)} of {size} cells, columns {min(xs)}..{max(xs)} of {GRID_W}, "
                    f"rows {min(ys)}..{max(ys)} of {GRID_H}")


def video_lumas(path, crop=None, region="auto"):
    """([(frame index, pts seconds, mean luma 0..255)], region description); crop = (w, h, x, y).
    region "auto": only the cells that show the flashing sync video; "off": the whole picture."""
    pts, cells = video_cells(path, crop)
    if region == "off":
        chosen, what = list(range(GRID_W * GRID_H)), "whole picture (--region off)"
    else:
        chosen, what = flash_region(pts, cells)
    n = len(chosen)
    return [(i, t, sum(f[c] for c in chosen) / n) for i, (t, f) in enumerate(zip(pts, cells))], what


def audio_rms(path, rate=48000, track=0):
    """[(window start seconds, linear RMS)] for 1 ms windows of the 1 kHz band of audio stream `track`."""
    n = int(rate * WINDOW_S)
    with tempfile.TemporaryDirectory() as tmp:
        meta = os.path.join(tmp, "rms.txt")
        af = (f"aresample={rate},pan=mono|c0=0.5*c0+0.5*c1,highpass=f=600,lowpass=f=1600,"
              f"asetnsamples=n={n}:p=0,astats=metadata=1:reset=1,"
              f"ametadata=print:key=lavfi.astats.Overall.RMS_level:file={meta}")
        # Mono input has no c1: let pan fall back by giving the downmix a mono path.
        channels = probe_channels(path, track)
        if channels == 1:
            af = af.replace("pan=mono|c0=0.5*c0+0.5*c1,", "")
        run(["ffmpeg", "-hide_banner", "-nostats", "-loglevel", "error", "-copyts", "-i", path,
             "-map", f"0:a:{track}", "-af", af, "-f", "null", "-"])
        out = []
        t = None
        with open(meta) as f:
            for line in f:
                if line.startswith("frame:"):
                    m = re.search(r"pts_time:([-\d.e]+)", line)
                    t = float(m.group(1)) if m else None
                elif line.startswith("lavfi.astats.Overall.RMS_level=") and t is not None:
                    v = line.split("=", 1)[1].strip()
                    db = -200.0 if v in ("-inf", "inf", "nan") else float(v)
                    out.append((t, 10 ** (db / 20)))
    if not out:
        sys.exit(f"no audio decoded from {path}")
    return out


def probe_channels(path, track=0):
    p = run(["ffprobe", "-v", "error", "-select_streams", f"a:{track}", "-show_entries", "stream=channels",
             "-of", "default=nw=1:nk=1", path], stdout=subprocess.PIPE, text=True)
    try:
        return int(p.stdout.strip().splitlines()[0])
    except (ValueError, IndexError):
        sys.exit(f"no audio stream {track} (0-based) in {path}")


def probe_sample_rate(path, track=0):
    p = run(["ffprobe", "-v", "error", "-select_streams", f"a:{track}", "-show_entries", "stream=sample_rate",
             "-of", "default=nw=1:nk=1", path], stdout=subprocess.PIPE, text=True)
    try:
        return int(p.stdout.strip().splitlines()[0])
    except (ValueError, IndexError):
        sys.exit(f"no audio stream {track} (0-based) in {path}")


# --------------------------------------------------------------------------
# Onset detection (pure)

def percentile(values, q):
    s = sorted(values)
    if not s:
        return 0.0
    i = min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))
    return s[i]


def video_onsets(frames):
    """Flash onset times (s) from [(index, t, luma)]."""
    if len(frames) < 3:
        return []
    ts = [f[1] for f in frames]
    lum = [f[2] for f in frames]
    dt = statistics.median(b - a for a, b in zip(ts, ts[1:]))
    lo, hi = percentile(lum, 0.05), percentile(lum, 0.995)
    if hi - lo < 20:
        return []
    rise = lo + 0.5 * (hi - lo)
    onsets = []
    i = 0
    last = -1e9
    while i < len(frames):
        if lum[i] >= rise and (i == 0 or lum[i - 1] < rise) and ts[i] - last > 0.5:
            before = [lum[j] for j in range(max(0, i - 8), max(0, i - 2))] or [lo]
            black = statistics.median(before)
            white = max(lum[i:i + 3])
            span = white - black
            if span < 10:
                i += 1
                continue
            # Walk back to the first frame that is noticeably lit.
            k = i
            while k > 0 and (lum[k - 1] - black) / span >= 0.10:
                k -= 1
            frac = min(1.0, max(0.0, (lum[k] - black) / span))
            onset = ts[k] + (1.0 - frac) * dt if frac < 0.9 else ts[k]
            onsets.append(onset)
            last = ts[i]
        i += 1
    return onsets


def audio_onsets(windows, rejected=None):
    """Beep onset times (s) from [(t, rms)] of 1 ms windows. rejected: a one-element list that
    gets the number of sounds in the band that were not 30 ms beeps."""
    rejected = rejected if rejected is not None else [0]
    if not windows:
        return []
    rms = [w[1] for w in windows]
    floor = percentile(rms, 0.50)
    peak = percentile(rms, 0.995)
    if peak <= floor * 4:
        return []
    onsets = []
    last = -1e9
    i = 0
    n = len(windows)
    while i < n:
        thr_global = floor + 0.25 * (peak - floor)
        if rms[i] >= thr_global and (i == 0 or rms[i - 1] < thr_global) and windows[i][0] - last > 0.5:
            noise = statistics.median(rms[max(0, i - 60):max(0, i - 10)] or [floor])
            level = statistics.median(rms[i + 3:i + 25] or [rms[i]])  # inside the 30 ms beep
            half = noise + 0.5 * (level - noise)
            k = i
            while k > 0 and rms[k - 1] >= half:
                k -= 1
            while k < n - 1 and rms[k] < half:
                k += 1
            # Partly filled window: the beep covers its last q (energy ratio).
            prev = k - 1
            q = 1.0
            if prev >= 0 and level > noise:
                e_prev = max(0.0, rms[prev] ** 2 - noise ** 2) / max(1e-30, level ** 2 - noise ** 2)
                if e_prev > 0.02:
                    k, q = prev, min(1.0, e_prev)
            w = windows[k + 1][0] - windows[k][0] if k + 1 < n else WINDOW_S
            # How long it stays up (gaps of up to 3 ms bridged): a beep is 30 ms. Speech, music
            # or a knock in the band is not one and must not be paired with a flash.
            e = k
            quiet = 0
            while e < n - 1 and quiet <= 3 and windows[e][0] - windows[k][0] <= BEEP_MAX_S + 0.02:
                e += 1
                quiet = quiet + 1 if rms[e] < half else 0
            dur = windows[e - quiet][0] - windows[k][0]
            if BEEP_MIN_S <= dur <= BEEP_MAX_S:
                onsets.append(windows[k][0] + (1.0 - q) * w)
                last = windows[i][0]
                i += 25
            else:
                rejected[0] += 1
                i = max(i + 1, e)
            continue
        i += 1
    return onsets


def pair(video, audio, max_s=PAIR_MAX_S):
    """[(video onset, audio onset)]: each flash with the nearest beep within max_s."""
    pairs = []
    j = 0
    for v in video:
        while j < len(audio) and audio[j] < v - max_s:
            j += 1
        best = None
        k = j
        while k < len(audio) and audio[k] <= v + max_s:
            if best is None or abs(audio[k] - v) < abs(best - v):
                best = audio[k]
            k += 1
        if best is not None:
            pairs.append((v, best))
    return pairs


def linear_fit(xs, ys):
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx == 0:
        return 0.0, my
    slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    return slope, my - slope * mx


def summarize(pairs, n_video, n_audio, video=None):
    if len(pairs) < 3:
        return {"pairs": len(pairs), "flashes": n_video, "beeps": n_audio, "error": "too few flash/beep pairs"}
    # Offsets are only known modulo the flash period, so a run where the flashes were not found
    # on their rhythm, or where many have no beep, gives numbers that look precise and are wrong
    # (2026-11-25: -370 ms from 120 of 415 pairs with a TV in the camera's view). No numbers then.
    if n_video >= 5:
        rhythm = on_rhythm(video) if video else 1.0
        share = len(pairs) / n_video
        if rhythm < 0.8 or share < 0.8:
            why = []
            if rhythm < 0.8:
                why.append(f"only {rhythm * 100:.0f} % of the flashes are a whole number of seconds apart")
            if share < 0.8:
                why.append(f"only {len(pairs)} of {n_video} flashes have a beep within {PAIR_MAX_S * 1000:.0f} ms")
            return {"pairs": len(pairs), "flashes": n_video, "beeps": n_audio,
                    "error": "measurement not usable: " + "; ".join(why)
                             + " (something else in the picture or the sound? see --region)"}
    t0 = pairs[0][0]
    xs = [v - t0 for v, _ in pairs]
    off = [(a - v) * 1000 for v, a in pairs]
    k = min(30, max(1, len(off) // 5))
    mid = len(off) // 2
    slope, _ = linear_fit(xs, off)
    return {
        "pairs": len(pairs),
        "flashes": n_video,
        "beeps": n_audio,
        "duration_s": round(xs[-1], 1),
        "start_ms": round(statistics.median(off[:k]), 2),
        "middle_ms": round(statistics.median(off[max(0, mid - k // 2):mid + (k + 1) // 2]), 2),
        "end_ms": round(statistics.median(off[-k:]), 2),
        "mean_ms": round(statistics.fmean(off), 2),
        "stdev_ms": round(statistics.pstdev(off), 2),
        "min_ms": round(min(off), 2),
        "max_ms": round(max(off), 2),
        "drift_ms_per_10min": round(slope * 600, 2),
    }


# --------------------------------------------------------------------------
# Inputs

INFO = {}  # what the last analysis used: "region" (text), "beeps_rejected" (count)


def analyze_media(path, crop=None, track=0, region="auto"):
    frames, what = video_lumas(path, crop, region)
    windows = audio_rms(path, probe_sample_rate(path, track), track)
    rejected = [0]
    v, a = video_onsets(frames), audio_onsets(windows, rejected)
    INFO.clear()
    INFO.update(region=what, beeps_rejected=rejected[0])
    return v, a


def read_frames_csv(path):
    pictures, audio = [], []
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            ts = int(row["capture_ts_us"]) / 1e6
            if row["type"] in ("key", "delta"):
                pictures.append(ts)
            elif row["type"] == "audio":
                audio.append(ts)
    return pictures, audio


def analyze_raw(folder, crop=None, region="auto"):
    video = next((os.path.join(folder, n) for n in ("video.hevc", "video.h264") if os.path.exists(os.path.join(folder, n))), None)
    aac = os.path.join(folder, "audio.aac")
    table = os.path.join(folder, "frames.csv")
    for p in (video, aac, table):
        if not p or not os.path.exists(p):
            sys.exit(f"--raw needs video.hevc|video.h264, audio.aac and frames.csv in {folder}")
    pic_ts, au_ts = read_frames_csv(table)
    if not au_ts:
        sys.exit("frames.csv has no audio rows")
    frames, what = video_lumas(video, crop, region)
    INFO.clear()
    INFO.update(region=what, beeps_rejected=0)
    if len(frames) != len(pic_ts):
        print(f"warning: {len(frames)} decoded video frames, {len(pic_ts)} in frames.csv", file=sys.stderr)
    frames = [(i, pic_ts[i], lum) for i, (_, _, lum) in enumerate(frames) if i < len(pic_ts)]
    rate = probe_sample_rate(aac)
    au_s = 1024 / rate
    windows = []
    for t, r in audio_rms(aac, rate):
        # ADTS has no timestamps: decoded time t is AU index * 1024 samples + offset; the AU's
        # capture timestamp (already corrected for the encoder delay) says when that is.
        k = int(t / au_s + 1e-9)
        if k < len(au_ts):
            windows.append((au_ts[k] + (t - k * au_s), r))
    return video_onsets(frames), audio_onsets(windows)


def report(name, pairs, v, a, args, verdict=True):
    s = summarize(pairs, len(v), len(a), v)
    s["input"] = name
    s["region"] = INFO.get("region")
    s["beeps_rejected"] = INFO.get("beeps_rejected", 0)
    print(f"\n== {name}")
    if INFO.get("region"):
        print(f"  flash region: {INFO['region']}"
              + (f"; {INFO['beeps_rejected']} sound(s) in the beep band that were not 30 ms beeps left out"
                 if INFO.get("beeps_rejected") else ""))
    if "error" in s:
        print(f"  {s['error']} ({len(v)} flashes, {len(a)} beeps)")
        return s, False
    print(f"  flashes {s['flashes']}, beeps {s['beeps']}, pairs {s['pairs']} over {s['duration_s']} s")
    print("  offset audio - video (ms, + = audio late):")
    print(f"    start {s['start_ms']:+.2f}  middle {s['middle_ms']:+.2f}  end {s['end_ms']:+.2f}")
    print(f"    mean {s['mean_ms']:+.2f}  stdev {s['stdev_ms']:.2f}  min {s['min_ms']:+.2f}  max {s['max_ms']:+.2f}")
    print(f"    drift {s['drift_ms_per_10min']:+.2f} ms per 10 min")
    worst = max(abs(s["min_ms"]), abs(s["max_ms"]))
    ok = worst <= args.max_offset_ms and abs(s["drift_ms_per_10min"]) <= args.max_drift
    s["pass"] = ok
    if verdict:
        print(f"  {'PASS' if ok else 'FAIL'}: |offset| <= {args.max_offset_ms} ms and |drift| <= {args.max_drift} ms/10 min")
    if args.pairs_csv:
        with open(args.pairs_csv, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["video_onset_s", "audio_onset_s", "offset_ms"])
            for vv, aa in pairs:
                w.writerow([f"{vv:.6f}", f"{aa:.6f}", f"{(aa - vv) * 1000:.3f}"])
    return s, ok


def selection_label(crop, track):
    parts = []
    if crop:
        parts.append("crop " + ":".join(map(str, crop)))
    if track:
        parts.append(f"audio track {track}")
    return ", ".join(parts)


def analyze_path(path, args):
    if os.path.isdir(path) and args.raw:
        if args.audio_track:
            sys.exit("--audio-track does not apply to --raw (one audio.aac)")
        v, a = analyze_raw(path, args.crop, args.region)
        name = f"{path} (raw streams + frames.csv)"
    else:
        if os.path.isdir(path):
            mp4 = os.path.join(path, "video.mp4")
            if not os.path.exists(mp4):
                sys.exit(f"no video.mp4 in {path} (use --raw for the raw streams)")
            path = mp4
        v, a = analyze_media(path, args.crop, args.audio_track, args.region)
        name = path
    label = selection_label(args.crop, args.audio_track)
    if label:
        name = f"{name} [{label}]"
    s, ok = report(name, pair(v, a), v, a, args)
    s["crop"] = ":".join(map(str, args.crop)) if args.crop else None
    s["audio_track"] = args.audio_track
    return s, ok


# --------------------------------------------------------------------------
# Self-test

def packet_pts(path, stream):
    p = run(["ffprobe", "-v", "error", "-select_streams", stream, "-show_entries", "packet=pts_time",
             "-of", "csv=p=0", path], stdout=subprocess.PIPE, text=True)
    return [float(x.split(",")[0]) for x in p.stdout.split() if x.strip()]


def make_raw_folder(src, folder):
    """A phone-style recording folder from an MP4: Annex B video, ADTS audio and frames.csv with
    capture timestamps (the container pts on a BOOTTIME-like base). Audio AU k is stamped with
    its pts, i.e. the time its decoded samples present, like the phone does."""
    os.makedirs(folder, exist_ok=True)
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map", "0:v", "-c", "copy",
         "-bsf:v", "h264_mp4toannexb", "-f", "h264", os.path.join(folder, "video.h264")])
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map", "0:a", "-c", "copy",
         "-f", "adts", os.path.join(folder, "audio.aac")])
    base = 123_456_789_000  # µs
    rows = [("key", t) for t in sorted(packet_pts(src, "v:0"))] + [("audio", t) for t in packet_pts(src, "a:0")]
    with open(os.path.join(folder, "frames.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["index", "type", "capture_ts_us", "size_bytes"])
        for i, (kind, t) in enumerate(rows):
            w.writerow([i, kind, base + round(t * 1e6), 0])


def self_test(args):
    here = os.path.dirname(os.path.abspath(__file__))
    work = args.workdir or tempfile.mkdtemp(prefix="av-sync-selftest-")
    os.makedirs(work, exist_ok=True)
    src = os.path.join(work, "sync-90s.mp4")
    if not os.path.exists(src):
        run(["bash", os.path.join(here, "make-sync-video.sh"), src, "90"])
    # Audio 3859 samples (80.396 ms, not a whole window) late, 14 dB quieter, in pink noise.
    shifted = os.path.join(work, "sync-90s-audio+80.4ms-noise.mp4")
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src,
         "-filter_complex",
         "[0:a]adelay=3859S:all=1,volume=0.2[a];"
         "anoisesrc=color=pink:amplitude=0.02:r=48000,aformat=channel_layouts=stereo[n];"
         "[a][n]amix=inputs=2:duration=first:normalize=0[out]",
         "-map", "0:v", "-map", "[out]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", shifted])
    # Audio clock 500 ppm fast: the same samples played back 500 ppm quicker; the beeps
    # come earlier and earlier (-30 ms per 10 min... here -0.5 ms per s of video).
    drift = os.path.join(work, "sync-90s-audio-500ppm.mp4")
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-c:v", "copy",
         "-af", "asetrate=48000*1.0005,aresample=48000", "-c:a", "aac", "-b:a", "192k", drift])

    # VFR like the phone's video.mp4: one frame in 47 dropped, timestamps kept, so the frame
    # times have gaps. Analysed as MP4 it must agree with its raw folder (SWIRL-274).
    vfr = os.path.join(work, "sync-90s-vfr.mp4")
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src,
         "-vf", "select='not(eq(mod(n,47),23))'", "-fps_mode", "passthrough",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "30", "-bf", "0", "-c:a", "copy", vfr])
    vfr_raw = os.path.join(work, "raw-folder-vfr")
    make_raw_folder(vfr, vfr_raw)

    raw_dir = os.path.join(work, "raw-folder")
    make_raw_folder(src, raw_dir)

    # Side by side like the SWIRL-27 OBS recording: 1920x1080 MKV, the clip squeezed into each
    # 960x1080 half. Left: as is, with audio track 0 = the original audio (offset 0). Right: the
    # video 3 frames (100 ms) late, with audio track 1 = the audio 8659 samples (180.396 ms)
    # late, so the right path's offset is +80.396 ms. Crossing them (left + track 1, right +
    # track 0) gives +180.396 / -100 ms, which proves both options select what they say.
    sbs = os.path.join(work, "sync-90s-side-by-side.mkv")
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src,
         "-filter_complex",
         "[0:v]scale=960:1080,split[l][r0];"
         "[r0]tpad=start=3:color=black[r];"
         "[l][r]hstack=inputs=2:shortest=1,format=yuv420p[v];"
         "[0:a]asplit[a0][a1s];"
         "[a1s]adelay=8659S:all=1[a1]",
         "-map", "[v]", "-map", "[a0]", "-map", "[a1]",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "30", "-bf", "0",
         "-c:a", "aac", "-b:a", "160k", sbs])

    checks = []
    v, a = analyze_raw(raw_dir)
    s, _ = report(f"{raw_dir} (raw streams + frames.csv)", pair(v, a), v, a, args, verdict=False)
    checks.append(("raw-folder", "error" not in s and s["pairs"] >= 85 and abs(s["mean_ms"]) <= 1.0 and s["stdev_ms"] <= 1.0, s))
    v, a = analyze_media(vfr)
    p_mp4 = pair(v, a)
    s_mp4, _ = report(vfr, p_mp4, v, a, args, verdict=False)
    v, a = analyze_raw(vfr_raw)
    p_raw = pair(v, a)
    s_raw, _ = report(f"{vfr_raw} (raw streams + frames.csv)", p_raw, v, a, args, verdict=False)
    # Per pair: a dropped flash frame moves an onset in both the same way; a frame slip does not.
    worst = max((abs((am - vm) - (ar - vr)) * 1000 for (vm, am), (vr, ar) in zip(p_mp4, p_raw)), default=None)
    checks.append((f"VFR mp4 = its raw folder per pair within 5 ms (worst {worst and round(worst, 2)} ms)",
                   "error" not in s_mp4 and "error" not in s_raw and len(p_mp4) >= 85
                   and len(p_mp4) == len(p_raw) and worst is not None and worst <= 5.0, s_mp4))
    for path, want_mean, want_drift in ((src, 0.0, 0.0), (shifted, 3859 / 48.0, 0.0), (drift, None, -300.0)):
        v, a = analyze_media(path)
        s, _ = report(path, pair(v, a), v, a, args, verdict=False)
        ok = "error" not in s and s["pairs"] >= 85
        if ok and want_mean is not None:
            ok = abs(s["mean_ms"] - want_mean) <= 1.0 and s["stdev_ms"] <= 1.0
        if ok:
            ok = abs(s["drift_ms_per_10min"] - want_drift) <= max(3.0, abs(want_drift) * 0.03)
        checks.append((os.path.basename(path), ok, s))
    right_ms = 8659 / 48.0 - 100.0
    for label, crop, track, want_mean in (
            ("side-by-side left + track 0", (960, 1080, 0, 0), 0, 0.0),
            ("side-by-side right + track 1", (960, 1080, 960, 0), 1, right_ms),
            ("side-by-side left + track 1", (960, 1080, 0, 0), 1, 8659 / 48.0),
            ("side-by-side right + track 0", (960, 1080, 960, 0), 0, -100.0)):
        v, a = analyze_media(sbs, crop, track)
        s, _ = report(f"{sbs} [{selection_label(crop, track) or 'audio track 0'}]", pair(v, a), v, a, args,
                      verdict=False)
        ok = ("error" not in s and s["pairs"] >= 85 and abs(s["mean_ms"] - want_mean) <= 1.5
              and s["stdev_ms"] <= 1.5 and abs(s["drift_ms_per_10min"]) <= 3.0)
        checks.append((f"{label} (want {want_mean:+.1f} ms)", ok, s))
    # A filmed scene (2026-11-25: a TV in the camera's view gave -370 ms from 120 of 415 pairs):
    # gray room, the sync video on a "monitor" in a quarter of the picture, and beside it another
    # screen showing the same clip 1.37x faster (flashes every 0.73 s, brighter and larger than
    # the monitor's share of the picture); the sound has a 220 ms burst of 900 Hz between every two beeps,
    # as loud as the beeps, 440 ms before the next flash: taken for a beep it would hide the real
    # one (onsets less than 0.5 s apart count once) and pair with the flash at -440 ms. Wanted: 0 ms from the monitor alone; with --region off, no numbers.
    scene = os.path.join(work, "sync-90s-filmed-scene.mkv")
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-i", src,
         "-f", "lavfi", "-i", "color=c=0x606060:s=1920x1080:r=30",
         "-f", "lavfi", "-i", "sine=frequency=900:sample_rate=48000",
         "-filter_complex",
         "[0:v]scale=640:360[mon];"
         "[1:v]setpts=PTS/1.37,scale=560:700,eq=brightness=0.06[tv];"
         "[2:v][mon]overlay=500:120:shortest=1[m1];"
         "[m1][tv]overlay=1300:200:eof_action=pass,format=yuv420p[v];"
         "[3:a]volume='if(between(mod(t,1),0.56,0.78),5,0)':eval=frame,aformat=channel_layouts=stereo[burst];"
         "[0:a][burst]amix=inputs=2:duration=first:normalize=0[a]",
         "-map", "[v]", "-map", "[a]", "-t", "60",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "30", "-bf", "0",
         "-c:a", "aac", "-b:a", "160k", scene])
    v, a = analyze_media(scene)
    s, _ = report(f"{scene} [region auto]", pair(v, a), v, a, args, verdict=False)
    checks.append(("filmed scene with another screen and other sounds, region auto (want 0 ms)",
                   "error" not in s and s["pairs"] >= 55 and abs(s["mean_ms"]) <= 2.0 and s["stdev_ms"] <= 2.0
                   and s.get("beeps_rejected", 0) >= 55 and "of" in (s.get("region") or ""), s))
    v, a = analyze_media(scene, region="off")
    s, _ = report(f"{scene} [region off]", pair(v, a), v, a, args, verdict=False)
    checks.append(("the same with --region off: refused, no numbers",
                   "error" in s and "not usable" in s["error"] and "mean_ms" not in s, s))
    try:
        parse_crop("960:1080:0")
        checks.append(("--crop rejects W:H:X", False, {}))
    except ValueError:
        checks.append(("--crop rejects W:H:X", True, {}))

    print("\n== self-test")
    for name, ok, s in checks:
        print(f"  {'ok  ' if ok else 'FAIL'} {name}: mean {s.get('mean_ms')} ms, stdev {s.get('stdev_ms')} ms, "
              f"drift {s.get('drift_ms_per_10min')} ms/10 min, pairs {s.get('pairs')}")
    print(f"  files in {work}")
    return all(ok for _, ok, _ in checks)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input", nargs="?", help="recording .mp4 or phone recording folder")
    ap.add_argument("--raw", action="store_true", help="use the folder's raw streams + frames.csv")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--workdir", help="self-test output folder (default: a new temp folder)")
    ap.add_argument("--max-offset-ms", type=float, default=45.0,
                    help="pass limit for |offset| of every pair (default 45, ITU-R BT.1359 audio-early limit)")
    ap.add_argument("--max-drift", type=float, default=2.0, help="pass limit for |drift| in ms per 10 min (default 2)")
    ap.add_argument("--crop", metavar="W:H:X:Y",
                    help="measure the video luma only in this region (pixels), e.g. 960:1080:960:0")
    ap.add_argument("--audio-track", type=int, default=0, metavar="N",
                    help="audio stream of the file to use, 0-based (default 0)")
    ap.add_argument("--region", choices=("auto", "off"), default="auto",
                    help="auto (default): measure the flash only where the picture flashes once per "
                         "second (the sync video on a filmed screen); off: the whole picture or crop")
    ap.add_argument("--json", help="write the summary as JSON")
    ap.add_argument("--pairs-csv", help="write every flash/beep pair as CSV")
    args = ap.parse_args()
    if args.crop is not None:
        try:
            args.crop = parse_crop(args.crop)
        except ValueError as e:
            ap.error(str(e))
    if args.audio_track < 0:
        ap.error("--audio-track must be >= 0")
    need("ffmpeg")
    need("ffprobe")
    if args.self_test:
        sys.exit(0 if self_test(args) else 1)
    if not args.input:
        ap.error("input required (or --self-test)")
    s, ok = analyze_path(args.input, args)
    if args.json:
        with open(args.json, "w") as f:
            json.dump(s, f, indent=2)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
