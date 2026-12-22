#!/usr/bin/env python3
"""Summarize an ingest packet trace (SWIRL-21).

  summarize.py TRACE.jsonl [--json out.json] [--timeline out.csv]
  summarize.py --self-test

Input: the JSONL written by the ingest (crates/ingest/src/trace.rs), one
object per datagram {ts_us, dir in|out, link_id, addr, type, tx_counter,
seq?, size, verdict, and for authentic DATA frame_type, capture_ts,
frame_seq, frag_index, frag_count}, then optionally {"truncated":true} and
a final {"stats":{...}} line. Payload bytes are never in the trace. Frame
lines (an "ev" field instead of "dir", SWIRL-194) are for join-frames.py:
they are counted here ("frame lines") and otherwise left out.

Reports: duration; datagrams in/out per packet type; verdict counts; DATA
size histogram; retransmits/duplicates (inbound authentic DATA with a
repeated seq); sequence gaps (seq values never seen between the lowest and
highest); reordering; inter-arrival jitter of inbound DATA; the most DATA
packets in any 1 ms (bursts; SWIRL-135); throughput per 10 s window;
per-link address changes; the final stats object.

Definitions and limits:
  * "DATA in" means dir=in, type DATA, verdict ok. Rejected packets carry
    unauthenticated headers and are counted only in the verdict counts.
  * Jitter: the trace has no sender timestamps, so this is inter-arrival
    jitter: percentiles of the inter-arrival times and of their deviation
    from the median, plus an RFC 3550 style smoothed value (J += (|D|-J)/16
    with D = inter-arrival minus median). Bursty sends inflate it.
  * seq is treated as a plain integer (no u32 wrap handling). A "gap" is a
    seq that never arrived, retransmits that fill it are counted as seen.
  * Max DATA in 1 ms: the most inbound DATA (ok, retransmits included) with
    ts_us in any closed window [t, t + 1000 us], plus how many such windows
    (one per packet, starting at it) hold more than 8, the sender's pacing
    limit. ts_us is when the ingest handled the packet, so a busy session
    task can bunch packets that arrived apart: allow a small margin.
  * Throughput: inbound datagram bytes (all types, verdict ok) per full 10 s
    window since the first record; the last partial window is dropped unless
    it is the only one.
  * Timestamps are the ingest's wall clock at write time (ts_us).
Stdlib only; run with python3 -I.
"""

import argparse
import csv
import json
import statistics
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

BUCKETS = [(0, 200), (201, 500), (501, 800), (801, 1000), (1001, 1200), (1201, 1400), (1401, 10**9)]


def pct(sorted_vals, p):
    if not sorted_vals:
        return None
    k = (len(sorted_vals) - 1) * p / 100
    lo, hi = int(k), min(int(k) + 1, len(sorted_vals) - 1)
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (k - lo)


def max_in_window(ts, window_us):
    """Most values of sorted ts in any closed window [t, t + window_us], and
    where it starts."""
    best, at, j = 0, None, 0
    for i, t in enumerate(ts):
        while ts[j] + window_us < t:
            j += 1
        if i - j + 1 > best:
            best, at = i - j + 1, ts[j]
    return best, at


def windows_over(ts, window_us, limit):
    """Windows [t, t + window_us] starting at each value of sorted ts that hold
    more than limit values."""
    over, j = 0, 0
    for i, t in enumerate(ts):
        j = max(j, i)
        while j < len(ts) and ts[j] <= t + window_us:
            j += 1
        if j - i > limit:
            over += 1
    return over


def load(path):
    recs, stats, truncated, bad, frame_lines = [], None, False, 0, 0
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                o = json.loads(line)
            except json.JSONDecodeError:
                bad += 1
                continue
            if "stats" in o:
                stats = o["stats"]
            elif o.get("truncated"):
                truncated = True
            elif "dir" in o and "ts_us" in o:
                recs.append(o)
            elif "ev" in o and "ts_us" in o:
                frame_lines += 1
            else:
                bad += 1
    return recs, stats, truncated, bad, frame_lines


def summarize(recs, stats, truncated, bad, frame_lines=0):
    r = {"records": len(recs), "unparsed_lines": bad, "frame_lines": frame_lines, "truncated": truncated, "stats": stats}
    if not recs:
        return r
    t0 = min(x["ts_us"] for x in recs)
    t1 = max(x["ts_us"] for x in recs)
    r["start_ts_us"], r["duration_s"] = t0, (t1 - t0) / 1e6

    per_type = {"in": Counter(), "out": Counter()}
    for x in recs:
        per_type[x["dir"]][x["type"]] += 1
    r["datagrams"] = {d: dict(sorted(c.items())) for d, c in per_type.items()}
    r["datagrams_total"] = {d: sum(c.values()) for d, c in per_type.items()}
    r["verdicts"] = dict(Counter(f"{x['dir']}:{x['verdict']}" for x in recs))

    data = sorted((x for x in recs if x["dir"] == "in" and x["type"] == "DATA" and x["verdict"] == "ok"), key=lambda x: x["ts_us"])
    sizes = sorted(x["size"] for x in data)
    if sizes:
        r["data_size"] = {
            "count": len(sizes),
            "min": sizes[0],
            "median": statistics.median(sizes),
            "p95": pct(sizes, 95),
            "max": sizes[-1],
            "buckets": {f"{lo}-{hi}" if hi < 10**9 else f">{lo - 1}": sum(1 for s in sizes if lo <= s <= hi) for lo, hi in BUCKETS},
        }

    # retransmits, gaps, reordering
    seen, dups, reorder, max_seq = set(), 0, 0, None
    dup_flags = []
    for x in data:
        s = x.get("seq")
        if s is None:
            dup_flags.append(False)
            continue
        if s in seen:
            dups += 1
            dup_flags.append(True)
        else:
            seen.add(s)
            dup_flags.append(False)
            if max_seq is not None and s < max_seq:
                reorder += 1
        max_seq = s if max_seq is None else max(max_seq, s)
    r["data_in"] = len(data)
    r["retransmits_or_duplicates"] = dups
    r["reordered_first_arrivals"] = reorder
    if seen:
        lo, hi = min(seen), max(seen)
        missing = (hi - lo + 1) - len(seen)
        gaps, run = [], None
        for s in sorted(seen):
            if run is not None and s > run[1] + 1:
                gaps.append({"from": run[1] + 1, "to": s - 1, "len": s - run[1] - 1})
            run = (s, s) if run is None else (run[0], s)
        r["sequence"] = {
            "min": lo,
            "max": hi,
            "unique": len(seen),
            "missing": missing,
            "gap_runs": len(gaps),
            "largest_gaps": sorted(gaps, key=lambda g: -g["len"])[:5],
        }

    # inter-arrival jitter of DATA
    ts = [x["ts_us"] for x in data]
    ia = [(b - a) / 1000 for a, b in zip(ts, ts[1:])]
    if ia:
        med = statistics.median(ia)
        dev = sorted(abs(d - med) for d in ia)
        j = 0.0
        for d in ia:
            j += (abs(d - med) - j) / 16
        sia = sorted(ia)
        r["jitter_ms"] = {
            "interarrival_p50": pct(sia, 50),
            "interarrival_p95": pct(sia, 95),
            "interarrival_p99": pct(sia, 99),
            "deviation_p50": pct(dev, 50),
            "deviation_p95": pct(dev, 95),
            "deviation_p99": pct(dev, 99),
            "rfc3550_style": j,
            "max_interarrival": sia[-1],
        }

    # bursts: most DATA in any 1 ms
    if ts:
        n, at = max_in_window(ts, 1000)
        r["max_data_in_1ms"] = {"count": n, "at_ts_us": at, "windows_over_8": windows_over(ts, 1000, 8)}

    # throughput per 10 s window and per-second timeline
    inbound = [x for x in recs if x["dir"] == "in" and x["verdict"] == "ok"]
    nsec = int((t1 - t0) // 1_000_000) + 1
    tl = [{"second": s, "packets_in": 0, "bytes_in": 0, "data_in": 0, "retransmits": 0, "packets_out": 0} for s in range(nsec)]
    data_ids = {id(x): f for x, f in zip(data, dup_flags)}
    for x in recs:
        row = tl[int((x["ts_us"] - t0) // 1_000_000)]
        if x["dir"] == "out":
            row["packets_out"] += 1
        elif x["verdict"] == "ok":
            row["packets_in"] += 1
            row["bytes_in"] += x["size"]
            if id(x) in data_ids:
                row["data_in"] += 1
                row["retransmits"] += data_ids[id(x)]
    r["timeline"] = tl
    win = defaultdict(int)
    for x in inbound:
        win[int((x["ts_us"] - t0) // 10_000_000)] += x["size"]
    nwin = int((t1 - t0) // 10_000_000)  # full windows
    keep = list(range(nwin)) if nwin >= 1 else [0]
    kb = [win[w] * 8 / 1000 / (10 if nwin >= 1 else max(r["duration_s"], 1e-3)) for w in keep]
    r["throughput_kbps_10s"] = {"windows": len(kb), "min": min(kb), "mean": sum(kb) / len(kb), "max": max(kb)}

    # per-link address changes (inbound packets only)
    links = {}
    for x in sorted((x for x in recs if x["dir"] == "in"), key=lambda x: x["ts_us"]):
        l = links.setdefault(x["link_id"], {"addrs": [], "changes": 0, "packets": 0})
        l["packets"] += 1
        if not l["addrs"] or l["addrs"][-1] != x["addr"]:
            if l["addrs"]:
                l["changes"] += 1
            l["addrs"].append(x["addr"])
    for l in links.values():
        l["distinct_addrs"] = len(set(l["addrs"]))
        l["addrs"] = l["addrs"][:10]
    r["links"] = {str(k): v for k, v in sorted(links.items())}
    return r


def fmt(v, nd=2):
    return "-" if v is None else (f"{v:.{nd}f}" if isinstance(v, float) else str(v))


def print_report(r):
    print(f"records: {r['records']}  unparsed lines: {r['unparsed_lines']}  frame lines: {r.get('frame_lines', 0)}  truncated: {r['truncated']}")
    if r["records"] == 0:
        return
    print(f"duration: {r['duration_s']:.1f} s")
    for d in ("in", "out"):
        print(f"datagrams {d}: {r['datagrams_total'][d]}  " + ", ".join(f"{k}={v}" for k, v in r["datagrams"][d].items()))
    print("verdicts: " + ", ".join(f"{k}={v}" for k, v in sorted(r["verdicts"].items())))
    ds = r.get("data_size")
    if ds:
        print(f"DATA size (n={ds['count']}): min {ds['min']}  median {fmt(ds['median'], 0)}  p95 {fmt(ds['p95'], 0)}  max {ds['max']}")
        print("  buckets: " + ", ".join(f"{k}:{v}" for k, v in ds["buckets"].items() if v))
    print(f"DATA in: {r['data_in']}  retransmits/duplicates: {r['retransmits_or_duplicates']}  reordered: {r['reordered_first_arrivals']}")
    sq = r.get("sequence")
    if sq:
        print(f"sequence {sq['min']}..{sq['max']}: unique {sq['unique']}, missing {sq['missing']} in {sq['gap_runs']} runs")
        for g in sq["largest_gaps"]:
            print(f"  gap {g['from']}..{g['to']} ({g['len']})")
    j = r.get("jitter_ms")
    if j:
        print("inter-arrival ms: p50 {} p95 {} p99 {} max {}".format(*(fmt(j[k]) for k in ("interarrival_p50", "interarrival_p95", "interarrival_p99", "max_interarrival"))))
        print("  deviation from median ms: p50 {} p95 {} p99 {}; RFC3550-style {}".format(*(fmt(j[k]) for k in ("deviation_p50", "deviation_p95", "deviation_p99", "rfc3550_style"))))
    b = r.get("max_data_in_1ms")
    if b:
        print(f"max DATA in 1 ms: {b['count']} (at ts_us {b['at_ts_us']}); 1 ms windows over 8: {b['windows_over_8']}")
    t = r["throughput_kbps_10s"]
    print(f"throughput (10 s windows, n={t['windows']}): min {t['min']:.0f}  mean {t['mean']:.0f}  max {t['max']:.0f} kbit/s")
    for k, v in r["links"].items():
        print(f"link {k}: {v['packets']} packets in, {v['distinct_addrs']} address(es), {v['changes']} change(s)" + (f"  {v['addrs']}" if v["changes"] else ""))
    print("final stats: " + (json.dumps(r["stats"], sort_keys=True) if r["stats"] is not None else "(none)"))


def self_test():
    d = Path(tempfile.mkdtemp(prefix="trace-selftest-"))
    p = d / "t.jsonl"
    base = 1_700_000_000_000_000
    lines = []

    def rec(t_ms, dir_, link, addr, typ, size, verdict="ok", seq=None, txc=0):
        o = {"ts_us": base + t_ms * 1000, "dir": dir_, "link_id": link, "addr": addr, "type": typ, "tx_counter": txc, "size": size, "verdict": verdict}
        if seq is not None:
            o["seq"] = seq
        lines.append(json.dumps(o))

    lines.append(json.dumps({"ts_us": base, "dir": "in", "link_id": 0, "addr": "192.0.2.7:5000", "type": "LINK_HELLO", "tx_counter": 0, "size": 90, "verdict": "ok"}))
    # 100 DATA seq 0..99 every 10 ms, 1200 bytes, seq 50..54 never arrive
    for s in range(100):
        if 50 <= s <= 54:
            continue
        rec(10 + s * 10, "in", 0, "192.0.2.7:5000" if s < 80 else "192.0.2.7:5001", "DATA", 1200 if s % 10 else 800, seq=s, txc=s + 1)
    rec(1015, "in", 1, "198.51.100.2:6000", "DATA", 1200, seq=10, txc=500)  # retransmit of 10
    rec(1016, "in", 1, "198.51.100.2:6000", "DATA", 1200, seq=20, txc=501)  # retransmit of 20
    rec(1017, "in", 1, "198.51.100.2:6000", "DATA", 1200, seq=999, verdict="auth_failed")  # rejected: not DATA-in
    for i in range(10):
        rec(100 + i * 100, "out", 0, "192.0.2.7:5000", "ACK", 60)
    # SWIRL-194: media fields on DATA and frame lines change nothing here.
    o = json.loads(lines[1])
    o.update({"frame_type": "audio", "capture_ts": 5, "frame_seq": 0, "frag_index": 0, "frag_count": 1})
    lines[1] = json.dumps(o)
    lines.append(json.dumps({"ts_us": base + 1_100_000, "ev": "release", "feed": 0, "frame_type": "audio", "capture_ts": 5, "frame_seq": 0, "size": 300, "now_us": 1, "release_us": 2}))
    lines.append(json.dumps({"ts_us": base + 1_100_001, "ev": "lost", "feed": 0, "first_frame_seq": 1, "count": 1, "frame_type": None}))
    lines.append(json.dumps({"ts_us": base + 12_000_000, "truncated": True}))
    lines.append(json.dumps({"ts_us": base + 12_000_100, "stats": {"rx": 95, "lost": 5}}))
    p.write_text("\n".join(lines) + "\n")

    r = summarize(*load(p))
    print_report(r)
    tl = d / "tl.csv"
    write_timeline(r, tl)
    errs = []

    def check(name, got, want):
        if got != want:
            errs.append(f"{name}: got {got!r}, want {want!r}")

    check("data_in", r["data_in"], 97)
    check("frame lines", (r["frame_lines"], r["unparsed_lines"]), (2, 0))
    check("retransmits", r["retransmits_or_duplicates"], 2)
    check("missing", r["sequence"]["missing"], 5)
    check("gap run", r["sequence"]["largest_gaps"], [{"from": 50, "to": 54, "len": 5}])
    check("in total", r["datagrams_total"]["in"], 1 + 95 + 2 + 1)
    check("out ACK", r["datagrams"]["out"], {"ACK": 10})
    check("verdict auth_failed", r["verdicts"].get("in:auth_failed"), 1)
    check("size min/max", (r["data_size"]["min"], r["data_size"]["max"]), (800, 1200))
    check("link0 changes", r["links"]["0"]["changes"], 1)
    check("link1 changes", r["links"]["1"]["changes"], 0)
    check("truncated", r["truncated"], True)
    check("stats", r["stats"], {"rx": 95, "lost": 5})
    check("timeline retransmits", sum(row["retransmits"] for row in r["timeline"]), 2)
    check("timeline csv rows", len(tl.read_text().splitlines()), len(r["timeline"]) + 1)
    # DATA every 10 ms, plus the two retransmits 1 ms apart (closed window)
    check("max DATA in 1 ms", (r["max_data_in_1ms"]["count"], r["max_data_in_1ms"]["windows_over_8"]), (2, 0))
    # [999, 1999] holds 9 (the window is closed at both ends)
    burst = [0, 100, 200, 300, 999, 1000, 1001, 1500, 1600, 1700, 1800, 1900, 1950, 5000]
    check("burst window", max_in_window(burst, 1000), (9, 999))
    check("burst over 8", windows_over(burst, 1000, 8), 1)
    check("burst over 5", windows_over(burst, 1000, 5), 6)
    check("empty", max_in_window([], 1000), (0, None))
    if errs:
        print("SELF-TEST FAIL")
        for e in errs:
            print("  -", e)
        sys.exit(1)
    print("SELF-TEST PASS")


def write_timeline(r, path):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["second", "packets_in", "bytes_in", "data_in", "retransmits", "packets_out"])
        w.writeheader()
        w.writerows(r.get("timeline", []))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("trace", nargs="?")
    ap.add_argument("--json", metavar="OUT", help="write the full summary as JSON")
    ap.add_argument("--timeline", metavar="OUT", help="write per-second rows (packets, bytes, retransmits) as CSV")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        self_test()
        return
    if not a.trace:
        ap.error("a trace file is required")
    if not Path(a.trace).is_file():
        sys.exit(f"error: no such file: {a.trace}")
    r = summarize(*load(a.trace))
    print_report(r)
    if a.json:
        out = {k: v for k, v in r.items() if k != "timeline"}
        Path(a.json).write_text(json.dumps(out, indent=2))
    if a.timeline:
        write_timeline(r, a.timeline)


if __name__ == "__main__":
    main()
