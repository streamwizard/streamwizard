#!/usr/bin/env python3
"""Summary of a `windows-av-sync-test.sh --srt-sender|--srt-app` run (SWIRL-165).

  av-sync-srt-report.py RUN_DIR [--hole START+LEN] [--rec-offset-s S]
  av-sync-srt-report.py --self-test

Reads what the harness left in RUN_DIR:
  summary.json                   analyze.py of both halves (plugin, srt)
  plugin-freezes.json, srt-freezes.json   freezes.py of both halves
  g2g.json                       glass-to-glass.py with the two halves as
                                 regions: latency = flash time of the plugin
                                 half - flash time of the SRT Media Source half
  obs.log                        the portable OBS log (plugin `latency` lines)
  ingest.log                     the ingest's log, keys redacted

and prints sync, freezes, relative delay, the plugin's logged latency and
the ingest's SRT-input / scheduler numbers side by side. Stdlib only; run
with python3 -I. Never prints a key.
"""

import importlib.util
import json
import os
import re
import statistics
import sys
import tempfile

sys.dont_write_bytecode = True  # loading glass-to-glass.py must not leave a __pycache__
HERE = os.path.dirname(os.path.abspath(__file__))
G2G = os.path.join(HERE, "..", "av-sync", "glass-to-glass.py")


def load_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def kv_fields(line):
    """key=value tokens of a tracing line (values without spaces)."""
    return {k: (v1 or v2) for k, v1, v2 in re.findall(r'(\w+)=(?:"([^"]*)"|(\S+))', line)}


def freeze_cell(fz):
    if fz is None:
        return "no result"
    v = fz.get("video") or {}
    freezes = v.get("freezes", [])
    gaps = v.get("timeline_gaps", [])
    longest = max([f["duration"] for f in freezes] + [g["duration"] for g in gaps] + [0.0])
    return f"{len(freezes)} freeze(s), {len(gaps)} gap(s), longest {longest:.2f} s"


def freeze_lines(fz):
    out = []
    if not fz:
        return out
    v = fz.get("video") or {}
    for f in v.get("freezes", []):
        out.append(f"freeze at {f['start']:.2f} s for {f['duration']:.2f} s" + (" (to the end)" if f.get("open_at_end") else ""))
    for g in v.get("timeline_gaps", []):
        out.append(f"video gap at {g['start']:.2f} s, {g['duration']:.2f} s missing")
    a = fz.get("audio") or {}
    for s in a.get("silence", []):
        out.append(f"audio silence at {s['start']:.2f} s for {s['duration']:.2f} s")
    for g in a.get("timeline_gaps", []):
        out.append(f"audio gap at {g['start']:.2f} s, {g['duration']:.2f} s missing")
    return out


def plugin_latency(obs_log_path):
    if not os.path.exists(obs_log_path):
        return None
    spec = importlib.util.spec_from_file_location("g2g", G2G)
    g = importlib.util.module_from_spec(spec)
    sys.modules["g2g"] = g
    spec.loader.exec_module(g)
    return g.plugin_reported_latency(open(obs_log_path, errors="replace").read())


def ingest_lines(path):
    if not os.path.exists(path):
        return []
    keep = ("SRT input listening", "SRT input: session started", "SRT input: session ended",
            "SRT input: sender rejected", "SRT input: sender not authorized",
            "SRT input: control plane unavailable",
            "plugin source", "feed")
    out = []
    for line in open(path, errors="replace"):
        if "SRT input" in line and any(k in line for k in keep[:6]):
            out.append(line.rstrip())
    return out


def report(run, hole=None, rec_offset=None):
    s = load_json(os.path.join(run, "summary.json")) or {}
    pf = load_json(os.path.join(run, "plugin-freezes.json"))
    sf = load_json(os.path.join(run, "srt-freezes.json"))
    g = load_json(os.path.join(run, "g2g.json"))
    print("\n[srt-report] plugin (left, track 1) vs SRT Media Source (right, track 2), same SRT sender")
    print(f"  {'':22} {'plugin':>26} {'SRT media source':>26}")

    def cell(p, key, fmt):
        v = (s.get(p) or {}).get(key)
        return fmt.format(v) if v is not None else "-"

    for label, key, fmt in (("sync pairs", "pairs", "{}"), ("sync mean (ms)", "mean_ms", "{:+.2f}"),
                            ("sync stdev (ms)", "stdev_ms", "{:.2f}"), ("sync drift (ms/10 min)", "drift_ms_per_10min", "{:+.2f}"),
                            ("flash gap max (s)", "flash_gap_max_s", "{}"), ("flash gaps not 1 s", "flash_gaps_off", "{}")):
        print(f"  {label:22} {cell('plugin', key, fmt):>26} {cell('srt', key, fmt):>26}")
    print(f"  {'freezes':22} {freeze_cell(pf):>26} {freeze_cell(sf):>26}")
    if hole:
        print(f"  video hole in the stream: {hole[0]} s + {hole[1]} s of stream time"
              + (f" (the recording starts about {rec_offset:.0f} s into the stream, plus the delay of each path)"
                 if rec_offset is not None else ""))
    for name, fz in (("plugin", pf), ("srt", sf)):
        for l in freeze_lines(fz):
            print(f"    {name}: {l}")

    print("\n  relative delay (flash time of the plugin half - flash time of the SRT Media Source half):")
    lat = (g or {}).get("latency") or {}
    if lat.get("count"):
        ws = g.get("whole_seconds") or {}
        print(f"    median {lat['median_ms']:+.1f} ms, mean {lat['mean_ms']:+.1f}, stdev {lat['stdev_ms']:.1f}, "
              f"min {lat['min_ms']:+.1f}, max {lat['max_ms']:+.1f}, {lat['count']} pairs"
              + (f", drift {lat['drift_ms_per_10min']:+.1f} ms/10 min" if "drift_ms_per_10min" in lat else ""))
        print(f"    whole seconds: {ws.get('n', '?')} by {ws.get('method', '?')}"
              + (f" (code agreement {ws['code_agreement']:.0%})" if "code_agreement" in ws else ""))
        u, r = g.get("unpaired", {}), g.get("rejected", {})
        print(f"    unpaired: plugin {u.get('phone', '?')}, SRT {u.get('display', '?')}; rejected: code {r.get('code_mismatch', '?')}, "
              f"outlier {r.get('outlier', '?')}  (+ = the plugin shows the picture later than the Media Source)")
    else:
        print(f"    not measured: {(g or {}).get('error', 'no result (see g2g.txt)')}")

    pl = plugin_latency(os.path.join(run, "obs.log"))
    print("\n  plugin source's logged latency (10 s lines, during the recording):")
    if not pl or pl.get("error") or not pl.get("values_ms"):
        print(f"    none ({(pl or {}).get('error', 'no latency values')})")
    else:
        v = pl["values_ms"]
        print(f"    {len(v)} lines: median {statistics.median(v):.0f} ms, min {min(v):.0f}, max {max(v):.0f}")

    print("\n  ingest (SRT input and plugin feed scheduler):")
    lines = ingest_lines(os.path.join(run, "ingest.log"))
    if not lines:
        print("    no SRT input lines in ingest.log")
    for l in lines:
        f = kv_fields(l)
        if "session ended" in l:
            names = ("reason", "duration_s", "avg_kbps", "plugin_frames", "plugin_video_gaps", "plugin_keyframe_requests",
                     "plugin_hold_now_ms", "plugin_start_spread_ms", "plugin_late_frames", "plugin_slew_up_ms",
                     "plugin_slew_down_ms", "plugin_discontinuities", "plugin_start_skipped", "plugin_overflow",
                     "plugin_jitter_max_us", "plugin_jitter_mean_us", "lost_messages", "video_outages",
                     "ts_cc_errors", "ts_discontinuities", "ts_reordered_frames")
            print("    session ended: " + ", ".join(f"{n}={f[n]}" for n in names if n in f))
        elif "session started" in l:
            names = ("protocol", "output_keys", "plugin_feed", "latency_ms", "authorize_ms")
            print("    session started: " + ", ".join(f"{n}={f[n]}" for n in names if n in f))
        else:
            print("    " + re.sub(r"^\S+\s+", "", l)[:200])
    print(f"\n  details: {run}/ (plugin-analyze.txt, srt-analyze.txt, *-freezes.txt, g2g.txt, summary.json)")


def self_test():
    d = tempfile.mkdtemp(prefix="srt-report-selftest-")
    json.dump({"plugin": {"pairs": 50, "mean_ms": 1.5, "stdev_ms": 3.0, "drift_ms_per_10min": 0.2, "flash_gap_max_s": 1.0, "flash_gaps_off": 0},
               "srt": {"pairs": 50, "mean_ms": -2.5, "stdev_ms": 4.0, "drift_ms_per_10min": 0.3, "flash_gap_max_s": 1.0, "flash_gaps_off": 0}},
              open(os.path.join(d, "summary.json"), "w"))
    json.dump({"video": {"freezes": [{"start": 20.0, "duration": 9.9}], "timeline_gaps": []}, "audio": {"silence": [], "timeline_gaps": []}},
              open(os.path.join(d, "plugin-freezes.json"), "w"))
    json.dump({"latency": {"count": 40, "median_ms": 120.0, "mean_ms": 121.0, "stdev_ms": 5.0, "min_ms": 100.0, "max_ms": 140.0},
               "whole_seconds": {"n": 0, "method": "flash code", "code_agreement": 1.0},
               "unpaired": {"phone": 1, "display": 2}, "rejected": {"code_mismatch": 0, "outlier": 1}},
              open(os.path.join(d, "g2g.json"), "w"))
    open(os.path.join(d, "ingest.log"), "w").write(
        "2026-11-24T10:00:00Z  INFO ingest::srt_in: SRT input: session started session=ab ingest_session=u peer=x protocol=Srt "
        "output_keys=1 routed=true plugin_feed=true latency_ms=4000 authorize_ms=3\n"
        "2026-11-24T10:01:00Z  INFO ingest::srt_in: SRT input: session ended session=ab reason=shutdown duration_s=60 "
        "plugin_frames=3500 plugin_late_frames=2 plugin_hold_now_ms=100\n")
    report(d, hole=(40, 10), rec_offset=12.0)
    ok = kv_fields("a=1 b=Some(2) c")["b"] == "Some(2)"
    print("self-test " + ("passed" if ok else "FAILED"))
    return 0 if ok else 1


def main():
    args = sys.argv[1:]
    if args == ["--self-test"]:
        sys.exit(self_test())
    if not args or args[0].startswith("-"):
        sys.exit(__doc__)
    run, hole, off = args[0], None, None
    i = 1
    while i < len(args):
        if args[i] == "--hole":
            a, b = args[i + 1].split("+")
            hole = (float(a), float(b))
            i += 2
        elif args[i] == "--rec-offset-s":
            off = float(args[i + 1])
            i += 2
        else:
            sys.exit(f"unknown argument {args[i]}")
    report(run, hole, off)


if __name__ == "__main__":
    main()
