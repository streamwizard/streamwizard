#!/usr/bin/env python3
"""Glass-to-glass latency of the StreamWizard plugin source (SWIRL-101),
measured from one OBS recording, compared with the latency the plugin logs.

Setup (SWIRL-21 method, scripts/obs-plugin/windows-latency-test.sh builds it):
the phone films the sync video (make-sync-video.sh, best with --code)
playing full screen on a monitor. The OBS scene shows the plugin source
(the phone feed) in one region and a Display Capture of that same monitor in
another region that does not overlap it. A flash shows up first in the
display region and, one glass-to-glass latency later, in the phone region:

    latency of a flash = onset in the phone region - onset in the display region

Whole seconds: one flash per second is ambiguous mod 1 s. The fractional
part comes from all flash pairs; the whole seconds come from, in this order:
  1. the flash code (make-sync-video.sh --code: 2-frame flash = 0, 6-frame
     flash = 1, a 127 s m-sequence): the lag at which the two regions' codes
     agree (100 % at the right lag, ~50 % at any other);
  2. the start of playback: the first flash in each region after >= 2.5 s
     without one (start the video after the recording started);
  3. --lag-hint-ms (e.g. the plugin's own number): NOT independent, flagged.
Otherwise the result says "whole seconds unknown" and gives the fraction.

Usage (stdlib + ffmpeg/ffprobe; run with python3 -I):
  glass-to-glass.py REC.mkv [--obs-log obs.log] [--source NAME]
        [--phone-crop W:H:X:Y] [--display-crop W:H:X:Y] [--phone-only]
        [--phone-fps 30] [--max-lag-s 10] [--lag-hint-ms MS] [--tolerance-ms 33]
        [--json OUT] [--pairs-csv OUT]
  glass-to-glass.py --log-only obs.log [--source NAME]
  glass-to-glass.py --self-test [--workdir DIR]

  --phone-crop    the plugin source's region (default: the left half)
  --display-crop  the display capture's region (default: the right half)
  --phone-only    fake-phone mode: no glass path; only the phone region's
                  flashes (count, cadence) and the plugin's logged latency
  --obs-log       the portable OBS log of the same run: the plugin's latency
                  from the `source '<name>': live, ...` lines logged between
                  "==== Recording Start" and "==== Recording Stop" (the
                  pattern is PLUGIN_LATENCY_PATTERN below), compared with the
                  measurement: PASS when |measured - reported| (medians)
                  <= --tolerance-ms (default 33 ms, one frame at 30 fps)

Detection: analyze.py's flash onsets (mean luma per frame of the region; a
partly lit frame moves the onset into that frame by its unlit fraction, so
a camera whose exposure overlaps the flash start gives a sub-frame onset).
The flash length (frames at or above half brightness) gives the code bit.
Pairs whose bits differ (coded video) or whose latency is > 100 ms from the
median are rejected and counted; flashes without a partner inside the span
both regions cover are counted as unpaired; those outside it as edge.

Error sources (printed with every result). The plugin number is capture
timestamp (phone sensor) -> OBS presentation. The glass-to-glass number also
includes:
  + the monitor's output lag: Display Capture grabs the desktop frame when it
    is composed, before the panel shows it (scan-out, processing, pixel
    response: a few ms to tens of ms; HDR/4K TVs more)
  + the camera's exposure/readout relative to its sensor timestamp (Android
    SENSOR_TIMESTAMP is the start of exposure; rolling shutter readout adds
    up to ~1 frame from top to bottom)
  - the display capture's own wait: OBS grabs the desktop at its next render
    tick, on average half a recorded frame after composition (16.7 ms at 30
    fps, 8.3 ms at 60 fps); this makes the measurement shorter
  +/- the resolution: one recorded frame per onset (the mean over many
    flashes is finer, because the phone's frame phase walks against the 1 s
    flash period)
A constant gap between the two numbers of about monitor lag + camera offset
- half a frame is expected; a varying gap is not. A cheap way to estimate
the monitor + camera constant: film the monitor with a second camera at
high frame rate (a phone's slow-motion mode) together with the S24's own
preview, or measure the monitor's lag with a photodiode/lag tester; not
built here.
"""

import argparse
import bisect
import csv
import importlib.util
import json
import math
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))

# --------------------------------------------------------------------------
# The plugin's latency in the OBS log (SWIRL-101). The plugin logs one line per
# source every 10 s while frames arrive:
#   HH:MM:SS.mmm: [streamwizard-live] source '<name>': live, ..., latency 2412.3 ms, ...
# PLUGIN_LATENCY_PATTERN is searched in the part after "live, "; the first
# match counts. Only this function and these constants know the format.

OBS_LOG_TIME_RE = re.compile(r"^(\d{2}):(\d{2}):(\d{2})\.(\d{3}): ")
PLUGIN_LIVE_LINE_RE = re.compile(
    r"^\d{2}:\d{2}:\d{2}\.\d{3}: \[streamwizard-live\] source '(?P<name>.*?)': live, (?P<rest>.*)$")
PLUGIN_LATENCY_PATTERN = r"(?<![\w-])latency[ =:]*(?P<ms>-?\d+(?:\.\d+)?) ?ms\b"
PLUGIN_LOG_INTERVAL_S = 10.0
REC_START_MARK = "==== Recording Start"
REC_STOP_MARK = "==== Recording Stop"


def plugin_reported_latency(log_text, source=None, span=None):
    """The plugin's logged latency from an OBS log.

    source: the source name (None: the only plugin source that logs `live`).
    span: (from_s, to_s) on the recording's timeline (0 = "Recording Start"),
    or None for the whole recording. A 10 s line counts when its interval
    [t - 10 s, t] overlaps the span by at least half of 10 s (of the span
    when it is shorter).
    Returns {"source", "lines", "values_ms": [...], "without_latency",
    "recording_found", "error"?}."""
    latency_re = re.compile(PLUGIN_LATENCY_PATTERN)
    day = 0
    last = None
    rec_start = rec_stop = None
    lines = []  # (t_s, name, rest)
    for raw in log_text.splitlines():
        line = raw.rstrip("\r")
        m = OBS_LOG_TIME_RE.match(line)
        if not m:
            continue
        t = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) + int(m.group(4)) / 1000
        if last is not None and t + day < last - 12 * 3600:
            day += 86400  # past midnight
        t += day
        last = t
        body = line[m.end():]
        if body.startswith(REC_START_MARK):
            if rec_start is None:
                rec_start = t
            continue
        if body.startswith(REC_STOP_MARK):
            if rec_start is not None and rec_stop is None:
                rec_stop = t
            continue
        lm = PLUGIN_LIVE_LINE_RE.match(line)
        if lm:
            lines.append((t, lm.group("name"), lm.group("rest")))
    out = {"source": source, "lines": 0, "values_ms": [], "without_latency": 0,
           "recording_found": rec_start is not None}
    names = sorted({n for _, n, _ in lines})
    if source is None:
        if len(names) != 1:
            out["error"] = f"{len(names)} plugin sources log 'live' ({', '.join(names) or 'none'}); pass --source"
            return out
        source = names[0]
        out["source"] = source
    if rec_start is None:
        out["error"] = "no '==== Recording Start' in the OBS log"
        return out
    if rec_stop is None:
        rec_stop = last if last is not None else rec_start
    lo, hi = (rec_start, rec_stop) if span is None else (rec_start + span[0], rec_start + span[1])
    hi = min(hi, rec_stop)
    need = min(PLUGIN_LOG_INTERVAL_S, max(0.0, hi - lo)) / 2
    for t, name, rest in lines:
        if name != source:
            continue
        overlap = min(t, hi) - max(t - PLUGIN_LOG_INTERVAL_S, lo)
        if overlap <= 0 or overlap < need:
            continue
        out["lines"] += 1
        lm = latency_re.search(rest)
        if lm:
            out["values_ms"].append(float(lm.group("ms")))
        else:
            out["without_latency"] += 1
    return out


# --------------------------------------------------------------------------
# Flash detection (analyze.py's)

def load_analyze():
    sys.dont_write_bytecode = True  # no __pycache__ next to the scripts
    spec = importlib.util.spec_from_file_location("swl_av_sync_analyze", os.path.join(HERE, "analyze.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


A = load_analyze()
PAIR_WINDOW_S = 0.25  # a phone onset belongs to a display onset + lag within this
OUTLIER_S = 0.100  # rejected when this far from the median latency
QUIET_S = 2.5  # no flash for this long before the start of playback
MIN_CODE_GAP_S = 0.060  # short and long flashes must differ by this much


def probe_video(path):
    p = A.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
               "stream=width,height,avg_frame_rate", "-of", "default=nw=1", path],
              stdout=subprocess.PIPE, text=True)
    info = dict(l.split("=", 1) for l in p.stdout.split() if "=" in l)
    num, _, den = info.get("avg_frame_rate", "0/1").partition("/")
    fps = float(num) / float(den or 1) if float(den or 1) else 0.0
    return int(info["width"]), int(info["height"]), fps


def video_onsets(frames, dt=None):
    """analyze.py's video_onsets with the frame interval as a parameter: a
    partly lit frame moves the onset by its unlit fraction of `dt`, the
    exposure (frame interval) of the PICTURE. In a 60 fps recording of a 30
    fps phone feed every picture shows on two ticks, so the phone region
    needs dt = 1/30 s, not the recording's 1/60 s. dt=None: analyze.py as is
    (the recording's median frame interval)."""
    if dt is None:
        return A.video_onsets(frames)
    if len(frames) < 3:
        return []
    ts = [f[1] for f in frames]
    lum = [f[2] for f in frames]
    lo, hi = A.percentile(lum, 0.05), A.percentile(lum, 0.995)
    if hi - lo < 20:
        return []
    rise = lo + 0.5 * (hi - lo)
    onsets = []
    last = -1e9
    for i in range(len(frames)):
        if lum[i] >= rise and (i == 0 or lum[i - 1] < rise) and ts[i] - last > 0.5:
            before = [lum[j] for j in range(max(0, i - 8), max(0, i - 2))] or [lo]
            black = statistics.median(before)
            white = max(lum[i:i + 3])
            span = white - black
            if span < 10:
                continue
            k = i
            while k > 0 and (lum[k - 1] - black) / span >= 0.10:
                k -= 1
            frac = min(1.0, max(0.0, (lum[k] - black) / span))
            onsets.append(ts[k] + (1.0 - frac) * dt if frac < 0.9 else ts[k])
            last = ts[i]
    return onsets


def flashes(frames, dt=None):
    """[(onset s, length s)] from [(index, t, luma)]: the onsets (see
    video_onsets), and per onset the time from the first frame at or above
    half brightness to the first one below it again."""
    onsets = video_onsets(frames, dt)
    ts = [f[1] for f in frames]
    lum = [f[2] for f in frames]
    lo = A.percentile(lum, 0.05)
    out = []
    for o in onsets:
        k = max(0, bisect.bisect_right(ts, o + 1e-6) - 1)
        before = [lum[j] for j in range(max(0, k - 8), max(0, k - 1))] or [lo]
        black = statistics.median(before)
        white = max(lum[k:k + 8])
        mid = black + 0.5 * (white - black)
        r = k
        while r < len(lum) and lum[r] < mid:
            r += 1
        f = r
        while f < len(lum) and lum[f] >= mid:
            f += 1
        if f >= len(lum):
            continue  # cut off by the end of the recording
        out.append((o, ts[f] - ts[r]))
    return out


def code_bits(lengths):
    """Bits (0 short, 1 long) when the lengths form two groups at least
    MIN_CODE_GAP_S apart with >= 10 % each, else None."""
    n = len(lengths)
    if n < 10:
        return None, None
    s = sorted(lengths)
    best = None
    for i in range(n - 1):
        lower, upper = i + 1, n - i - 1
        if min(lower, upper) < max(3, 0.1 * n):
            continue
        g = s[i + 1] - s[i]
        if best is None or g > best[0]:
            best = (g, (s[i] + s[i + 1]) / 2)
    if best is None or best[0] < MIN_CODE_GAP_S:
        return None, None
    thr = best[1]
    return [1 if w > thr else 0 for w in lengths], thr


def circular_fraction(deltas):
    """Mean of x mod 1 on the circle, in [0, 1)."""
    if not deltas:
        return None
    sx = sum(math.cos(2 * math.pi * d) for d in deltas)
    sy = sum(math.sin(2 * math.pi * d) for d in deltas)
    if math.hypot(sx, sy) < 1e-9:
        return None
    return (math.atan2(sy, sx) / (2 * math.pi)) % 1.0


def match(disp, phone, lag):
    """{display index: phone index} for the phone onset nearest to d + lag, within PAIR_WINDOW_S."""
    pt = [p[0] for p in phone]
    out = {}
    used = set()
    for i, d in enumerate(disp):
        want = d[0] + lag
        j = bisect.bisect_left(pt, want)
        best = None
        for k in (j - 1, j):
            if 0 <= k < len(pt) and abs(pt[k] - want) <= PAIR_WINDOW_S and k not in used:
                if best is None or abs(pt[k] - want) < abs(pt[best] - want):
                    best = k
        if best is not None:
            out[i] = best
            used.add(best)
    return out


def playback_start(fl, first_frame_t):
    """Onset of the first flash after >= QUIET_S of none (recording started before playback)."""
    for i, (o, _) in enumerate(fl):
        quiet_from = fl[i - 1][0] if i else first_frame_t
        if o - quiet_from >= QUIET_S:
            return o
    return None


def resolve_seconds(disp, phone, dbits, pbits, frac, max_lag_s, hint_s, d_start, p_start):
    """(n whole seconds or None, method, details)."""
    details = {}
    cands = [n for n in range(0, int(math.ceil(max_lag_s)) + 1) if n + frac <= max_lag_s + PAIR_WINDOW_S]
    if dbits is not None and pbits is not None:
        scores = []
        for n in cands:
            m = match(disp, phone, n + frac)
            if len(m) >= 8:
                agree = sum(1 for i, j in m.items() if dbits[i] == pbits[j])
                scores.append((agree / len(m), len(m), n))
        scores.sort(reverse=True)
        details["code_scores"] = [{"n": n, "agreement": round(s, 3), "pairs": c} for s, c, n in scores]
        if scores:
            best = scores[0]
            second = scores[1][0] if len(scores) > 1 else 0.0
            if best[0] >= 0.85 and best[0] - second >= 0.2:
                details["code_agreement"] = round(best[0], 3)
                details["code_next_best"] = round(second, 3)
                return best[2], "flash code", details
            details["code_note"] = (f"code inconclusive: best agreement {best[0]:.0%} at {best[2]} s, "
                                    f"next {second:.0%}")
    if d_start is not None and p_start is not None:
        n = round(p_start - d_start - frac)
        if abs(p_start - d_start - (n + frac)) <= 0.1 and n in cands:
            details["playback_start_s"] = {"display": round(d_start, 3), "phone": round(p_start, 3)}
            return n, "start of playback", details
        details["playback_note"] = (f"start of playback at {d_start:.2f} s (display) and {p_start:.2f} s (phone) "
                                    f"does not fit the fraction {frac * 1000:.0f} ms")
    if hint_s is not None:
        n = round(hint_s - frac)
        if n in cands:
            return n, "lag hint (NOT independent)", details
    return None, "unknown", details


def summarize(values_ms, xs_s):
    if not values_ms:
        return {"count": 0}
    s = {
        "count": len(values_ms),
        "mean_ms": round(statistics.fmean(values_ms), 2),
        "median_ms": round(statistics.median(values_ms), 2),
        "stdev_ms": round(statistics.pstdev(values_ms), 2),
        "min_ms": round(min(values_ms), 2),
        "max_ms": round(max(values_ms), 2),
    }
    if len(values_ms) >= 3:
        slope, _ = A.linear_fit([x - xs_s[0] for x in xs_s], values_ms)
        s["drift_ms_per_10min"] = round(slope * 600, 2)
    return s


def measure(rec, phone_crop, display_crop, max_lag_s, hint_ms, phone_only, phone_fps=30.0):
    w, h, fps = probe_video(rec)
    res = {"input": rec, "width": w, "height": h, "fps": round(fps, 3), "phone_fps": phone_fps,
           "frame_ms": round(1000 / fps, 2) if fps else None,
           "phone_crop": ":".join(map(str, phone_crop)),
           "display_crop": None if phone_only else ":".join(map(str, display_crop))}
    pframes, _ = A.video_lumas(rec, phone_crop, "off")
    pfl = flashes(pframes, 1.0 / phone_fps if phone_fps else None)
    pbits, pthr = code_bits([l for _, l in pfl])
    gaps = [b[0] - a[0] for a, b in zip(pfl, pfl[1:])]
    res["phone"] = {"flashes": len(pfl), "coded": pbits is not None,
                    "code_threshold_ms": round(pthr * 1000, 1) if pthr else None,
                    "flash_gaps_not_1s": sum(1 for g in gaps if abs(g - 1.0) > 0.040),
                    "flash_gap_max_s": round(max(gaps), 3) if gaps else None}
    if phone_only:
        return res, pfl, None, None
    dframes, _ = A.video_lumas(rec, display_crop, "off")
    dfl = flashes(dframes)
    dbits, dthr = code_bits([l for _, l in dfl])
    res["display"] = {"flashes": len(dfl), "coded": dbits is not None,
                      "code_threshold_ms": round(dthr * 1000, 1) if dthr else None}
    if len(dfl) < 3 or len(pfl) < 3:
        res["error"] = f"too few flashes: display {len(dfl)}, phone {len(pfl)}"
        return res, pfl, dfl, None
    pt = [p[0] for p in pfl]
    deltas = []
    for d, _ in dfl:
        j = bisect.bisect_left(pt, d)
        k = j
        while k < len(pt) and pt[k] - d <= max_lag_s + PAIR_WINDOW_S:
            deltas.append(pt[k] - d)
            k += 1
    frac = circular_fraction(deltas)
    if frac is None:
        res["error"] = "no consistent fraction of a second between the regions"
        return res, pfl, dfl, None
    d_start = playback_start(dfl, dframes[0][1])
    p_start = playback_start(pfl, pframes[0][1])
    n, method, details = resolve_seconds(dfl, pfl, dbits, pbits, frac, max_lag_s,
                                         None if hint_ms is None else hint_ms / 1000, d_start, p_start)
    res["whole_seconds"] = {"n": n, "method": method, **details}
    res["fraction_ms"] = round(frac * 1000, 1)
    if n is None:
        res["error"] = (f"whole seconds unknown: latency = N s + {frac * 1000:.0f} ms (use make-sync-video.sh "
                        f"--code, start playback after the recording, or --lag-hint-ms)")
        return res, pfl, dfl, None
    # Refine the lag: median of the matches at n + frac, then match again around it.
    lag = n + frac
    m = match(dfl, pfl, lag)
    if m:
        lag = statistics.median(pfl[j][0] - dfl[i][0] for i, j in m.items())
        m = match(dfl, pfl, lag)
    rows = []
    for i, j in sorted(m.items()):
        lat = pfl[j][0] - dfl[i][0]
        db = dbits[i] if dbits is not None else None
        pb = pbits[j] if pbits is not None else None
        rows.append({"display_onset_s": dfl[i][0], "phone_onset_s": pfl[j][0], "latency_ms": lat * 1000,
                     "bit_display": db, "bit_phone": pb, "status": "ok"})
    for r in rows:
        if r["bit_display"] is not None and r["bit_phone"] is not None and r["bit_display"] != r["bit_phone"]:
            r["status"] = "rejected: code mismatch"
    ok = [r["latency_ms"] for r in rows if r["status"] == "ok"]
    med = statistics.median(ok) if ok else None
    for r in rows:
        if r["status"] == "ok" and abs(r["latency_ms"] - med) > OUTLIER_S * 1000:
            r["status"] = "rejected: > 100 ms from the median"
    # Unpaired inside the span both regions cover; outside it is edge.
    span_lo = max(dfl[0][0], pfl[0][0] - lag) - 0.5
    span_hi = min(dfl[-1][0], pfl[-1][0] - lag) + 0.5
    paired_d, paired_p = set(m.keys()), set(m.values())
    un_d = [dfl[i][0] for i in range(len(dfl)) if i not in paired_d and span_lo <= dfl[i][0] <= span_hi]
    un_p = [pfl[j][0] for j in range(len(pfl)) if j not in paired_p and span_lo <= pfl[j][0] - lag <= span_hi]
    edge = (len(dfl) - len(paired_d) - len(un_d)) + (len(pfl) - len(paired_p) - len(un_p))
    good = [r for r in rows if r["status"] == "ok"]
    res["latency"] = summarize([r["latency_ms"] for r in good], [r["display_onset_s"] for r in good])
    res["rejected"] = {"code_mismatch": sum(1 for r in rows if r["status"] == "rejected: code mismatch"),
                       "outlier": sum(1 for r in rows if r["status"].startswith("rejected: >"))}
    res["unpaired"] = {"display": len(un_d), "phone": len(un_p), "edge": edge,
                       "display_at_s": [round(x, 2) for x in un_d[:20]],
                       "phone_at_s": [round(x, 2) for x in un_p[:20]]}
    if good:
        res["span_s"] = [round(good[0]["display_onset_s"], 2), round(good[-1]["phone_onset_s"], 2)]
    return res, pfl, dfl, rows


def error_sources(frame_ms):
    half = frame_ms / 2 if frame_ms else 16.7
    return [
        "+ monitor output lag (Display Capture grabs the composed frame before the panel shows it)",
        "+ camera exposure/readout relative to the sensor timestamp (start of exposure; rolling shutter "
        "up to ~1 frame top to bottom)",
        f"- display capture waits for the next OBS tick: on average {half:.1f} ms (half a recorded frame) "
        "after composition, which makes the measurement shorter",
        f"+/- one recorded frame ({frame_ms:.1f} ms) per onset; the mean over many flashes is finer",
    ]


def report(res, rows, log_info, tolerance_ms, phone_only):
    tag = "[g2g]"
    mode = ("fake-phone (no glass path: glass-to-glass NOT measured; phone region and the plugin's "
            "logged latency only)" if phone_only else "phone (glass-to-glass: display capture vs plugin source)")
    print(f"\n{tag} mode: {mode}")
    print(f"{tag} recording {res['input']}: {res['width']}x{res['height']} {res['fps']:.3f} fps "
          f"(one frame = {res['frame_ms']} ms)")
    p = res["phone"]
    print(f"  phone region   {res['phone_crop']:>16}: {p['flashes']} flashes, {'coded' if p['coded'] else 'not coded'}, "
          f"gaps not 1 s: {p['flash_gaps_not_1s']}, largest gap {p['flash_gap_max_s']} s")
    if not phone_only:
        d = res.get("display", {})
        print(f"  display region {res['display_crop']:>16}: {d.get('flashes')} flashes, "
              f"{'coded' if d.get('coded') else 'not coded'}")
    ws = res.get("whole_seconds")
    if ws:
        line = f"  whole seconds: {ws['n'] if ws['n'] is not None else '?'} by {ws['method']}"
        if "code_agreement" in ws:
            line += f" (code agreement {ws['code_agreement']:.0%}, next best lag {ws['code_next_best']:.0%})"
        print(line)
        for k in ("code_note", "playback_note"):
            if k in ws:
                print(f"    {ws[k]}")
    verdict = None
    lat = res.get("latency")
    if lat and lat.get("count"):
        print(f"  glass-to-glass latency (phone onset - display onset), {lat['count']} pairs:")
        print(f"    mean {lat['mean_ms']:.1f} ms  median {lat['median_ms']:.1f}  stdev {lat['stdev_ms']:.1f}  "
              f"min {lat['min_ms']:.1f}  max {lat['max_ms']:.1f}  drift {lat.get('drift_ms_per_10min', 0):+.1f} ms/10 min")
        u, r = res["unpaired"], res["rejected"]
        print(f"    unpaired: display {u['display']}, phone {u['phone']} (edge of the recording: {u['edge']}); "
              f"rejected: code mismatch {r['code_mismatch']}, > 100 ms from the median {r['outlier']}")
    elif "error" in res:
        print(f"  {res['error']}")
    if log_info is not None:
        vals = log_info.get("values_ms", [])
        src = log_info.get("source")
        if "error" in log_info:
            print(f"  plugin latency: {log_info['error']}")
        elif not vals:
            print(f"  plugin latency not in log (source '{src}': {log_info['lines']} live lines in the span, "
                  f"none with PLUGIN_LATENCY_PATTERN)")
        else:
            rep_med = statistics.median(vals)
            rep_mean = statistics.fmean(vals)
            print(f"  plugin reported (OBS log, source '{src}', {len(vals)} of {log_info['lines']} lines): "
                  f"median {rep_med:.1f} ms  mean {rep_mean:.1f}  min {min(vals):.1f}  max {max(vals):.1f}")
            log_info["median_ms"] = round(rep_med, 2)
            log_info["mean_ms"] = round(rep_mean, 2)
            if lat and lat.get("count"):
                dm = lat["median_ms"] - rep_med
                da = lat["mean_ms"] - rep_mean
                verdict = "PASS" if abs(dm) <= tolerance_ms else "FAIL"
                print(f"  measured - reported: median {dm:+.1f} ms, mean {da:+.1f} ms")
                print(f"  {verdict}: |median difference| {abs(dm):.1f} ms {'<=' if verdict == 'PASS' else '>'} "
                      f"{tolerance_ms:g} ms")
                res["difference_ms"] = {"median": round(dm, 2), "mean": round(da, 2)}
    if not phone_only:
        print("  not included in the plugin number (capture timestamp -> OBS presentation), included in the "
              "glass-to-glass number:")
        for e in error_sources(res["frame_ms"]):
            print(f"    {e}")
    res["verdict"] = verdict
    res["plugin_log"] = log_info
    return verdict


def write_pairs(path, rows):
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["display_onset_s", "phone_onset_s", "latency_ms", "bit_display", "bit_phone", "status"])
        for r in rows or []:
            w.writerow([f"{r['display_onset_s']:.6f}", f"{r['phone_onset_s']:.6f}", f"{r['latency_ms']:.3f}",
                        "" if r["bit_display"] is None else r["bit_display"],
                        "" if r["bit_phone"] is None else r["bit_phone"], r["status"]])


# --------------------------------------------------------------------------
# Self-test: synthetic OBS recordings with a known delay

def synth(src, out, delay_s, fps, lead_s=0.0, dur=40):
    """1920x1080 recording at `fps`: right half = src (the display), left half
    = src `delay_s` later, dimmed, noisy, in a 640x360 window (the phone).
    lead_s: both sides black for that long first (the recording starts
    before playback)."""
    lead = f"tpad=start_duration={lead_s}:color=black," if lead_s else ""
    fc = (f"[0:v]{lead}split[a][b];"
          f"[a]fps={fps},scale=960:1080,setsar=1[disp];"
          f"[b]tpad=start_duration={delay_s}:color=black,fps={fps},{PHONE_LOOK}[phone];"
          f"[phone][disp]hstack=inputs=2,format=yuv420p[v]")
    encode(src, out, fc, fps, dur)


PHONE_LOOK = "scale=640:360,eq=contrast=0.7:brightness=-0.05,noise=alls=10:allf=t,pad=960:1080:160:360:color=0x303030,setsar=1"
CAM_SPEED = 1.001  # the display plays 0.1 % slow: the flash phase walks 1 ms/s against the frame grid
CAM_SAMPLES = 300  # samples per second; the camera exposes 10 of them (1/30 s)


def synth_camera(src, out, delay_s, fps, dur=40):
    """Like synth, but with a camera and a display that are not frame-locked:
    the video plays CAM_SPEED slow on a 300 fps timeline; the display region
    is a snapshot of it at each recording tick (like Display Capture); the
    phone region is a 30 fps camera exposing a whole frame interval (box of
    10 samples), `delay_s` later, shown on the recording's ticks."""
    fc = (f"[0:v]settb=1/300000,setpts=PTS*{CAM_SPEED},fps={CAM_SAMPLES}:round=up,split[a][b];"
          f"[a]fps={fps}:round=up,scale=960:1080,setsar=1[disp];"
          f"[b]tmix=frames=10,tpad=start_duration={delay_s}:color=black,fps=30:round=up,fps={fps}:round=up,"
          f"{PHONE_LOOK}[phone];"
          f"[phone][disp]hstack=inputs=2,format=yuv420p[v]")
    encode(src, out, fc, fps, dur)


def camera_truth(k, delay_s, fps):
    """(display onset, phone onset) of flash k in synth_camera: the first white
    sample S, the first display tick at or after S, and S + delay + 30 ms (the
    picture whose exposure starts at the flash: window [t - 9, t + 1) samples)."""
    s = math.ceil(round(30 * k * CAM_SPEED * CAM_SAMPLES / 30, 6)) / CAM_SAMPLES
    return math.ceil(round(s * fps, 6)) / fps, s + delay_s + 9 / CAM_SAMPLES


def encode(src, out, fc, fps, dur):
    A.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-filter_complex", fc,
           "-map", "[v]", "-t", str(dur), "-r", str(fps), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
           "-g", str(fps), out])


SAMPLE_LOG = """\
23:59:50.100: [streamwizard-live] source 'cam': live, 300 video / 470 audio frames, 5000 kbit/s; latency 2401.5 ms
23:59:55.000: ==== Recording Start ===============================================
00:00:00.100: [streamwizard-live] source 'cam': live, 300 video / 470 audio frames; sync: slack min 80.0 ms, latency 2410.0 ms, link srtt 0.7 ms
00:00:00.200: [streamwizard-live] source 'other': live, 300 video / 470 audio frames; latency 999.0 ms
00:00:10.100: [streamwizard-live] source 'cam': live, 300 video / 470 audio frames; latency=2420.5ms
00:00:20.100: [streamwizard-live] source 'cam': live, 300 video / 470 audio frames; link srtt 0.7 ms
00:00:25.000: ==== Recording Stop ================================================
00:00:30.100: [streamwizard-live] source 'cam': live, 300 video / 470 audio frames; latency 5000.0 ms
"""


def self_test(args):
    work = args.workdir or tempfile.mkdtemp(prefix="g2g-selftest-")
    os.makedirs(work, exist_ok=True)
    coded = os.path.join(work, "sync-coded-60s.mp4")
    plain = os.path.join(work, "sync-plain-60s.mp4")
    for path, extra in ((coded, ["--code"]), (plain, [])):
        if not os.path.exists(path):
            A.run(["bash", os.path.join(HERE, "make-sync-video.sh"), *extra, path, "60"],
                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    checks = []

    def case(name, src, delay, fps, want_ms, tol_ms, lead=0.0, hint=None, want_method=None,
             want_none=False, max_stdev=None):
        rec = os.path.join(work, f"{name}.mkv")
        if not os.path.exists(rec):
            synth(src, rec, delay, fps, lead_s=lead)
        w, h, _ = probe_video(rec)
        res, _, _, rows = measure(rec, (w // 2, h, 0, 0), (w // 2, h, w // 2, 0), args.max_lag_s, hint, False)
        lat = res.get("latency", {})
        ws = res.get("whole_seconds", {})
        if want_none:
            ok = ws.get("n") is None and "error" in res
            got = f"unresolved ({res.get('error', '')[:60]}...)"
        else:
            ok = (lat.get("count", 0) >= 30 and abs(lat["median_ms"] - want_ms) <= tol_ms
                  and abs(lat["mean_ms"] - want_ms) <= tol_ms
                  and (want_method is None or ws.get("method") == want_method)
                  and (max_stdev is None or lat["stdev_ms"] <= max_stdev))
            got = (f"median {lat.get('median_ms')} mean {lat.get('mean_ms')} stdev {lat.get('stdev_ms')} ms, "
                   f"{lat.get('count')} pairs, by {ws.get('method')}")
        checks.append((f"{name}: want {'unresolved' if want_none else f'{want_ms:.1f} ms'}", ok, got))

    def camera_case(name, delay, fps):
        """Sub-frame check: each phone onset against its true value, and the
        mean latency against the mean of the true per-flash latencies (which
        include the display snapshot's wait for the next tick)."""
        rec = os.path.join(work, f"{name}.mkv")
        if not os.path.exists(rec):
            synth_camera(coded, rec, delay, fps)
        w, h, _ = probe_video(rec)
        res, pfl, _, rows = measure(rec, (w // 2, h, 0, 0), (w // 2, h, w // 2, 0), args.max_lag_s, None, False)
        errs, want = [], []
        for r in rows or []:
            if r["status"] != "ok":
                continue
            k = round(r["display_onset_s"] / CAM_SPEED)
            if k == 0:
                continue  # tmix has no full window at the start of the stream
            d_true, p_true = camera_truth(k, delay, fps)
            errs.append((r["phone_onset_s"] - p_true) * 1000)
            want.append((p_true - d_true) * 1000)
        lat = res.get("latency", {})
        ok = (len(errs) >= 30 and res.get("whole_seconds", {}).get("method") == "flash code"
              and abs(statistics.fmean(errs)) <= 1.0 and statistics.pstdev(errs) <= 1.5
              and abs(lat["mean_ms"] - statistics.fmean(want)) <= 1.5)
        got = (f"phone onset error mean {statistics.fmean(errs):+.2f} stdev {statistics.pstdev(errs):.2f} ms "
               f"(whole frames only would be ~{1000 / 30 / math.sqrt(12):.1f}); latency mean {lat.get('mean_ms')} "
               f"vs true {statistics.fmean(want):.2f} ms, stdev {lat.get('stdev_ms')}, {lat.get('count')} pairs"
               if errs else f"no pairs: {res.get('error')}")
        checks.append((f"{name}: sub-frame onsets", ok, got))

    # 2.467 s at 30 fps: tpad pads whole frames, 74 frames = 2466.67 ms.
    case("coded-30fps-2467ms", coded, 2.467, 30, 74 / 30 * 1000, 1.5, want_method="flash code", max_stdev=1.0)
    # 60 fps recording: 148 frames = 2466.67 ms.
    case("coded-60fps-2467ms", coded, 2.467, 60, 148 / 60 * 1000, 1.5, want_method="flash code", max_stdev=1.0)
    # A camera not locked to the display or the recording (see synth_camera).
    camera_case("coded-camera-30fps-1300ms", 1.3, 30)
    camera_case("coded-camera-60fps-2467ms", 2.4667, 60)
    # Uncoded video, playback starts 4 s into the recording: 54 frames = 1800 ms.
    case("plain-start-30fps-1800ms", plain, 1.8, 30, 1800.0, 1.5, lead=4.0, want_method="start of playback")
    # Uncoded video, no start: whole seconds unknown, unless hinted.
    case("plain-30fps-2467ms", plain, 2.467, 30, 0, 0, want_none=True)
    case("plain-30fps-2467ms", plain, 2.467, 30, 74 / 30 * 1000, 1.5, hint=2440.0,
         want_method="lag hint (NOT independent)")

    # Log parsing.
    info = plugin_reported_latency(SAMPLE_LOG, "cam")
    checks.append(("log: lines in the recording, past midnight, 'latency=x ms' too",
                   info["values_ms"] == [2410.0, 2420.5] and info["lines"] == 3 and info["without_latency"] == 1,
                   f"{info}"))
    info = plugin_reported_latency(SAMPLE_LOG, None)
    checks.append(("log: two sources without --source is an error", "error" in info, info.get("error")))
    info = plugin_reported_latency(SAMPLE_LOG.replace("latency", "lat"), "cam")
    checks.append(("log: no latency field", info["values_ms"] == [] and info["lines"] == 3, f"{info}"))
    info = plugin_reported_latency(SAMPLE_LOG, "cam", span=(2.0, 25.0))
    checks.append(("log: span selects the 10 s lines that cover it", info["values_ms"] == [2420.5], f"{info}"))
    bits, _ = code_bits([0.067] * 20 + [0.2] * 20 + [0.1])
    checks.append(("code: two groups", bits is not None and sum(bits) == 20, f"{bits and sum(bits)}"))
    bits, _ = code_bits([0.067] * 40 + [0.3])
    checks.append(("code: one outlier is no code", bits is None, f"{bits}"))

    print("\n== self-test")
    for name, ok, got in checks:
        print(f"  {'ok  ' if ok else 'FAIL'} {name}: {got}")
    print(f"  files in {work}")
    return all(ok for _, ok, _ in checks)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input", nargs="?", help="OBS recording (MKV/MP4)")
    ap.add_argument("--phone-crop", metavar="W:H:X:Y", help="plugin source region (default: left half)")
    ap.add_argument("--display-crop", metavar="W:H:X:Y", help="display capture region (default: right half)")
    ap.add_argument("--phone-only", action="store_true", help="fake-phone mode: no display region")
    ap.add_argument("--obs-log", help="the portable OBS log of the same run")
    ap.add_argument("--source", help="plugin source name in the OBS log (default: the only one)")
    ap.add_argument("--log-only", metavar="OBS_LOG", help="only print the plugin's logged latency")
    ap.add_argument("--phone-fps", type=float, default=30.0,
                    help="frame rate of the phone feed: its frame interval is the exposure assumed for the "
                         "sub-frame onset (default 30; also in a 60 fps recording)")
    ap.add_argument("--max-lag-s", type=float, default=10.0, help="largest latency considered (default 10 s)")
    ap.add_argument("--lag-hint-ms", type=float, help="whole seconds from this when nothing else resolves them")
    ap.add_argument("--tolerance-ms", type=float, default=33.0, help="PASS limit for |measured - reported|")
    ap.add_argument("--json", help="write the result as JSON")
    ap.add_argument("--pairs-csv", help="write every flash pair as CSV")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--workdir", help="self-test output folder (default: a new temp folder)")
    args = ap.parse_args()
    A.need("ffmpeg")
    A.need("ffprobe")
    if args.self_test:
        sys.exit(0 if self_test(args) else 1)
    if args.log_only:
        info = plugin_reported_latency(open(args.log_only, encoding="utf-8", errors="replace").read(), args.source)
        vals = info["values_ms"]
        if "error" in info:
            print(f"[g2g] plugin latency: {info['error']}")
        elif not vals:
            print(f"[g2g] plugin latency not in log (source '{info['source']}', {info['lines']} live lines)")
        else:
            print(f"[g2g] plugin reported (source '{info['source']}', {len(vals)} of {info['lines']} lines): "
                  f"median {statistics.median(vals):.1f} ms, mean {statistics.fmean(vals):.1f}, "
                  f"min {min(vals):.1f}, max {max(vals):.1f}")
        sys.exit(0)
    if not args.input:
        ap.error("input required (or --self-test / --log-only)")
    w, h, _ = probe_video(args.input)
    try:
        pc = A.parse_crop(args.phone_crop) if args.phone_crop else (w // 2, h, 0, 0)
        dc = A.parse_crop(args.display_crop) if args.display_crop else (w - w // 2, h, w // 2, 0)
    except ValueError as e:
        ap.error(str(e))
    if args.phone_fps <= 0:
        ap.error("--phone-fps must be > 0")
    res, _, _, rows = measure(args.input, pc, dc, args.max_lag_s, args.lag_hint_ms, args.phone_only, args.phone_fps)
    log_info = None
    if args.obs_log:
        span = tuple(res["span_s"]) if res.get("span_s") else None
        log_info = plugin_reported_latency(open(args.obs_log, encoding="utf-8", errors="replace").read(),
                                           args.source, span)
    verdict = report(res, rows, log_info, args.tolerance_ms, args.phone_only)
    res["mode"] = "fake-phone" if args.phone_only else "phone"
    if args.pairs_csv:
        write_pairs(args.pairs_csv, rows)
    if args.json:
        with open(args.json, "w") as f:
            json.dump(res, f, indent=2)
    measured = (res["phone"]["flashes"] >= 3) if args.phone_only else bool(res.get("latency", {}).get("count"))
    if not measured:
        sys.exit(1)
    sys.exit(3 if verdict == "FAIL" else 0)


if __name__ == "__main__":
    main()
