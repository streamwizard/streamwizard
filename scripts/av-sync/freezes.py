#!/usr/bin/env python3
"""Freeze and gap finder for OBS recordings (SWIRL-21), MKV or MP4.

  freezes.py REC.mkv [--crop W:H:X:Y] [--noise -60] [--min-duration 0.1]
                     [--silence-noise -80] [--silence-duration 0.05]
                     [--json out.json] [--max-freeze-s S]
  freezes.py --self-test [--workdir D]

Video:
  * ffmpeg freezedetect (noise in dB, minimum duration in s), optionally on a
    crop applied first. --crop takes pixels (W:H:X:Y) or, when any field has a
    decimal point, fractions of the frame (0.28:0.6:0.15:0). Crop to the moving
    part of the picture (a test pattern or a flash/clock overlay) so a
    static HUD or background does not hide a freeze, or noise does not hide it.
  * packet pts scan (ffprobe): gaps larger than 1.5 frame intervals (median
    pts delta) and duplicate pts.
Audio:
  * runs of digital silence (ffmpeg silencedetect, default -80 dB, 0.05 s)
  * gaps in the audio packet pts (more than 1.5 x the median packet delta and
    at least 20 ms more).

Output: a human summary, optionally JSON. Exit code is 0 unless the tool
itself fails. With --max-freeze-s S it prints PASS or FAIL: FAIL when any
freeze or video timeline gap is longer than S seconds.

Limits: freezedetect finds identical frames, so a source that really shows a
still picture counts as frozen; a freeze that repeats a frame with added
noise (re-encode artifacts above the noise level) is missed, raise --noise.
A freeze that runs to the end of the file is reported up to the end.
Stdlib + ffmpeg/ffprobe only; run with python3 -I.
"""

import argparse
import json
import re
import statistics
import subprocess
import sys
import tempfile
from pathlib import Path


def run(cmd, check=True):
    p = subprocess.run(cmd, capture_output=True, text=True)
    if check and p.returncode != 0:
        sys.exit(f"error: {cmd[0]} failed: {p.stderr.strip()[-400:]}")
    return p


def probe(path):
    p = run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)])
    return json.loads(p.stdout)


def fnum(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def frac(s):
    try:
        a, b = s.split("/")
        return float(a) / float(b) if float(b) else None
    except (ValueError, AttributeError):
        return None


def packet_pts(path, stream):
    p = run(
        ["ffprobe", "-v", "error", "-select_streams", stream, "-show_entries", "packet=pts_time", "-of", "csv=p=0", str(path)]
    )
    return sorted(v for v in (fnum(x.strip().rstrip(",")) for x in p.stdout.splitlines()) if v is not None)


def pts_gaps(pts, factor=1.5, min_extra=0.0):
    """Return (gaps, duplicates, median_delta)."""
    if len(pts) < 3:
        return [], [], None
    deltas = [b - a for a, b in zip(pts, pts[1:])]
    med = statistics.median(d for d in deltas if d > 1e-6) if any(d > 1e-6 for d in deltas) else None
    gaps, dups = [], []
    for a, b in zip(pts, pts[1:]):
        d = b - a
        if d <= 1e-6:
            dups.append({"pts": round(a, 6)})
        elif med and d > factor * med and d - med >= min_extra:
            gaps.append({"start": round(a, 6), "duration": round(d - med, 6), "delta": round(d, 6)})
    return gaps, dups, med


def crop_filter(spec, width, height):
    if not spec:
        return None
    parts = spec.split(":")
    if len(parts) != 4:
        sys.exit("error: --crop needs W:H:X:Y")
    try:
        vals = [float(x) for x in parts]
    except ValueError:
        sys.exit("error: --crop values must be numbers")
    if any("." in x for x in parts):
        w, h, x, y = vals[0] * width, vals[1] * height, vals[2] * width, vals[3] * height
    else:
        w, h, x, y = vals
    w, h = max(2, int(w) // 2 * 2), max(2, int(h) // 2 * 2)
    x, y = int(x), int(y)
    if x + w > width or y + h > height:
        sys.exit(f"error: crop {w}x{h}+{x}+{y} exceeds the frame {width}x{height}")
    return f"crop={w}:{h}:{x}:{y}"


def freezedetect(path, noise, dur, crop):
    vf = ([crop] if crop else []) + [f"freezedetect=n={noise}dB:d={dur}"]
    p = run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-map", "0:v:0", "-vf", ",".join(vf), "-an", "-f", "null", "-"])
    out, start = [], None
    for line in p.stderr.splitlines():
        m = re.search(r"freeze_start: ([\d.]+)", line)
        if m:
            start = float(m.group(1))
            continue
        m = re.search(r"freeze_duration: ([\d.]+)", line)
        if m and start is not None:
            out.append({"start": round(start, 6), "duration": round(float(m.group(1)), 6)})
            start = None
    # encoder noise can split one freeze in two touching runs: merge them
    merged = []
    for f in out:
        if merged and f["start"] - (merged[-1]["start"] + merged[-1]["duration"]) <= 0.05:
            merged[-1]["duration"] = round(f["start"] + f["duration"] - merged[-1]["start"], 6)
        else:
            merged.append(f)
    return merged, start  # start not None: freeze open at EOF


def silencedetect(path, noise, dur):
    p = run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-map", "0:a:0", "-af", f"silencedetect=n={noise}dB:d={dur}", "-vn", "-f", "null", "-"]
    )
    out, start = [], None
    for line in p.stderr.splitlines():
        m = re.search(r"silence_start: ([\d.]+)", line)
        if m:
            start = float(m.group(1))
            continue
        m = re.search(r"silence_end: ([\d.]+) \| silence_duration: ([\d.]+)", line)
        if m:
            s = float(m.group(1)) - float(m.group(2))
            out.append({"start": round(s, 6), "duration": round(float(m.group(2)), 6)})
            start = None
    return out, start


def analyze(path, a):
    info = probe(path)
    vs = next((s for s in info["streams"] if s["codec_type"] == "video"), None)
    au = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)
    res = {"file": str(path), "duration": fnum(info["format"].get("duration"))}
    if vs:
        w, h = vs["width"], vs["height"]
        crop = crop_filter(a.crop, w, h)
        vpts = packet_pts(path, "v:0")
        gaps, dups, med = pts_gaps(vpts)
        freezes, open_start = freezedetect(path, a.noise, a.min_duration, crop)
        if open_start is not None:
            end = vpts[-1] + (med or 0) if vpts else res["duration"]
            freezes.append({"start": round(open_start, 6), "duration": round(max(0.0, end - open_start), 6), "open_at_end": True})
        nominal = frac(vs.get("r_frame_rate"))
        res["video"] = {
            "size": f"{w}x{h}",
            "codec": vs.get("codec_name"),
            "crop": crop,
            "frames": len(vpts),
            "nominal_fps": nominal,
            "measured_fps": (1 / med) if med else None,
            "freezes": freezes,
            "timeline_gaps": gaps,
            "duplicate_pts": dups,
        }
    if au:
        apts = packet_pts(path, "a:0")
        gaps, dups, med = pts_gaps(apts, 1.5, 0.02)
        sil, open_start = silencedetect(path, a.silence_noise, a.silence_duration)
        if open_start is not None:
            sil.append({"start": round(open_start, 6), "duration": round(max(0.0, (res["duration"] or open_start) - open_start), 6), "open_at_end": True})
        res["audio"] = {"codec": au.get("codec_name"), "packets": len(apts), "silence": sil, "timeline_gaps": gaps}
    return res


def report(res, max_freeze):
    print(f"file: {res['file']}")
    print(f"duration: {res['duration']:.3f} s" if res["duration"] else "duration: ?")
    fail = False
    v = res.get("video")
    if v:
        print(f"video: {v['codec']} {v['size']}, {v['frames']} frames, nominal {v['nominal_fps']:.3f} fps"
              + (f", measured {v['measured_fps']:.3f} fps" if v["measured_fps"] else "")
              + (f", crop {v['crop']}" if v["crop"] else ""))
        print(f"  freezes: {len(v['freezes'])}")
        for f in v["freezes"]:
            print(f"    start {f['start']:.3f} s  duration {f['duration']:.3f} s" + ("  (runs to end)" if f.get("open_at_end") else ""))
        print(f"  video timeline gaps (>1.5 frame intervals): {len(v['timeline_gaps'])}")
        for g in v["timeline_gaps"]:
            print(f"    at {g['start']:.3f} s  missing {g['duration']:.3f} s")
        print(f"  duplicate pts: {len(v['duplicate_pts'])}")
        if max_freeze is not None:
            fail |= any(f["duration"] > max_freeze for f in v["freezes"]) or any(g["duration"] > max_freeze for g in v["timeline_gaps"])
    au = res.get("audio")
    if au:
        print(f"audio: {au['codec']}, {au['packets']} packets")
        print(f"  digital silence runs: {len(au['silence'])}")
        for s in au["silence"]:
            print(f"    start {s['start']:.3f} s  duration {s['duration']:.3f} s")
        print(f"  audio timeline gaps: {len(au['timeline_gaps'])}")
        for g in au["timeline_gaps"]:
            print(f"    at {g['start']:.3f} s  missing {g['duration']:.3f} s")
    if max_freeze is not None:
        print(f"{'FAIL' if fail else 'PASS'} (max freeze {max_freeze} s)")


def self_test(workdir):
    d = Path(workdir) if workdir else Path(tempfile.mkdtemp(prefix="freezes-selftest-"))
    d.mkdir(parents=True, exist_ok=True)
    clip = d / "test.mkv"
    # 4 s at 30 fps: frames 45..59 (1.5-2.0 s) frozen; sine silent 1.0-1.3 s.
    run([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30:d=4",
        "-f", "lavfi", "-i", "sine=f=440:r=48000:d=4",
        "-filter_complex",
        "[0:v]split[a][b];[a][b]freezeframes=first=45:last=59:replace=44[v];"
        "[1:a]volume=enable='between(t,1,1.3)':volume=0[au]",
        "-map", "[v]", "-map", "[au]",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", str(clip),
    ])
    ns = argparse.Namespace(crop=None, noise=-60, min_duration=0.1, silence_noise=-80, silence_duration=0.05)
    res = analyze(clip, ns)
    report(res, None)
    errs = []
    fz = res["video"]["freezes"]
    if len(fz) != 1:
        errs.append(f"expected 1 freeze, got {len(fz)}")
    elif not (1.35 <= fz[0]["start"] <= 1.6 and 0.4 <= fz[0]["duration"] <= 0.65):
        errs.append(f"freeze off: {fz[0]}")
    sil = res["audio"]["silence"]
    if len(sil) != 1:
        errs.append(f"expected 1 silence run, got {len(sil)}")
    elif not (0.95 <= sil[0]["start"] <= 1.05 and 0.25 <= sil[0]["duration"] <= 0.35):
        errs.append(f"silence off: {sil[0]}")
    for k, items in (("video gaps", res["video"]["timeline_gaps"]), ("video dup pts", res["video"]["duplicate_pts"]), ("audio gaps", res["audio"]["timeline_gaps"])):
        if items:
            errs.append(f"unexpected {k}: {items}")
    # a clip with a real timeline gap in the video: drop frames 45..59 instead
    gapclip = d / "gap.mkv"
    run([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30:d=4",
        "-vf", "select='not(between(n,45,59))'",
        "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(gapclip),
    ])
    g = analyze(gapclip, ns)["video"]["timeline_gaps"]
    print(f"gap clip: video timeline gaps {g}")
    if len(g) != 1 or not (0.4 <= g[0]["duration"] <= 0.6):
        errs.append(f"timeline gap not found as expected: {g}")
    if errs:
        print("SELF-TEST FAIL")
        for e in errs:
            print("  -", e)
        sys.exit(1)
    print("SELF-TEST PASS")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("file", nargs="?")
    ap.add_argument("--crop", help="W:H:X:Y in pixels, or fractions of the frame (e.g. 0.28:0.6:0.15:0)")
    ap.add_argument("--noise", type=float, default=-60, help="freezedetect noise in dB (default -60)")
    ap.add_argument("--min-duration", type=float, default=0.1, help="freezedetect minimum duration in s (default 0.1)")
    ap.add_argument("--silence-noise", type=float, default=-80, help="silencedetect noise in dB (default -80)")
    ap.add_argument("--silence-duration", type=float, default=0.05, help="silencedetect minimum duration in s (default 0.05)")
    ap.add_argument("--json", metavar="OUT", help="write the result as JSON")
    ap.add_argument("--max-freeze-s", type=float, help="print PASS/FAIL against this longest allowed freeze/gap")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--workdir")
    a = ap.parse_args()
    if a.self_test:
        self_test(a.workdir)
        return
    if not a.file:
        ap.error("a recording file is required")
    if not Path(a.file).is_file():
        sys.exit(f"error: no such file: {a.file}")
    res = analyze(a.file, a)
    report(res, a.max_freeze_s)
    if a.json:
        Path(a.json).write_text(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
