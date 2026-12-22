#!/usr/bin/env python3
"""Add the link of each packet to a bitrate trace recorded before SWIRL-36.

Since SWIRL-36 a bitrate trace's `d` lines (crates/ingest/src/bitrate_trace.rs)
carry the link a packet arrived on (`li`, left out for 0) and whether it was
a copy of a seq the session already had from another link (`dup`), so
`examples/bitrate-replay.rs` runs a session with several links the way the
ingest ran it. An older trace has neither and replays as one link. This
takes the link of each `d` line from the session's packet trace
(crates/ingest/src/trace.rs, `link_id` per datagram), matched by
`tx_counter` (one per sealed datagram, so unique in a session), and sets
`dup` on a seq seen before while more than one link has been seen (the
ingest's own duplicate test also counts a seq behind its ACK point; this one
only a seq seen before). Every other line is copied as it is.

Only `tx_counter` and `link_id` are read from the packet trace; nothing else
of it (addresses in particular) is written or printed. A `d` line whose
counter is not in the packet trace keeps link 0 and is counted.

usage:
  python3 -I scripts/trace/add-link-ids.py BITRATE.jsonl PACKET_TRACE.jsonl[.gz] OUT.jsonl
  python3 -I scripts/trace/add-link-ids.py --self-test
  cargo run --release -p ingest --example bitrate-replay -- OUT.jsonl
"""
import gzip
import json
import os
import sys
import tempfile


def links_by_counter(packet_trace):
    """tx_counter -> link_id of every authentic incoming DATA datagram."""
    opener = gzip.open if packet_trace.endswith(".gz") else open
    out = {}
    with opener(packet_trace, "rt") as f:
        for line in f:
            if '"DATA"' not in line:
                continue
            r = json.loads(line)
            if r.get("dir") == "in" and r.get("type") == "DATA" and r.get("verdict") == "ok":
                out[r["tx_counter"]] = r.get("link_id", 0)
    return out


def annotate(bitrate_trace, links, out):
    """Writes `bitrate_trace` to `out` with `li`/`dup`; returns counts."""
    seen = set()
    links_seen = set()
    n = missing = dups = 0
    with open(bitrate_trace) as f, open(out, "w") as o:
        for line in f:
            if not line.startswith('{"k":"d"'):
                o.write(line)
                continue
            d = json.loads(line)
            d.pop("li", None)
            d.pop("dup", None)
            li = links.get(d["c"])
            if li is None:
                missing += 1
                li = 0
            links_seen.add(li)
            if li:
                d["li"] = li
            if d["s"] in seen and len(links_seen) > 1:
                d["dup"] = True
                dups += 1
            seen.add(d["s"])
            n += 1
            o.write(json.dumps(d, separators=(",", ":")) + "\n")
    return n, missing, dups, sorted(links_seen)


def self_test():
    with tempfile.TemporaryDirectory() as d:
        pt = os.path.join(d, "p.jsonl")
        bt = os.path.join(d, "b.jsonl")
        out = os.path.join(d, "o.jsonl")
        with open(pt, "w") as f:
            for c, li in [(1, 0), (2, 1), (3, 0), (4, 1)]:
                f.write(json.dumps({"ts_us": c, "dir": "in", "link_id": li, "addr": "192.0.2.1:9",
                                    "type": "DATA", "tx_counter": c, "seq": 0, "size": 9,
                                    "verdict": "ok"}) + "\n")
        with open(bt, "w") as f:
            f.write('{"k":"start"}\n')
            for c, s in [(1, 0), (2, 0), (3, 1), (4, 2), (9, 3)]:
                f.write(json.dumps({"k": "d", "t": c, "c": c, "s": s}, separators=(",", ":")) + "\n")
            f.write('{"k":"u","t":5}\n')
        n, missing, dups, seen = annotate(bt, links_by_counter(pt), out)
        assert (n, missing, dups, seen) == (5, 1, 1, [0, 1]), (n, missing, dups, seen)
        lines = open(out).read().splitlines()
        assert lines[0] == '{"k":"start"}' and lines[-1] == '{"k":"u","t":5}'
        d = [json.loads(x) for x in lines[1:-1]]
        assert [x.get("li", 0) for x in d] == [0, 1, 0, 1, 0]
        assert [x.get("dup", False) for x in d] == [False, True, False, False, False]
        assert "192.0.2" not in open(out).read()
    print("self-test ok")


def main():
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        return
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    n, missing, dups, seen = annotate(sys.argv[1], links_by_counter(sys.argv[2]), sys.argv[3])
    print(f"{n} DATA lines, links {seen}, {dups} duplicates, {missing} not in the packet trace (link 0)")


if __name__ == "__main__":
    main()
