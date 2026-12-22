#!/usr/bin/env python3
"""Turn an ingest packet trace into a bitrate trace for the replay tool.

A run recorded without SWL_BITRATE_TRACE_DIR has no bitrate trace, but the
packet trace (crates/ingest/src/trace.rs, SWIRL-194 media fields) has every
authentic DATA packet with what the controller reads: arrival, tx_counter,
seq, capture_ts, frame_seq, frame type, fragment and size. This writes them
as `d` lines of a bitrate trace (crates/ingest/src/bitrate_trace.rs) under a
header with the default settings and `enabled: false`, so
`examples/bitrate-replay.rs` steps the production controller every 10 ms
(as for a control-off recording) instead of at the recorded session steps.

Limits: the packet trace stamps a packet when the session task handles it,
about 0.1 ms off the controller's arrival time; the session clock's zero is
taken as 99 ms before the first traced datagram (as in the traces this was
checked on); the header is the SWIRL-159 default tuning (floor 500, ceiling
6000, start 2500), so pass the session's real limits with --floor/--ceiling
if they differed. Checked on a session recorded with both traces: the same
cuts within 10 ms and 2 % depth (one more at the end); on the 2026-11-26
bike ride 91 cuts replayed against 94 recorded, and 156 of 165 10 s stats
targets within 10 %. Checked with the replay tool of 9dbc8ab; a later
`Tuning` with new fields needs them added below.

With two or more links (SWIRL-36) each `d` line carries its `link_id` as
`li` (left out for 0) and `dup` for a seq already seen on another link, as
the ingest records them now (the ingest's own duplicate test also counts a
seq behind its ACK point; this one only a seq seen before).

No addresses, keys or session ids are written (`session` is "x").

usage:
  python3 -I scripts/trace/packet-to-bitrate-trace.py PACKET_TRACE.jsonl OUT.jsonl [--floor 500] [--ceiling 6000] [--start 2500]
  cargo run --release -p ingest --example bitrate-replay -- OUT.jsonl --csv-dir csv
"""
import argparse
import json

FT = {"video_key": 1, "video_delta": 2, "video_config": 3, "audio": 4, "audio_config": 5}

TUNING = {
    "q_hi_us": 60000, "q_area_ms_s": 5.0, "q_rise_ms_s": 350.0, "q_rise_window_us": 200000,
    "cut_lookahead_us": 600000, "q_lo_us": 25000, "hold_us": 600000, "cut_factor": 0.85,
    "drain_s": 2.0, "min_cut": 0.5, "near_ramp": 1.03, "fast_ramp": 1.4, "probe_ramp": 1.08,
    "keyframe_allowance": True, "keyframe_floor": True, "stall_rule": True, "dispersion_ramp": True,
    "loss_guard": 0.15, "queue_window_us": 100000, "stall_gap_us": 80000, "stall_hold_us": 400000,
    "anchor_short_us": 200000, "anchor_long_us": 500000, "recut_factor": 2.0,
    "recut_margin_us": 150000, "near_window_us": 10000000, "outage_us": 300000,
    "resume_grace_us": 500000, "resume_q_us": 300000,
}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("packet_trace")
    ap.add_argument("out")
    ap.add_argument("--floor", type=int, default=500)
    ap.add_argument("--ceiling", type=int, default=6000)
    ap.add_argument("--start", type=int, default=2500)
    a = ap.parse_args()
    header = {
        "k": "start", "format": "swl-bitrate-trace", "version": 1, "session": "x",
        "started": "1970-01-01T00:00:00Z", "max_source": "env_fallback",
        "config": {
            "enabled": False,
            "limits": {"floor_kbps": a.floor, "ceiling_kbps": a.ceiling, "start_kbps": a.start},
            "tuning": TUNING, "feedback_interval_us": 100000, "no_target_us": 1000000,
            "eval_interval_us": 10000, "fixed_kbps": None,
        },
    }
    zero = None
    t = 0
    n = 0
    seen = set()
    links = set()
    with open(a.packet_trace) as f, open(a.out, "w") as o:
        o.write(json.dumps(header) + "\n")
        for line in f:
            r = json.loads(line)
            if "ts_us" not in r or "stats" in r:
                continue
            if zero is None:
                zero = r["ts_us"] - 99000
            t = r["ts_us"] - zero
            if (r.get("dir") == "in" and r.get("type") == "DATA" and r.get("verdict") == "ok"
                    and "frame_type" in r):
                d = {"k": "d", "t": t, "c": r["tx_counter"], "s": r["seq"],
                     "ts": r["capture_ts"], "fs": r["frame_seq"],
                     "ft": FT[r["frame_type"]], "fi": r["frag_index"],
                     "fc": r["frag_count"], "l": r["size"]}
                li = r.get("link_id", 0)
                links.add(li)
                if li:
                    d["li"] = li
                if r["seq"] in seen and len(links) > 1:
                    d["dup"] = True
                seen.add(r["seq"])
                o.write(json.dumps(d, separators=(",", ":")) + "\n")
                n += 1
        o.write(json.dumps({"k": "end", "t": t, "dropped": 0, "cuts": 0}) + "\n")
    print(f"{n} DATA packets; session clock zero = packet trace ts_us {zero}")


if __name__ == "__main__":
    main()
