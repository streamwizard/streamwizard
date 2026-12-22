#!/usr/bin/env python3
"""A/V offset per time window and per half of a side-by-side OBS recording (SWIRL-188).

analyze.py on a whole recording breaks when a source freezes on a white
flash during a disturbance: the flash detection then finds almost nothing for
the rest of the file. This tool cuts the recording into the given windows
(ffmpeg -ss/-t -c copy -copyts, so the times stay recording time), runs
analyze.py on every window for every half (its crop + audio track) and
reports per half and window:

  pairs / expected    flash/beep pairs found inside the window / whole
                      seconds in it minus one (one flash per second)
  readable            pairs within --band-ms (default 45) of the window's
                      median offset; readable_share = readable / pairs,
                      readable_of_expected = readable / expected (max 1)
  mean / median / stdev   of the readable pairs' offsets (ms, + = audio late)
  min / max           of all pairs' offsets
  max_step_ms         largest |offset change| between consecutive pairs
                      (all pairs, in time order) of the 3-point median of
                      the series, and where (max_step_at_s): a level change
                      keeps its full size, a single odd pair does not count
                      (e.g. a lost audio frame on a beep onset reads that
                      one beep late). max_step_raw_ms is the same without
                      the median; spikes counts the pairs more than 5 ms off
                      the median series
  steps               every step of that median series above 5 ms, as
                      [time s, signed ms]: scenario.py tells picture slips
                      (one OBS frame interval) from other steps with it

Usage:
  window-analyze.py REC.mkv --window NAME:START:LEN [--window ...]
                    [--observe NAME:START:LEN ...]
                    [--half NAME:W:H:X:Y:TRACK ...] [--band-ms 45]
                    [--json OUT] [--pairs-dir DIR] [--workdir DIR] [--keep-cuts]
  window-analyze.py --self-test [--workdir DIR]

  --half      default: plugin:960:1080:0:0:0 and srt:960:1080:960:0:1 (the
              left half with audio track 1 and the right half with track 2 of
              windows-av-sync-test.sh; TRACK is the 0-based audio stream)
  --window    a window to check; --observe one only to show (same output,
              kind "observe")
  --pairs-dir every half's pairs as <half>-pairs.csv with a window column, in
              recording time (default: next to --json)
  --workdir   where the cuts go (default: a temp dir, removed unless --keep-cuts)

analyze.py writes its pairs CSV with CRLF line ends and leaves the offset
empty in rows it could not pair; both are handled here. stdlib + ffmpeg /
ffprobe; run with python3 -I.
"""

import argparse
import csv
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ANALYZE = os.path.join(HERE, "analyze.py")
DEFAULT_HALVES = ("plugin:960:1080:0:0:0", "srt:960:1080:960:0:1")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")


def parse_window(text):
    m = re.match(r"^([A-Za-z0-9][A-Za-z0-9_.-]*):(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$", text or "")
    if not m or float(m.group(3)) < 2:
        raise ValueError(f"a window is NAME:START:LEN (seconds, LEN >= 2), got {text!r}")
    return m.group(1), float(m.group(2)), float(m.group(3))


def parse_half(text):
    m = re.match(r"^([A-Za-z0-9][A-Za-z0-9_.-]*):(\d+):(\d+):(\d+):(\d+):(\d+)$", text or "")
    if not m:
        raise ValueError(f"a half is NAME:W:H:X:Y:TRACK, got {text!r}")
    return m.group(1), ":".join(m.group(2, 3, 4, 5)), int(m.group(6))


def read_pairs_csv(path):
    """[(video onset s, offset ms)] from analyze.py's CSV: CRLF tolerated, rows without an offset skipped."""
    out = []
    try:
        with open(path, newline="") as f:
            text = f.read().replace("\r\n", "\n").replace("\r", "\n")
    except OSError:
        return out
    for row in csv.DictReader(text.splitlines()):
        v, o = (row.get("video_onset_s") or "").strip(), (row.get("offset_ms") or "").strip()
        if not v or not o:
            continue
        try:
            out.append((float(v), float(o)))
        except ValueError:
            continue
    return sorted(out)


def median3(values):
    """Each value replaced by the median of itself and its neighbours (the ends by the median of
    the first / last three): a single outlier goes, a step from one level to another stays."""
    n = len(values)
    if n < 3:
        return list(values)
    out = [statistics.median(values[0:3])]
    out += [statistics.median(values[i - 1:i + 2]) for i in range(1, n - 1)]
    out.append(statistics.median(values[-3:]))
    return out


def window_stats(pairs, start, length, band_ms=45.0):
    """Metrics of the pairs [(t, offset ms)] inside [start, start + length)."""
    inside = [(t, o) for t, o in pairs if start <= t < start + length]
    expected = max(1, int(length) - 1)
    s = {"start_s": round(start, 3), "length_s": round(length, 3), "pairs": len(inside), "expected": expected}
    if len(inside) < 3:
        s["error"] = f"too few pairs ({len(inside)})"
        return s
    offs = [o for _, o in inside]
    med = statistics.median(offs)
    kept = [o for o in offs if abs(o - med) <= band_ms]
    times = [t for t, _ in inside]
    smooth = median3(offs)
    signed = [(t, b - a) for a, b, t in zip(smooth, smooth[1:], times[1:])]
    steps = [(abs(d), t) for t, d in signed]
    big, at = max(steps) if steps else (0.0, None)
    raw = max((abs(b - a) for a, b in zip(offs, offs[1:])), default=0.0)
    s.update({
        "readable": len(kept),
        "readable_share": round(len(kept) / len(inside), 4),
        "readable_of_expected": round(min(1.0, len(kept) / expected), 4),
        "mean_ms": round(statistics.fmean(kept), 2) if kept else None,
        "median_ms": round(med, 2),
        "stdev_ms": round(statistics.pstdev(kept), 2) if kept else None,
        "min_ms": round(min(offs), 2),
        "max_ms": round(max(offs), 2),
        "max_step_ms": round(big, 2),
        "max_step_at_s": round(at, 3) if at is not None else None,
        "max_step_raw_ms": round(raw, 2),
        "steps": [[round(t, 3), round(d, 2)] for t, d in signed if abs(d) > 5.0],
        "spikes": sum(1 for o, m in zip(offs, smooth) if abs(o - m) > 5.0),
        "first_s": round(inside[0][0], 3),
        "last_s": round(inside[-1][0], 3),
    })
    return s


def cut(rec, start, length, out):
    """Stream copy of [start, start + length) of rec, timestamps kept (recording time)."""
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", f"{start:.3f}", "-t", f"{length:.3f}",
                    "-i", rec, "-map", "0", "-c", "copy", "-copyts", out], check=True)


def analyze_window(cut_path, crop, track, work, tag):
    """Pairs of one half of one cut (analyze.py); (pairs, error or None)."""
    csv_path = os.path.join(work, f"{tag}.csv")
    log_path = os.path.join(work, f"{tag}.txt")
    if os.path.exists(csv_path):
        os.remove(csv_path)
    with open(log_path, "w") as log:
        subprocess.run([sys.executable, "-I", ANALYZE, cut_path, "--crop", crop, "--audio-track", str(track),
                        "--pairs-csv", csv_path], stdout=log, stderr=subprocess.STDOUT)
    if not os.path.exists(csv_path):
        with open(log_path) as f:
            tail = [l.strip() for l in f if l.strip()][-1:] or ["analyze.py gave no pairs"]
        return [], tail[0][:200]
    return read_pairs_csv(csv_path), None


def run(rec, windows, halves, band_ms, work, pairs_dir=None):
    result = {"recording": rec, "band_ms": band_ms,
              "windows": [{"kind": k, "name": n, "start_s": s, "length_s": l} for k, n, s, l in windows],
              "halves": {name: {"crop": crop, "audio_track": track, "windows": {}} for name, crop, track in halves}}
    all_pairs = {name: [] for name, _, _ in halves}
    for kind, wname, start, length in windows:
        cut_path = os.path.join(work, f"{wname}.mkv")
        try:
            cut(rec, start, length, cut_path)
        except subprocess.CalledProcessError:
            for name, _, _ in halves:
                result["halves"][name]["windows"][wname] = {"kind": kind, "pairs": 0, "error": "ffmpeg cut failed"}
            continue
        for name, crop, track in halves:
            pairs, err = analyze_window(cut_path, crop, track, work, f"{name}-{wname}")
            s = window_stats(pairs, start, length, band_ms)
            s["kind"] = kind
            if err and "error" in s:
                s["error"] = f"{s['error']}: {err}"
            result["halves"][name]["windows"][wname] = s
            all_pairs[name] += [(t, o, wname) for t, o in pairs if start <= t < start + length]
            print(f"[window-analyze] {name:<7} {kind:<7} {wname:<10} {start:7.1f}+{length:<6.1f} " + (
                f"pairs {s['pairs']}/{s['expected']}, readable {100 * s['readable_of_expected']:.1f} %, "
                f"mean {s['mean_ms']:+.1f} ms, median {s['median_ms']:+.1f}, stdev {s['stdev_ms']:.1f}, "
                f"range {s['min_ms']:+.1f}..{s['max_ms']:+.1f}, max step {s['max_step_ms']:.1f} ms"
                if "error" not in s else f"ERROR {s['error']}"), flush=True)
    if pairs_dir:
        os.makedirs(pairs_dir, exist_ok=True)
        for name, rows in all_pairs.items():
            with open(os.path.join(pairs_dir, f"{name}-pairs.csv"), "w", newline="") as f:
                w = csv.writer(f, lineterminator="\n")
                w.writerow(["video_onset_s", "offset_ms", "window"])
                for t, o, wn in sorted(rows):
                    w.writerow([f"{t:.6f}", f"{o:.3f}", wn])
    return result


# --------------------------------------------------------------------------
# Self-test

def self_test(workdir=None):
    checks = []

    def expect(label, ok, info=""):
        checks.append((label, bool(ok), info))

    # Pure parts first.
    expect("window_stats: a 22 ms step and an outlier", True)
    pairs = [(float(t), 0.0) for t in range(100, 130)] + [(float(t), 22.0) for t in range(130, 160)] + [(135.5, 300.0)]
    s = window_stats(sorted(pairs), 100, 60)
    checks[-1] = ("window_stats: a 22 ms step and an outlier", s["pairs"] == 61 and s["expected"] == 59
                  and s["readable"] == 60 and abs(s["max_step_ms"] - 22.0) < 1e-6 and s["max_step_at_s"] == 130.0
                  and abs(s["max_step_raw_ms"] - 278.0) < 1e-6 and s["spikes"] == 1 and s["max_ms"] == 300.0
                  and s["steps"] == [[130.0, 22.0]]
                  and abs(s["mean_ms"] - 11.0) < 1e-6 and s["readable_of_expected"] == 1.0, json.dumps(s))
    s = window_stats([(1.0, 5.0), (2.0, 5.0)], 0, 30)
    expect("window_stats: too few pairs is an error", "error" in s and s["pairs"] == 2)
    tmp = tempfile.mkdtemp(prefix="window-analyze-csv-")
    p = os.path.join(tmp, "p.csv")
    with open(p, "w", newline="") as f:
        f.write("video_onset_s,audio_onset_s,offset_ms\r\n10.000000,10.001000,1.000\r\n11.000000,,\r\n"
                "12.000000,12.002000,2.000\r\n")
    expect("read_pairs_csv: CRLF and a row without an offset", read_pairs_csv(p) == [(10.0, 1.0), (12.0, 2.0)])
    shutil.rmtree(tmp, ignore_errors=True)
    for bad in ("w:1", "w:1:1", "w:x:10", ":1:10"):
        try:
            parse_window(bad)
            expect(f"parse_window rejects {bad!r}", False)
        except ValueError:
            expect(f"parse_window rejects {bad!r}", True)
    expect("parse_half", parse_half("srt:960:1080:960:0:1") == ("srt", "960:1080:960:0", 1))

    # A synthetic side-by-side recording, 480x270 per half (fast; analyze.py scales to 96x54):
    #   left  (track 0): the sync video; 50..70 s frozen on white (a source stuck on a flash), audio
    #                    untouched -> offset 0 in every window, no pairs inside the freeze
    #   right (track 1): the sync video; its audio 20 ms (960 samples) later from 60 s on -> 0, then +20
    work = workdir or tempfile.mkdtemp(prefix="window-analyze-selftest-")
    os.makedirs(work, exist_ok=True)
    src = os.path.join(work, "sync-120s.mp4")
    if not os.path.exists(src):
        subprocess.run(["nice", "-n", "19", "bash", os.path.join(HERE, "make-sync-video.sh"), src, "120"],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    rec = os.path.join(work, "side-by-side-freeze.mkv")
    if not os.path.exists(rec):
        subprocess.run([
            "nice", "-n", "19", "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-filter_complex",
            "[0:v]scale=480:270,split[l0][r];"
            "[l0]drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,50,70)'[l];"
            "[l][r]hstack=inputs=2,format=yuv420p[v];"
            "[0:a]asplit[a0][a1s];"
            "[a1s]asplit[p1][p2];[p1]atrim=0:60[x1];[p2]atrim=60,asetpts=PTS-STARTPTS,adelay=960S:all=1[x2];"
            "[x1][x2]concat=n=2:v=0:a=1[a1]",
            "-map", "[v]", "-map", "[a0]", "-map", "[a1]",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "30", "-bf", "0",
            "-c:a", "aac", "-b:a", "160k", "-t", "118", rec], check=True)
    halves = [("plugin", "480:270:0:0", 0), ("srt", "480:270:480:0", 1)]
    windows = [("window", "w1", 5.0, 40.0), ("observe", "frozen", 48.0, 24.0), ("window", "w2", 75.0, 40.0)]
    cuts = os.path.join(work, "cuts")
    os.makedirs(cuts, exist_ok=True)
    res = run(rec, windows, halves, 45.0, cuts, pairs_dir=work)
    out = os.path.join(work, "windows.json")
    with open(out, "w") as f:
        json.dump(res, f, indent=2)
    h = res["halves"]

    def near(w, want, tol=1.5):
        return "error" not in w and abs(w["mean_ms"] - want) <= tol and w["stdev_ms"] <= 1.5

    for half, wname, want in (("plugin", "w1", 0.0), ("plugin", "w2", 0.0), ("srt", "w1", 0.0), ("srt", "w2", 20.0)):
        w = h[half]["windows"][wname]
        expect(f"{half} {wname}: mean {want:+.0f} ms, >= 38 of 39 pairs, all readable, max step < 2 ms",
               near(w, want) and w["pairs"] >= 38 and w["readable_of_expected"] >= 0.97 and w["max_step_ms"] < 2.0,
               f"pairs {w.get('pairs')}/{w.get('expected')} mean {w.get('mean_ms')} step {w.get('max_step_ms')}")
    fz = h["plugin"]["windows"]["frozen"]
    expect("plugin frozen window: the freeze leaves at most 6 of 23 pairs", fz.get("pairs", 0) <= 6,
           f"pairs {fz.get('pairs')}/{fz.get('expected')}")
    w = h["srt"]["windows"]["frozen"]
    expect("srt window across the 20 ms step: the step is found near 60 s",
           "error" not in w and 18.0 <= w["max_step_ms"] <= 22.0 and 59.5 <= w["max_step_at_s"] <= 61.5,
           f"step {w.get('max_step_ms')} at {w.get('max_step_at_s')}")
    expect("times are recording time (first pair of w2 in 75..76.5 s)",
           75.0 <= h["plugin"]["windows"]["w2"]["first_s"] <= 76.5, f"first {h['plugin']['windows']['w2'].get('first_s')}")
    rows = read_pairs_csv(os.path.join(work, "srt-pairs.csv"))
    expect("pairs CSV per half in recording time", len(rows) >= 90 and all(5.0 <= t < 115.0 for t, _ in rows))
    # For comparison only (not a check): analyze.py on the whole left half.
    whole = os.path.join(work, "whole-plugin.json")
    subprocess.run([sys.executable, "-I", ANALYZE, rec, "--crop", "480:270:0:0", "--audio-track", "0", "--json", whole],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        wj = json.load(open(whole))
        info = f"whole-file analyze.py on the frozen half: {wj.get('pairs')} pairs, mean {wj.get('mean_ms')} ms"
    except (OSError, ValueError):
        info = "whole-file analyze.py on the frozen half gave no result"

    print("\n== self-test")
    for label, ok, detail in checks:
        print(f"  {'ok  ' if ok else 'FAIL'} {label}" + (f"  [{detail}]" if detail and not ok else ""))
    print(f"  (info) {info}")
    print(f"  files in {work}")
    return all(ok for _, ok, _ in checks)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("recording", nargs="?")
    ap.add_argument("--window", action="append", default=[], metavar="NAME:START:LEN")
    ap.add_argument("--observe", action="append", default=[], metavar="NAME:START:LEN")
    ap.add_argument("--half", action="append", default=[], metavar="NAME:W:H:X:Y:TRACK")
    ap.add_argument("--band-ms", type=float, default=45.0)
    ap.add_argument("--json")
    ap.add_argument("--pairs-dir")
    ap.add_argument("--workdir")
    ap.add_argument("--keep-cuts", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    for tool in ("ffmpeg", "ffprobe"):
        if shutil.which(tool) is None:
            sys.exit(f"{tool} not found")
    if args.self_test:
        sys.exit(0 if self_test(args.workdir) else 1)
    if not args.recording or not os.path.isfile(args.recording):
        ap.error("a recording file is required (or --self-test)")
    try:
        windows = [("window",) + parse_window(w) for w in args.window] + \
                  [("observe",) + parse_window(w) for w in args.observe]
        halves = [parse_half(h) for h in (args.half or DEFAULT_HALVES)]
    except ValueError as e:
        ap.error(str(e))
    if not windows:
        ap.error("at least one --window")
    names = [w[1] for w in windows]
    if len(set(names)) != len(names) or len({h[0] for h in halves}) != len(halves):
        ap.error("window names and half names must differ")
    work = args.workdir or tempfile.mkdtemp(prefix="window-analyze-")
    os.makedirs(work, exist_ok=True)
    try:
        res = run(os.path.abspath(args.recording), windows, halves, args.band_ms, work,
                  pairs_dir=args.pairs_dir or (os.path.dirname(os.path.abspath(args.json)) if args.json else None))
    finally:
        if not args.keep_cuts:
            for _, n, _, _ in windows:
                p = os.path.join(work, f"{n}.mkv")
                if os.path.exists(p):
                    os.remove(p)
            if not args.workdir:
                shutil.rmtree(work, ignore_errors=True)
    if args.json:
        with open(args.json, "w") as f:
            json.dump(res, f, indent=2)
    bad = [f"{h}/{w}" for h, hv in res["halves"].items() for w, s in hv["windows"].items()
           if s.get("kind") == "window" and "error" in s]
    if bad:
        print(f"[window-analyze] no result for {', '.join(bad)}", file=sys.stderr)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
