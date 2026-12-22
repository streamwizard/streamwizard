#!/usr/bin/env python3
"""The plugin's A/V drift without its presentation clock slew (SWIRL-213).

Since SWIRL-102 the plugin's presentation clock follows the ingest clock
(on the test PC: WSL against Windows QPC, 40-60 ppm). The audio follows the
slewed stamps sample by sample; the picture stays on OBS's tick until it
slips a whole one (docs/live/architecture.md, "What it costs: the tick rounding
sweeps"). A short recording therefore shows the ramp of that sawtooth as
A/V drift (about -30 ms per 10 min in 120 s runs), and analyze.py's drift
limit fails on it although nothing is wrong.

This script takes the slew the plugin logged (OBS log, "clock slew N ppm
(M ms)" of the source's status lines, every 10 s), reads it at the time of
every flash/beep pair of the recording, and judges the drift that is left:

  av-sync-slew.py RUN_DIR [--source NAME] [--max-drift 3] [--max-offset-ms 45]

  RUN_DIR/obs.log            the OBS log of the run
  RUN_DIR/recording.env      rec_start_epoch (Unix time of the recording's start)
  RUN_DIR/plugin-pairs.csv   analyze.py --pairs-csv of the plugin half
  RUN_DIR/plugin.json        analyze.py --json; gets clock_slew_*,
                             drift_after_slew_ms_per_10min and a new "pass"

Prints the result lines (the test appends them to plugin-analyze.txt).
Without slew lines, a recording.env or enough pairs it changes nothing and
says so. Status 0 always, except for --self-test (1 on a failed check).

The limit is 3 ms per 10 min, not analyze.py's 2: the log gives the slew
once per 10 s, the pairs are measured in steps of about 1 ms, and a 120 s
fit of those is good to about 2 ms per 10 min. A picture slip inside the
recording (a 33 ms step, once per 33.3 ms / slew rate, ~13 min at 42 ppm)
is not handled here: the drift after the slew then fails, as it should be
looked at.
"""
import argparse
import csv
import datetime
import json
import os
import re
import sys

LINE = re.compile(r"^(\d\d):(\d\d):(\d\d)\.(\d+): \[streamwizard-live\] source '([^']*)': .*"
                  r"clock slew ([-+]?[\d.]+) ppm \(([-+]?[\d.]+) ms\)")


def slew_points(log_lines, source, rec_start_epoch):
    """[(seconds from the recording's start, slew ms, ppm)] of the source's status lines."""
    start = datetime.datetime.fromtimestamp(rec_start_epoch)
    out = []
    for line in log_lines:
        m = LINE.match(line)
        if not m or m.group(5) != source:
            continue
        frac = float("0." + m.group(4))
        t = start.replace(hour=int(m.group(1)), minute=int(m.group(2)), second=int(m.group(3)), microsecond=0)
        dt = (t - start).total_seconds() + frac
        # The log has no date: a line is within half a day of the recording's start.
        if dt < -43200:
            dt += 86400
        elif dt > 43200:
            dt -= 86400
        out.append((dt, float(m.group(7)), float(m.group(6))))
    out.sort()
    return out


def interp(points, t):
    """The slew at t, linear between the logged values; None outside them."""
    if not points or t < points[0][0] or t > points[-1][0]:
        return None
    for (t0, v0, _), (t1, v1, _) in zip(points, points[1:]):
        if t0 <= t <= t1:
            return v0 if t1 == t0 else v0 + (v1 - v0) * (t - t0) / (t1 - t0)
    return points[-1][1]


def slope(xs, ys):
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    den = sum((x - mx) ** 2 for x in xs)
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / den if den else 0.0


def judge(pairs, points, max_drift, max_offset_ms):
    """pairs: [(video_onset_s, offset_ms)]. Returns a dict of results or {"skip": why}."""
    if len(points) < 2:
        return {"skip": "the OBS log has no clock slew lines for the source"}
    used = [(t, off, interp(points, t)) for t, off in pairs]
    used = [(t, off, s) for t, off, s in used if s is not None]
    if len(used) < 30 or len(used) < 0.5 * len(pairs):
        return {"skip": f"only {len(used)} of {len(pairs)} pairs lie between the logged slew values"}
    xs = [t for t, _, _ in used]
    measured = slope(xs, [off for _, off, _ in used]) * 600
    slew = slope(xs, [s for _, _, s in used]) * 600
    left = slope(xs, [off - s for _, off, s in used]) * 600
    worst = max(abs(off) for _, off in pairs)
    inside = [p for p in points if xs[0] - 10 <= p[0] <= xs[-1] + 10]
    return {
        "clock_slew_pairs": len(used),
        "clock_slew_ms": round(used[-1][2] - used[0][2], 2),
        "clock_slew_ppm_end": inside[-1][2] if inside else points[-1][2],
        "drift_measured_ms_per_10min": round(measured, 2),
        "clock_slew_drift_ms_per_10min": round(slew, 2),
        "drift_after_slew_ms_per_10min": round(left, 2),
        "pass": worst <= max_offset_ms and abs(left) <= max_drift,
    }


def run(args):
    def path(name):
        return os.path.join(args.run_dir, name)

    def skip(why):
        print(f"  clock slew: not taken into account ({why})")
        return 0

    for name in ("obs.log", "recording.env", "plugin-pairs.csv"):
        if not os.path.exists(path(name)):
            return skip(f"no {name}")
    env = dict(line.strip().split("=", 1) for line in open(path("recording.env")) if "=" in line)
    try:
        rec_start = float(env["rec_start_epoch"])
    except (KeyError, ValueError):
        return skip("recording.env has no rec_start_epoch")
    with open(path("obs.log"), errors="replace") as f:
        points = slew_points(f, args.source, rec_start)
    pairs = [(float(r["video_onset_s"]), float(r["offset_ms"])) for r in csv.DictReader(open(path("plugin-pairs.csv")))]
    res = judge(pairs, points, args.max_drift, args.max_offset_ms)
    if "skip" in res:
        return skip(res["skip"])
    print(f"  clock slew (OBS log, source '{args.source}'): {res['clock_slew_ms']:+.2f} ms over these pairs, "
          f"{res['clock_slew_ppm_end']:+.1f} ppm at the end = {res['clock_slew_drift_ms_per_10min']:+.2f} ms per 10 min")
    print(f"    drift after the clock slew {res['drift_after_slew_ms_per_10min']:+.2f} ms per 10 min "
          f"(the audio follows the slew, the picture stays on its tick: SWIRL-102, SWIRL-213)")
    print(f"  {'PASS' if res['pass'] else 'FAIL'} with the clock slew: |offset| <= {args.max_offset_ms} ms and "
          f"|drift after the slew| <= {args.max_drift} ms/10 min")
    if os.path.exists(path("plugin.json")):
        s = json.load(open(path("plugin.json")))
        if "error" not in s:
            s["pass_without_slew"] = s.get("pass")
            for k in ("clock_slew_ms", "clock_slew_ppm_end", "clock_slew_drift_ms_per_10min",
                      "drift_after_slew_ms_per_10min", "pass"):
                s[k] = res[k]
            json.dump(s, open(path("plugin.json"), "w"), indent=2)
    return 0


def self_test():
    bad = 0

    def expect(what, ok):
        nonlocal bad
        print(f"  {'ok  ' if ok else 'FAIL'} {what}")
        bad += 0 if ok else 1

    start = datetime.datetime(2026, 11, 26, 23, 59, 30).timestamp()

    def log(ppm, source="swl-avsync-plugin", n=16):
        lines = ["23:59:20.000: [streamwizard-live] loaded: plugin 0.1.0"]
        for i in range(n):
            t = datetime.datetime.fromtimestamp(start - 5 + 10 * i)
            ms = ppm * 1e-3 * 10 * i
            lines.append(f"{t:%H:%M:%S}.250: [streamwizard-live] source '{source}': live, latency 4845.2 ms; sync: "
                         f"clock anchors 1, clock slew {ppm:+.1f} ppm ({ms:+.2f} ms), audio re-placed 1")
        return lines

    pts = slew_points(log(-42.0), "swl-avsync-plugin", start)
    expect("16 slew lines read, across midnight", len(pts) == 16 and abs(pts[0][0] + 4.75) < 1e-6
           and abs(pts[-1][0] - 145.25) < 1e-6)
    expect("another source's lines are not used", slew_points(log(-42.0, "other"), "swl-avsync-plugin", start) == [])
    # Audio in 1 ms steps (as analyze.py measures it) on a -42 ppm slew.
    slid = [(0.333 + i, round(0.8 - 0.042 * (i + 5))) for i in range(121)]
    r = judge(slid, pts, 3.0, 45.0)
    expect(f"a slide that is the slew passes ({r})", r.get("pass") is True
           and abs(r["clock_slew_drift_ms_per_10min"] + 25.2) < 0.1 and abs(r["drift_measured_ms_per_10min"] + 25.2) < 2.5)
    flat = [(0.333 + i, -0.16) for i in range(121)]
    r = judge(flat, pts, 3.0, 45.0)
    expect("a flat offset on a slewing clock fails (the audio did not follow)", r.get("pass") is False)
    r = judge(flat, slew_points(log(0.0), "swl-avsync-plugin", start), 3.0, 45.0)
    expect("a flat offset without slew passes", r.get("pass") is True and r["drift_after_slew_ms_per_10min"] == 0)
    real = [(0.333 + i, -0.042 * i - 0.010 * i) for i in range(121)]
    r = judge(real, pts, 3.0, 45.0)
    expect("10 ppm of drift on top of the slew fails", r.get("pass") is False
           and abs(r["drift_after_slew_ms_per_10min"] + 6.0) < 0.1)
    far = [(0.333 + i, 50.0 - 0.042 * i) for i in range(121)]
    expect("an offset over the limit fails", judge(far, pts, 3.0, 45.0).get("pass") is False)
    expect("no slew lines: skipped", "skip" in judge(slid, [], 3.0, 45.0))
    late = [(400.0 + i, 0.0) for i in range(121)]
    expect("pairs outside the logged slew: skipped", "skip" in judge(late, pts, 3.0, 45.0))
    print("self-test " + ("passed" if not bad else f"FAILED ({bad})"))
    return 1 if bad else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_dir", nargs="?")
    ap.add_argument("--source", default="swl-avsync-plugin", help="the plugin source's name in the OBS log")
    ap.add_argument("--max-drift", type=float, default=3.0,
                    help="pass limit for |drift after the slew| in ms per 10 min (default 3)")
    ap.add_argument("--max-offset-ms", type=float, default=45.0, help="pass limit for |offset| of every pair (default 45)")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if not args.run_dir:
        ap.error("RUN_DIR needed")
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
