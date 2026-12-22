#!/usr/bin/env python3
"""Loss and burst statistics of a stream, for the FEC sim (SWIRL-279).

  loss-stats.py INGEST_TRACE [--phone FRAME_TRACE] [--json OUT] [--models OUT.csv]
                [--gap N] [--drop-ms MS] [--window-min MIN]
  loss-stats.py --self-test

INGEST_TRACE: an ingest packet trace (SWL_TRACE_DIR, crates/ingest/src/
trace.rs) or a directory of them, one file per session
(<session_id>-<start>.jsonl). --phone: the phone's frame trace (version 2,
crates/sender/src/frame_trace.rs, its `rx` lines) or a directory of them
(frames-<session_id>-<ms>.jsonl), matched to the ingest sessions by
session id. Markdown to stdout; --json the same numbers; --models a CSV of
loss models for `fec-sim sim --models` (tools/fec-sim).

Per session, and per --window-min (default 10) window when the session is
longer:
  * Uplink IP loss before repair. One sealer counter per direction and
    session (crates/protocol/src/crypto.rs), a resend gets a new one, so
    the phone sent every tx_counter 0..max; the ones never seen in an
    authentic `dir:"in"` line are lost (reordering does not matter; losses
    after the last packet the ingest saw cannot be seen). Rejected lines
    (auth_failed, malformed, wrong_session) do not count as seen;
    queue_full ones do (they reached the ingest; counted apart).
  * Return-path loss (needs --phone): the counters of the ingest's
    `dir:"out"` lines (verdict ok) up to the highest one the phone got,
    minus the phone's `rx` counters.
  * Link drops: gaps of more than --drop-ms (1000) between packets that
    got through (uplink: ingest arrival times; return: the ingest's send
    times of the packets the phone got). Losses inside a drop are counted
    apart and left out of the bursts and the GE fit.
  * Bursts: lost packets with fewer than --gap N (4) received packets
    between them form one burst. Length in lost packets, and in ms: the
    time from its first to its last lost packet plus one packet interval
    (the median time between consecutive counters).
  * Gilbert-Elliott fit, in fec-sim's time-based terms (tools/fec-sim/src/
    loss.rs): bursts with two or more losses are the bad periods,
    single losses happen in the good state. mean_bad_ms = mean bad burst
    length in ms; p_bad = lost / sent packets within the bad bursts (first
    to last lost); p_good = single losses / sent packets outside bad
    bursts and drops; mean_good_ms = (time outside drops - time in bad
    bursts) / bad bursts. No bad burst: mean_good_ms 1, mean_bad_ms 0 (the
    sim's uniform model). drop_ms = mean drop length, drop_every_ms =
    duration / drops. This is a moment fit, not maximum likelihood: bad
    periods shorter than a packet interval look like single losses, and
    two close single losses look like a bad period (with uniform loss p
    a share 1-(1-p)^N of the bursts has 2+ losses).
  * RTT: the phone's probe replies (`rx` lines with rtt_us); without
    --phone, only the ingest's final srtt_us from its stats line.
  * Delivery gaps without loss: inter-arrival gaps of authentic DATA over
    50/100/200 ms with no lost counter between the two packets' counters
    (the phone sent nothing, or the network held packets).

Time stamps: the ingest's ts_us is its wall clock when the session task
handled the packet (not the kernel arrival time; a busy task bunches
packets), its out lines when it sent them. The phone's t_us is its boot
clock when its sender thread handled the datagram. Payload bytes are never
in either trace.
Stdlib only; run with python3 -I.
"""

import argparse
import bisect
import csv
import json
import random
import statistics
import sys
import tempfile
from pathlib import Path

REJECTED = {"auth_failed", "malformed", "wrong_session"}
PKT_BUCKETS = [(1, 1), (2, 2), (3, 5), (6, 10), (11, 20), (21, 50), (51, 10**9)]
MS_BUCKETS = [(0, 10), (10, 20), (20, 50), (50, 100), (100, 200), (200, 500), (500, 1000), (1000, 10**12)]
GAP_MS = (50, 100, 200)


def pct(vals, p):
    if not vals:
        return None
    v = sorted(vals)
    k = (len(v) - 1) * p / 100
    lo, hi = int(k), min(int(k) + 1, len(v) - 1)
    return v[lo] + (v[hi] - v[lo]) * (k - lo)


def dist(vals):
    return {"n": len(vals), "p50": pct(vals, 50), "p95": pct(vals, 95), "max": max(vals) if vals else None}


def read_jsonl(path):
    out = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return out


def files(p, pattern):
    p = Path(p)
    return sorted(p.glob(pattern)) if p.is_dir() else [p]


def load_ingest(path):
    """One session file: (session id from the name, in lines, out lines, stats)."""
    sid = path.name.split("-")[0]
    ins, outs, stats = [], [], None
    for o in read_jsonl(path):
        if "stats" in o:
            stats = o["stats"]
        elif o.get("dir") == "in":
            ins.append(o)
        elif o.get("dir") == "out":
            outs.append(o)
    return sid, ins, outs, stats


def load_phone(path):
    lines = read_jsonl(path)
    head = next((o for o in lines if o.get("trace") == "swl-sender-frames"), {})
    return head.get("session"), head.get("version"), [o for o in lines if o.get("ev") == "rx"]


def interpolate(seen, top):
    """Counters 0..top as (counter, ts_us, received), sorted by counter. A lost
    counter gets a time between its received neighbours (linear in counter)."""
    seq = [(c, seen.get(c), c in seen) for c in range(top + 1)]
    known = [c for c in range(top + 1) if c in seen]
    if not known:
        return []
    out = []
    for c, t, ok in seq:
        if not ok:
            i = bisect.bisect_left(known, c)
            a = known[i - 1] if i > 0 else None
            b = known[i] if i < len(known) else None
            if a is None:
                t = seen[b]
            elif b is None:
                t = seen[a]
            else:
                t = seen[a] + (seen[b] - seen[a]) * (c - a) / (b - a)
        out.append((c, t, ok))
    return out


def gaps_over(ts, limit_us):
    ts = sorted(ts)
    return [(a, b) for a, b in zip(ts, ts[1:]) if b - a > limit_us]


def analyze(seq, gap_n, drop_us):
    """Loss, drops, bursts and the GE fit of one counter sequence."""
    if not seq:
        return {"sent": 0}
    rx_ts = [t for _, t, ok in seq if ok]
    t0, t1 = min(t for _, t, _ in seq), max(t for _, t, _ in seq)
    dur_us = max(t1 - t0, 1)
    drops = gaps_over(rx_ts, drop_us)
    starts = [a for a, _ in drops]

    def in_drop(t):
        i = bisect.bisect_right(starts, t) - 1
        return i >= 0 and drops[i][0] < t < drops[i][1]

    diffs = [b[1] - a[1] for a, b in zip(seq, seq[1:]) if b[1] > a[1]]
    interval = statistics.median(diffs) if diffs else 0.0
    lost = [(i, c, t) for i, (c, t, ok) in enumerate(seq) if not ok]
    drop_lost = [x for x in lost if in_drop(x[2])]
    free = [x for x in lost if not in_drop(x[2])]
    bursts = []  # (first index, last index, lost, ms)
    for i, c, t in free:
        if bursts and i - bursts[-1][1] - 1 < gap_n:
            b = bursts[-1]
            bursts[-1] = [b[0], i, b[2] + 1, 0.0]
        else:
            bursts.append([i, i, 1, 0.0])
    for b in bursts:
        b[3] = (seq[b[1]][1] - seq[b[0]][1] + interval) / 1000
    drop_us_sum = sum(b - a for a, b in drops)
    bad = [b for b in bursts if b[2] >= 2]
    singles = sum(1 for b in bursts if b[2] == 1)
    bad_pkts = sum(b[1] - b[0] + 1 for b in bad)
    in_drop_n = sum(1 for _, t, _ in seq if in_drop(t))
    good_pkts = len(seq) - bad_pkts - in_drop_n
    bad_ms = sum(b[3] for b in bad)
    live_ms = (dur_us - drop_us_sum) / 1000
    if bad:
        ge = {"mean_good_ms": max(live_ms - bad_ms, 0.0) / len(bad), "mean_bad_ms": bad_ms / len(bad),
              "p_good": singles / good_pkts if good_pkts else 0.0, "p_bad": sum(b[2] for b in bad) / bad_pkts}
    else:
        ge = {"mean_good_ms": 1.0, "mean_bad_ms": 0.0, "p_good": len(free) / max(len(seq) - in_drop_n, 1), "p_bad": 0.0}
    ge["drop_ms"] = drop_us_sum / len(drops) / 1000 if drops else 0.0
    ge["drop_every_ms"] = dur_us / len(drops) / 1000 if drops else 0.0
    fb = ge["mean_bad_ms"] / (ge["mean_bad_ms"] + ge["mean_good_ms"])
    ge["model_loss_pct"] = 100 * (fb * ge["p_bad"] + (1 - fb) * ge["p_good"])

    lens = [b[2] for b in bursts]
    ms = [b[3] for b in bursts]
    pkt_hist = {(f"{lo}-{hi}" if hi < 10**9 else f">={lo}"): sum(1 for v in lens if lo <= v <= hi) for lo, hi in PKT_BUCKETS}
    ms_hist = {(f"{lo}-{hi}" if hi < 10**12 else f">={lo}"): sum(1 for v in ms if lo <= v < hi) for lo, hi in MS_BUCKETS}
    return {
        "sent": len(seq), "lost": len(lost), "loss_pct": 100 * len(lost) / len(seq),
        "duration_s": dur_us / 1e6, "packet_interval_ms": interval / 1000,
        "loss_outside_drops_pct": 100 * len(free) / max(len(seq) - in_drop_n, 1),
        "drops": {"n": len(drops), "lost_in_drops": len(drop_lost), "ms": [round((b - a) / 1000, 1) for a, b in drops]},
        "bursts": {"n": len(bursts), "single": singles, "packets": dist(lens), "ms": dist(ms),
                   "packets_hist": pkt_hist, "ms_hist": ms_hist},
        "ge": ge,
    }


def delivery_gaps(ins, lost_sorted):
    data = sorted((o["ts_us"], o["tx_counter"]) for o in ins if o.get("type") == "DATA" and o.get("verdict") == "ok")
    out = {f">{g}ms": 0 for g in GAP_MS}
    biggest = 0.0
    for (ta, ca), (tb, cb) in zip(data, data[1:]):
        gap = (tb - ta) / 1000
        lo, hi = min(ca, cb), max(ca, cb)
        i = bisect.bisect_right(lost_sorted, lo)
        if i < len(lost_sorted) and lost_sorted[i] < hi:
            continue
        biggest = max(biggest, gap)
        for g in GAP_MS:
            if gap > g:
                out[f">{g}ms"] += 1
    out["max_ms"] = biggest
    return out


def session(sid, ins, outs, stats, rx, a):
    drop_us = a.drop_ms * 1000
    seen = {}
    queue_full = 0
    for o in ins:
        if o.get("verdict") in REJECTED or "tx_counter" not in o:
            continue
        queue_full += o.get("verdict") == "queue_full"
        c = o["tx_counter"]
        seen[c] = min(seen.get(c, o["ts_us"]), o["ts_us"])
    r = {"session": sid, "queue_full": queue_full}
    if not seen:
        return r
    seq = interpolate(seen, max(seen))
    lost_sorted = [c for c, _, ok in seq if not ok]
    r["uplink"] = analyze(seq, a.gap, drop_us)
    r["kbps_in"] = 8 * sum(o.get("size", 0) for o in ins if o.get("verdict") not in REJECTED) / max(r["uplink"]["duration_s"], 1e-9) / 1000
    r["delivery_gaps_without_loss"] = delivery_gaps(ins, lost_sorted)
    t0 = seq[0][1]
    win_us = a.window_min * 60e6
    if seq[-1][1] - t0 > win_us:
        r["windows"] = []
        k = 0
        while t0 + k * win_us < seq[-1][1]:
            part = [x for x in seq if t0 + k * win_us <= x[1] < t0 + (k + 1) * win_us]
            if part:
                r["windows"].append({"from_min": k * a.window_min, "to_min": (k + 1) * a.window_min, "uplink": analyze(part, a.gap, drop_us)})
            k += 1
    r["rtt_ms"] = {"source": None}
    if rx is not None:
        got = {o["tx_counter"] for o in rx}
        sent = {o["tx_counter"]: o["ts_us"] for o in outs if o.get("verdict") == "ok"}
        top = max(got & set(sent), default=None)
        if top is not None:
            rseq = [(c, sent[c], c in got) for c in sorted(sent) if c <= top]
            r["return"] = analyze(rseq, a.gap, drop_us)
        rtts = [o["rtt_us"] / 1000 for o in rx if "rtt_us" in o]
        if rtts:
            r["rtt_ms"] = {"source": "phone probe replies", **dist(rtts)}
    if r["rtt_ms"]["source"] is None and stats and stats.get("srtt_us"):
        r["rtt_ms"] = {"source": "ingest final srtt (one value)", "n": 1, "p50": stats["srtt_us"] / 1000, "p95": None, "max": None}
    return r


def f(x, d=2):
    return "-" if x is None else f"{x:.{d}f}"


def md_dir(name, s):
    if not s.get("sent"):
        return [f"| {name} | no packets |"]
    b, g, dr = s["bursts"], s["ge"], s["drops"]
    return [
        f"| {name} loss before repair | {s['lost']} of {s['sent']} = {s['loss_pct']:.3f} % ({s['loss_outside_drops_pct']:.3f} % outside drops) |",
        f"| {name} link drops (> drop-ms) | {dr['n']} ({dr['lost_in_drops']} lost in them), ms {dr['ms'][:10]} |",
        f"| {name} bursts | {b['n']} ({b['single']} single); packets p50/p95/max {f(b['packets']['p50'], 0)}/{f(b['packets']['p95'], 1)}/{f(b['packets']['max'], 0)}; ms p50/p95/max {f(b['ms']['p50'], 1)}/{f(b['ms']['p95'], 1)}/{f(b['ms']['max'], 1)} |",
        f"| {name} burst packets histogram | {b['packets_hist']} |",
        f"| {name} burst ms histogram | {b['ms_hist']} |",
        f"| {name} GE fit (fec-sim) | mean_good_ms {g['mean_good_ms']:.1f}, mean_bad_ms {g['mean_bad_ms']:.1f}, p_good {g['p_good']:.5f}, p_bad {g['p_bad']:.3f}, drop_ms {g['drop_ms']:.0f}, drop_every_ms {g['drop_every_ms']:.0f} (model loss {g['model_loss_pct']:.3f} %) |",
    ]


def print_report(rs, a):
    print("# Loss statistics (loss-stats.py, SWIRL-279)\n")
    print(f"Burst gap N = {a.gap} received packets, link drop > {a.drop_ms} ms. Times: ingest ts_us = its wall clock when the session task handled the packet; phone t_us = boot clock at rx handling.\n")
    for r in rs:
        print(f"## Session {r['session']}\n")
        if "uplink" not in r:
            print("No authentic inbound packets.\n")
            continue
        u = r["uplink"]
        print("| What | Value |\n|---|---|")
        print(f"| Duration (ingest clock) | {u['duration_s']:.1f} s, {r['kbps_in']:.0f} kbit/s in, packet interval {u['packet_interval_ms']:.2f} ms |")
        for line in md_dir("Uplink", u):
            print(line)
        if r["queue_full"]:
            print(f"| Ingest queue_full (arrived, dropped in the ingest) | {r['queue_full']} |")
        if "return" in r:
            for line in md_dir("Return", r["return"]):
                print(line)
        else:
            print("| Return path | needs --phone (frame trace version 2) |")
        t = r["rtt_ms"]
        print(f"| RTT ms ({t['source'] or 'none'}) | p50 {f(t.get('p50'), 1)}, p95 {f(t.get('p95'), 1)}, max {f(t.get('max'), 1)} (n {t.get('n', 0)}) |")
        dg = r["delivery_gaps_without_loss"]
        print(f"| DATA gaps without loss | {', '.join(f'{k} {v}' for k, v in dg.items() if k != 'max_ms')}; max {dg['max_ms']:.1f} ms |")
        print()
        for w in r.get("windows", []):
            print(f"### {w['from_min']}-{w['to_min']} min\n\n| What | Value |\n|---|---|")
            for line in md_dir("Uplink", w["uplink"]):
                print(line)
            print()


def model_rows(rs):
    rows = []

    def row(name, s):
        if s and s.get("sent"):
            g = s["ge"]
            rows.append([name.replace(",", " "), round(g["mean_good_ms"], 3), round(g["mean_bad_ms"], 3), round(g["p_good"], 6), round(g["p_bad"], 6), round(g["drop_ms"], 1), round(g["drop_every_ms"], 1)])

    for r in rs:
        base = r["session"][:8]
        row(f"{base} all", r.get("uplink"))
        row(f"{base} all return", r.get("return"))
        for w in r.get("windows", []):
            row(f"{base} {w['from_min']}-{w['to_min']} min", w["uplink"])
    return rows


def write_models(rs, path):
    with open(path, "w", newline="") as fh:
        w = csv.writer(fh, lineterminator="\n")
        w.writerow(["name", "mean_good_ms", "mean_bad_ms", "p_good", "p_bad", "drop_ms", "drop_every_ms"])
        w.writerows(model_rows(rs))


def run(a):
    phones = {}
    if a.phone:
        for p in files(a.phone, "frames-*.jsonl"):
            sid, ver, rx = load_phone(p)
            if ver is not None and ver < 2:
                print(f"note: {p.name} is frame trace version {ver}: no rx lines", file=sys.stderr)
            phones[sid] = rx
    rs = []
    for p in (x for x in files(a.trace, "*.jsonl") if not x.name.startswith("frames-")):
        sid, ins, outs, stats = load_ingest(p)
        rx = phones.get(sid)
        if rx is None and len(phones) == 1 and a.phone and not Path(a.phone).is_dir():
            rx = next(iter(phones.values()))  # one file each: pair them
        rs.append(session(sid, ins, outs, stats, rx, a))
    return rs


def self_test():
    d = Path(tempfile.mkdtemp(prefix="loss-stats-selftest-"))
    rnd = random.Random(7)
    sid = "5719000000000001"
    base = 1_700_000_000_000_000
    lines, lost, out_lines, rx = [], set(), [], []
    n = 30_000
    t = base
    # 4 ms per packet; 3 % uniform loss; a 10-packet burst at 5000; a 1.5 s
    # drop at 20000 (60 s in, the phone still sends: 375 counters lost);
    # a 120 ms hold at 10000 with no loss.
    for c in range(n):
        t += 4000
        if c == 10000:
            t += 120_000
        drop = 20000 <= c < 20375
        burst = 5000 <= c < 5010
        if drop or burst or (rnd.random() < 0.03 and c not in (0, n - 1) and not 9998 <= c <= 10001):
            lost.add(c)
            continue
        lines.append({"ts_us": t + (2500 if c % 997 == 0 else 0), "dir": "in", "link_id": 0, "addr": "192.0.2.7:5000", "type": "DATA", "tx_counter": c, "seq": c, "size": 1200, "verdict": "ok"})
    lines.append({"ts_us": t, "dir": "in", "link_id": 0, "addr": "192.0.2.7:5000", "type": "DATA", "tx_counter": 77777, "size": 1200, "verdict": "auth_failed"})
    # Return path: 3000 ACKs, every 50th lost, probe RTTs 40..59 ms.
    for c in range(3000):
        out_lines.append({"ts_us": base + c * 40_000, "dir": "out", "link_id": 0, "addr": "192.0.2.7:5000", "type": "ACK", "tx_counter": c, "size": 60, "verdict": "ok"})
        if c % 50 != 25:
            o = {"t_us": 9_000_000 + c * 40_000, "ev": "rx", "link": 0, "type": "ACK", "tx_counter": c, "size": 60}
            if c % 10 == 0:
                o.update(type="PROBE", rtt_us=40_000 + (c // 10) % 20 * 1000)
            rx.append(o)
    lines.append({"ts_us": t + 1, "stats": {"srtt_us": 50_000}})
    (d / f"{sid}-20261128T100000Z.jsonl").write_text("\n".join(json.dumps(o) for o in lines + out_lines) + "\n")
    head = {"t_us": 1, "trace": "swl-sender-frames", "version": 2, "session": sid, "wall_us": 1, "feed_id": 0, "latency_us": 800000}
    (d / f"frames-{sid}-1.jsonl").write_text("\n".join(json.dumps(o) for o in [head] + rx) + "\n")

    errs = []

    def check(name, ok, got):
        if not ok:
            errs.append(f"{name}: {got}")

    a = argparse.Namespace(trace=str(d), phone=str(d), gap=4, drop_ms=1000.0, window_min=10.0)
    rs = run(a)
    print_report(rs, a)
    r = rs[0]
    u = r["uplink"]
    check("sent", u["sent"] == n, u["sent"])
    check("lost exact", u["lost"] == len(lost), (u["lost"], len(lost)))
    check("one drop", u["drops"]["n"] == 1 and u["drops"]["lost_in_drops"] == 375, u["drops"])
    check("drop ~1.5 s", 1495 < u["drops"]["ms"][0] < 1510, u["drops"]["ms"])
    check("10-burst found", u["bursts"]["packets"]["max"] >= 10, u["bursts"]["packets"])
    free_pct = u["loss_outside_drops_pct"]
    check("model loss = measured", abs(u["ge"]["model_loss_pct"] - free_pct) < 0.25 * free_pct, (u["ge"], free_pct))
    q = 1 - 0.97 ** 4
    single_share = u["bursts"]["single"] / u["bursts"]["n"]
    check("single share ~ (1-p)^N", abs(single_share - (1 - q)) < 0.03, (single_share, 1 - q))
    check("drop in model", abs(u["ge"]["drop_ms"] - u["drops"]["ms"][0]) < 1, u["ge"])
    dg = r["delivery_gaps_without_loss"]
    check("120 ms hold", dg[">100ms"] == 1 and dg[">200ms"] == 0 and 120 < dg["max_ms"] < 130, dg)
    rt = r["return"]
    check("return loss", rt["lost"] == 60 and rt["sent"] == 3000, (rt["lost"], rt["sent"]))
    check("return bursts single", rt["bursts"]["single"] == 60, rt["bursts"])
    check("rtt from phone", r["rtt_ms"]["source"] == "phone probe replies" and 49 <= r["rtt_ms"]["p50"] <= 50 and r["rtt_ms"]["max"] == 59, r["rtt_ms"])
    # Without --phone: no return path, RTT from the stats line.
    r2 = run(argparse.Namespace(trace=str(d), phone=None, gap=4, drop_ms=1000.0, window_min=10.0))[0]
    check("no return", "return" not in r2 and r2["rtt_ms"]["p50"] == 50.0, r2["rtt_ms"])
    # Windows: the 2 min session in 1 min windows.
    r3 = run(argparse.Namespace(trace=str(d), phone=None, gap=4, drop_ms=1000.0, window_min=1.0))[0]
    check("windows", len(r3["windows"]) == 3 and sum(w["uplink"]["sent"] for w in r3["windows"]) == n, [w["uplink"]["sent"] for w in r3.get("windows", [])])
    # Models CSV: fec-sim's columns, the return row named "<name> return".
    m = d / "m.csv"
    write_models(rs, m)
    rows = list(csv.reader(m.open()))
    check("csv", rows[0] == ["name", "mean_good_ms", "mean_bad_ms", "p_good", "p_bad", "drop_ms", "drop_every_ms"] and [x[0] for x in rows[1:]] == ["57190000 all", "57190000 all return"], rows[:3])
    # A clean time-based GE channel (fec-sim GE-med: 980/20 ms, 0.1 %/100 %)
    # at 4 ms packets: the fit lands near it.
    seen, tt, bad_until, next_bad, c = {}, 0.0, -1.0, rnd.expovariate(1 / 980), 0
    while tt < 1_200_000:
        if tt >= next_bad:
            bad_until = tt + rnd.expovariate(1 / 20)
            next_bad = bad_until + rnd.expovariate(1 / 980)
        p = 1.0 if tt < bad_until else 0.001
        if c == 0 or rnd.random() >= p:
            seen[c] = int(tt * 1000)
        c, tt = c + 1, tt + 4
    g = analyze(interpolate(seen, max(seen)), 4, 1e6)["ge"]
    check("GE fit near 980/20", 700 < g["mean_good_ms"] < 1300 and 14 < g["mean_bad_ms"] < 30 and g["p_bad"] > 0.8 and g["p_good"] < 0.004, g)
    print("\nGE fit of a 980/20 ms, 0.001/1.0 channel:", {k: round(v, 4) for k, v in g.items()})
    if errs:
        print("SELF-TEST FAIL:\n  " + "\n  ".join(errs))
        sys.exit(1)
    print("SELF-TEST PASS")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("trace", nargs="?", help="ingest packet trace file or directory")
    ap.add_argument("--phone", help="phone frame trace (version 2) file or directory")
    ap.add_argument("--json", metavar="OUT")
    ap.add_argument("--models", metavar="OUT.csv", help="loss models for fec-sim sim --models")
    ap.add_argument("--gap", type=int, default=4, help="received packets that end a burst (default 4)")
    ap.add_argument("--drop-ms", type=float, default=1000.0, help="no packets longer than this = link drop (default 1000)")
    ap.add_argument("--window-min", type=float, default=10.0, help="per-window stats for longer sessions (default 10)")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        self_test()
        return
    if not a.trace:
        ap.error("an ingest trace file or directory is required")
    if not Path(a.trace).exists() or (a.phone and not Path(a.phone).exists()):
        sys.exit("error: no such file or directory")
    rs = run(a)
    print_report(rs, a)
    if a.json:
        Path(a.json).write_text(json.dumps(rs, indent=2))
    if a.models:
        write_models(rs, a.models)


if __name__ == "__main__":
    main()
