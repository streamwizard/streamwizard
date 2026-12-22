#!/usr/bin/env python3
"""Per-run numbers for the SWIRL-209 phone runs (bitrate target saw-tooth).

Reads one session's bitrate trace (SWL_BITRATE_TRACE_DIR, see
crates/ingest/src/bitrate_trace.rs) and, optionally, the phone's frame
trace (phone/frames-*.jsonl) of the same run. Prints, for the whole run
and for an optional window:

- the tuning the session ran with (preset fields that differ from default),
- mean video target (time-weighted over the targets the ingest sent),
  time below --below-kbps and at the ceiling,
- cuts (applied), cuts per minute, cuts to the floor, median gap between
  cuts, median depth (to / from),
- target swing: max/min of the sent target in every 10 s window (1 s
  step), p50 and p90,
- frame-size swing (with --frames): mean delta-frame size per second,
  then max/min over every 10 s window (1 s step), p50 and p90; the
  analysis of a field test used the same
  measure: 1.2x / 1.5x with good signal, 2.3x / 7.6x on the weak stretch,
- lost frames and late frames as the ingest's receiver recorded them.

The phone's first video frame is put at the trace's first DATA. The swing
is measured over 10 s windows, so a clock offset of a second or two does
not change it; for --from-s/--to-s windows the phone side is off by that
offset (a few seconds at most).

No session id, key or address is printed.

usage:
  python3 -I scripts/trace/bitrate-swing-report.py BITRATE_TRACE.jsonl \
      [--frames phone/frames-*.jsonl] [--from-s 0] [--to-s 1e9] [--below-kbps 2000]
"""
import argparse
import json
import statistics as st

# Tuning fields added by SWIRL-209 and the default values they compare to.
DEFAULT_TUNING = {
    "anchor_floor": 0.0, "min_cut": 0.5, "cap_memory_us": 0, "cap_fast_frac": 0.0,
    "cap_slow_ramp": 0.0, "cap_ceiling": 0.0, "hyst_band": 0.0, "hyst_hold_us": 0,
}


def pct(v, p):
    if not v:
        return float("nan")
    s = sorted(v)
    return s[min(len(s) - 1, max(0, int(round(p * (len(s) - 1)))))]


def window_swing(per_s, lo, hi):
    """max/min over every 10 s window (1 s step) of a {second: value} map."""
    out = []
    for s in range(int(lo), int(hi) - 9):
        vals = [per_s[x] for x in range(s, s + 10) if per_s.get(x, 0) > 0]
        if len(vals) >= 8:
            out.append(max(vals) / min(vals))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("trace")
    ap.add_argument("--frames")
    ap.add_argument("--from-s", type=float, default=0.0)
    ap.add_argument("--to-s", type=float, default=1e9)
    ap.add_argument("--below-kbps", type=int, default=2000)
    a = ap.parse_args()

    cfg = None
    preset = None
    emits = []  # (t_s, kbps)
    cuts = []
    lost = late = 0
    end_t = 0.0
    first_data = None
    with open(a.trace) as f:
        for line in f:
            r = json.loads(line)
            k = r["k"]
            if k == "start":
                cfg = r["config"]
                preset = r.get("tuning_preset")
            elif k == "d":
                if first_data is None:
                    first_data = r["t"] / 1e6
                end_t = r["t"] / 1e6
            elif k == "u":
                if r.get("e"):
                    emits.append((r["t"] / 1e6, r["e"]))
            elif k == "cut" and r["applied"]:
                cuts.append(r["cut"])
            elif k == "lost":
                if a.from_s <= r["t"] / 1e6 < a.to_s:
                    lost += r["n"]
            elif k == "late":
                if a.from_s <= r["t"] / 1e6 < a.to_s:
                    late += 1
    if cfg is None or not emits:
        raise SystemExit("no start record or no targets in the trace")
    lo = max(a.from_s, emits[0][0])
    hi = min(a.to_s, end_t)
    dur = hi - lo
    limits = cfg["limits"]
    tun = cfg["tuning"]
    diff = {k: tun.get(k) for k, v in DEFAULT_TUNING.items() if tun.get(k, v) != v}
    print(f"preset: {preset or '(not recorded)'}; SWIRL-209 fields: {'off' if not diff else diff}; fixed target {cfg.get('fixed_kbps')}; "
          f"limits {limits['floor_kbps']}..{limits['ceiling_kbps']}")
    print(f"window {lo:.1f}-{hi:.1f} s ({dur:.0f} s)")

    # Target as a step function, per 100 ms.
    per100 = {}
    i = 0
    cur = emits[0][1]
    t = lo
    while t < hi:
        while i < len(emits) and emits[i][0] <= t:
            cur = emits[i][1]
            i += 1
        per100[int(t * 10)] = cur
        t += 0.1
    tg = list(per100.values())
    print(f"target: mean {st.mean(tg):.0f} kbit/s; below {a.below_kbps}: {sum(x < a.below_kbps for x in tg) / 10:.0f} s; "
          f"at ceiling: {sum(x >= limits['ceiling_kbps'] for x in tg) / 10:.0f} s")
    per_s_min = {}
    per_s_max = {}
    for k, v in per100.items():
        s = k // 10
        per_s_min[s] = min(per_s_min.get(s, v), v)
        per_s_max[s] = max(per_s_max.get(s, v), v)
    tsw = []
    for s in range(int(lo), int(hi) - 9):
        mx = max((per_s_max[x] for x in range(s, s + 10) if x in per_s_max), default=0)
        mn = min((per_s_min[x] for x in range(s, s + 10) if x in per_s_min), default=0)
        if mn > 0:
            tsw.append(mx / mn)
    print(f"target swing (max/min per 10 s): p50 {pct(tsw, 0.5):.2f}x p90 {pct(tsw, 0.9):.2f}x")

    cw = [c for c in cuts if lo <= c["at_us"] / 1e6 < hi]
    gaps = [(b["at_us"] - x["at_us"]) / 1e6 for x, b in zip(cw, cw[1:])]
    depth = [c["to_kbps"] / c["from_kbps"] for c in cw if c["from_kbps"]]
    to_recv = [c["to_kbps"] * 1000 / c["rate_long_bps"] for c in cw if c["rate_long_bps"] > 0]
    floor = sum(c["to_kbps"] <= limits["floor_kbps"] for c in cw)
    print(f"cuts: {len(cw)} ({len(cw) / dur * 60:.1f}/min), to floor {floor}, rise {sum(bool(c.get('rise')) for c in cw)}; "
          f"apart p25/p50/p75 {pct(gaps, .25):.1f}/{pct(gaps, .5):.1f}/{pct(gaps, .75):.1f} s; "
          f"depth to/from p50 {pct(depth, .5):.2f}; to / 500 ms recv p50 {pct(to_recv, .5):.2f}")
    print(f"receiver: lost frames {lost}, late frames {late}")

    if a.frames:
        # Phone times: boot clock t_us; put the phone's first sent frame at the
        # trace's first DATA (one-way delay and clock offset do not matter for
        # 10 s windows).
        sizes = {}
        t0 = None
        with open(a.frames) as f:
            for line in f:
                if '"queued"' not in line:
                    continue
                r = json.loads(line)
                if r["frame_type"] != "video_delta":
                    continue
                if t0 is None:
                    t0 = r["t_us"] / 1e6 - (first_data or 0.0)
                s = int(r["t_us"] / 1e6 - t0)
                sizes.setdefault(s, []).append(r["size"])
        mean_s = {s: st.mean(v) for s, v in sizes.items()}
        fsw = window_swing(mean_s, lo, hi)
        print(f"frame-size swing (delta frames, max/min of per-second means per 10 s): "
              f"p50 {pct(fsw, 0.5):.2f}x p90 {pct(fsw, 0.9):.2f}x")


if __name__ == "__main__":
    main()
