#!/usr/bin/env python3
"""Finds crackling, distortion and dropouts in a recording of a steady 440 Hz tone (SWIRL-162).

  python3 -I scripts/av-sync/tone-check.py <label> <t0 epoch seconds> <media file> [audio stream index]

Per 100 ms window: the level of the whole signal and of what is left after
removing the 440 Hz tone (two band-reject filters and a 60 Hz high-pass, by
ffmpeg). Prints the tone level, how far below it the residue normally is
(about 60 dB for a clean AAC tone) and the intervals where the tone drops
or the residue is far above normal. Times are clock times: t0 + position in
the file (0 for plain positions). A residue median close to the tone means
the whole file is distorted.

Source: any feed with a steady tone, e.g. the fake phone with
`--audio <440 Hz ADTS file>`; files: the ingest's `feed0.aac`, a TS copied
from the SRT output, one audio track of an OBS recording. Needs ffmpeg.
"""
import re
import statistics
import subprocess
import sys
import time

label, t0, path = sys.argv[1], float(sys.argv[2]), sys.argv[3]
idx = sys.argv[4] if len(sys.argv) > 4 else "0"


def levels(extra):
    af = (f"pan=mono|c0=c0,{extra}asetnsamples=4800,astats=metadata=1:reset=1,"
          "ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-")
    out = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-i", path,
                          "-map", f"0:a:{idx}", "-af", af, "-f", "null", "-"],
                         capture_output=True, text=True).stdout
    res = []
    t = None
    for line in out.splitlines():
        m = re.search(r"pts_time:([\d.]+)", line)
        if m:
            t = float(m.group(1))
            continue
        m = re.search(r"RMS_level=(\S+)", line)
        if m and t is not None:
            v = m.group(1)
            res.append((t, -150.0 if v in ("-inf", "nan") else float(v)))
    return res


def clock(t):
    x = round(t0 + t, 1)
    return time.strftime("%H:%M:%S", time.localtime(int(x))) + ".%d" % round((x - int(x)) * 10)


total = levels("")
notch = "bandreject=f=440:width_type=h:w=120,bandreject=f=440:width_type=h:w=120,highpass=f=60,"
resid = dict(levels(notch))
if not total:
    print(f"{label}: no audio decoded")
    sys.exit(0)
tone = statistics.median(v for _, v in total)
rvals = [resid.get(t, -150.0) for t, _ in total]
rmed = statistics.median(rvals)
first = total[0][0]
print(f"{label}: {total[-1][0] - first:.1f} s, starts {clock(0)}, tone {tone:.1f} dBFS, "
      f"residue median {rmed - tone:.0f} dB below tone")
events = []
for (t, v) in total:
    r = resid.get(t, -150.0)
    if v < tone - 6:
        kind = "DROP"  # tone much lower or silent
    elif v > tone + 3:
        kind = "LOUD"  # louder than the tone
    elif r > max(rmed + 15, tone - 35):
        kind = "NOISE"  # residue far above normal
    else:
        continue
    events.append((t - first, kind, v, r))
iv = []
for t, kind, v, r in events:
    if iv and t - iv[-1][1] <= 0.35:
        iv[-1][1] = t
        iv[-1][2].add(kind)
        iv[-1][3] = max(iv[-1][3], r)
    else:
        iv.append([t, t, {kind}, r])
for a, b, kinds, r in iv:
    print(f"   {clock(a)} .. {clock(b + 0.1)}  {b - a + 0.1:5.1f} s  {'+'.join(sorted(kinds)):10s} "
          f"worst residue {r - tone:+.0f} dB vs tone")
if not iv:
    print("   clean: no drop, no noise")
