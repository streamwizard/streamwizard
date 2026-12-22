#!/usr/bin/env python3
"""Join the phone, ingest and plugin frame traces and find audio shifts (SWIRL-194).

  join-frames.py --phone PHONE.jsonl --ingest TRACE.jsonl|DIR [--plugin FILE|DIR ...]
                 [--plugin-slot N] [--threshold-ms 5] [--near-ms 500] [--audio-frame-us N]
                 [--json OUT] [--brief]
  join-frames.py --self-test

Inputs
  --phone   the sender's frame trace (crates/sender/src/frame_trace.rs): the app's
            (files/frame-traces on the phone) or the fake phone's (--trace-dir).
  --ingest  the ingest's packet trace (SWL_TRACE_DIR, crates/ingest/src/trace.rs),
            a file or the directory; from a directory every file of the phone
            trace's session is read (a session that went idle and came back has
            more than one).
  --plugin  optional: the OBS plugin's frame trace (SWL_PLUGIN_TRACE_DIR, format
            below): files and/or directories (every frames-plugin-*.jsonl in
            them; one file per plugin connection), read together. The plugin
            trace has every source (slot) of the OBS process: --plugin-slot picks
            one, else the slot whose audio matches the most ingest stamps.

Join keys
  phone <-> ingest: (frame_type, capture_ts): the ingest's DATA lines carry the
  media header (frame_type, capture_ts, frame_seq, frag_index, frag_count) and its
  release lines the frame's capture_ts. frame_seq ties the ingest's lost/late lines
  to the phone's frames (the phone's start line has it).
  ingest <-> plugin: the ingest re-stamps every frame for the plugin (capture_ts =
  its scheduled release on the connection's clock, a frame_seq of its own per
  slot). The plugin rebuilds the original capture_ts through CLOCK_MAP (within
  1 ms, architecture 5.3) and writes it as orig_capture_ts; it is matched to the
  ingest's plugin_stamp pts (audio, silent fills included) or release capture_ts
  (video) within --match-us (default 2000 us).

Stages (audio, each against the stage before it)
  phone    capture -> phone send: frames never handed to the sender (a capture_ts
           step), dropped by the sender (reason), or whose every first send the
           send filter dropped (the fake phone's withheld frames) and that never
           reached the ingest; capture_ts steps.
  network  phone send -> ingest arrival: frames sent but never complete at the
           ingest (lost; the ingest's lost line is named if there is one).
  ingest   ingest arrival -> release and the plugin feed's audio stamps: frames
           not released (late), silent frames put into holes (fills), stamps left
           out or moved (drift correction in SWL_PLUGIN_AUDIO=continuous).
  plugin   ingest stamp -> OBS: the audio where OBS plays it from the timestamps the
           plugin hands over, against the frames' ingest stamps (see Shift) and,
           from the presented pictures, video moving against those stamps.
           The plugin stage also lists the pictures presented late (runs), the
           plugin's drops by reason, and its one-off events (anchor, reanchor,
           restart, audio_placed, audio_replaced); every shift of any stage gets
           the plugin events within --near-ms (default 500) of it.

Shift
  The audio's position against video if the stage's output audio were played
  sample-continuously (what OBS does for any jump under 70 ms): walking a stage's
  audio in order, E += (ts - previous ts) - previous frame duration. A missing frame
  moves the audio one frame earlier (-21.3 ms at 48 kHz), a filled hole moves it
  back (+21.3 ms), a timestamp step of +x ms is -x ms. A stage's shift at a frame is
  the change of E since the previous frame both stages have, minus the change at
  the stage before it (the phone stage: against perfectly continuous capture), so
  each shift is named once, at the stage it starts at. Every shift larger than the
  threshold is listed with its stage, frame, time and cause; the smaller ones are
  summed per stage as drift.
  The plugin stage: the audio is where OBS plays it, P (its obs_ts sample-continuously
  as above, with each chunk's own dur_ns: the resampler hands over 1023, 1024 or 1025
  sample frames, and about twice that once after holding a whole input frame; and a
  chunk with "placed":true at its own obs_ts, the plugin having reset OBS's audio), and
  its reference is the frame's own ingest stamp (the pictures go by the same mapped
  stamps): E = stamp - P. So a jump of the plugin's timestamps that OBS smooths away
  moves nothing (listed apart), a frame the plugin's continuous timeline loses is
  -21.3 ms, and a placement undoes whatever moved the audio off its stamps before
  (kind "placed"). The presentation clock's slew (SWIRL-102, up to 500 ppm) moves the
  audio and the pictures against the stamps alike: small drift in both the plugin's
  audio and its av_offset; only their difference is A/V. For the plugin stage, video
  moving against the ingest's stamps (from the presented ticks, smoothed over +-0.5 s)
  is listed as av_offset, with what the trace shows there: the phone's own picture
  stamps stepping (a frame interval off the usual one), pictures missing, or tick
  rounding (two pictures for one tick, a tick without a new picture: a camera off
  OBS's frame rate slips one picture per sweep, SWIRL-101/102). The plugin's summary
  line gives "pictures vs stamps" and "audio vs stamps" over the run (both carry the
  clock's slew, e.g. -40 ppm = -24 ms in 10 min: not an A/V error) and "pictures vs
  audio": each picture's tick against where the audio of its capture time plays
  (mean, range, first and last tenth of the run). That one is the A/V error of the
  plugin stage; half a frame of range is the tick rounding.
  Per stage the report also gives the audio-minus-video delay of the stage (start,
  end, change over the run; across two clocks only the change means anything).

Plugin trace format (SWIRL-194 part B, plugins/obs/src/swirl-trace.c; JSON lines)
  Off unless SWL_PLUGIN_TRACE_DIR is set when OBS loads the plugin. One file per
  plugin connection, <dir>/frames-plugin-<pid>-c<n>-<unix ms>.jsonl (n counts the
  connections of the OBS process from 1). t_us is the plugin's monotonic clock
  (os_gettime_ns()/1000, the clock of obs_ts_ns and tick_ns). Every event line has
  t_us, ev, slot (the source's slot, 0..63), frame_type ("video_key", "video_delta",
  "video_config", "audio", "audio_config", null when not known), capture_ts (as
  received: the ingest's re-stamp, connection clock us) and orig_capture_ts (the
  phone's capture_ts rebuilt through CLOCK_MAP, null without a mapping), then:
  {"t_us":..,"trace":"swl-plugin-frames","version":1,"wall_us":<Unix us at t_us>,
   "pid":..,"connection":<n>}                        first line (t_us: the connection began)
  "ev":"arrive",  "size":372,"capture_age_us":<the core's capture age, null if none>
                  a frame from the core (every frame of every type, before any check)
  "ev":"present", "obs_ts_ns":<obs_source_frame timestamp>,"tick_ns":<the OBS render
                  tick it was scheduled for>,"late":<scheduled too late for its own
                  tick: tick_ns is the next reachable one>,"early":<handed over before
                  its tick's half-frame lead (a decoder burst, SWIRL-177)>,
                  "deliver_late_us":<handed over this long after its planned time>
                  a picture handed to OBS (written when it is handed over)
  "ev":"audio",   "obs_ts_ns":<obs_source_audio timestamp>,"obs_ts_diff_ns":<minus the
                  previous chunk's of this slot, null for the first>,"frames":<sample
                  frames>,"rate":<Hz>,"dur_ns":<frames / rate, truncated>,"fill":false,
                  "placed":<OBS places it at its own timestamp: the plugin reset OBS's
                  audio first (a (re-)placement)>,"resampled":<on the resampler's output
                  timeline>,"ratio_ppm":..,"ts_err_us":<the resampler's timestamp error>,
                  "held_us":<what libswresample holds>
                  one chunk handed to OBS; capture_ts / orig_capture_ts are those of the
                  input frame it was made from (with the resampler engaged, its first
                  held_us of samples are from the frame before). The plugin makes no
                  silence of its own: fill is always false.
  "ev":"drop",    "size":..,"reason":<below>        a frame (or picture) left out
  "ev":"anchor",  "offset_ns":<OBS time - capture_ts*1000>   the presentation clock
                  anchored (one clock per connection, shared by every slot)
  "ev":"reanchor","shift_us":<how far this frame's OBS time moved>,"reason":
                  "clock_jump"|"pictures_late"|"decode_backlog"|"audio_late",
                  "own":<only this slot's own offset moved, the shared clock stayed
                  (SWIRL-190: other slots were on it)>,"own_offset_us":<that offset>
  "ev":"restart", "reason":"reset"|"epoch"|"reanchor"   a slot's presentation
                  starts again (feed reset or hold; the shared clock (re-)anchored;
                  this slot's own re-anchor)
  "ev":"audio_placed","phase_us":<the audio's tick phase>,"lead_us":..,"provisional":
                  <without a picture yet>         a slot's audio found its tick phase
  "ev":"audio_replaced","reason":"restart"|"first_picture"|"late"|"ts_jump",
                  "shift_us":<from OBS's audio timeline>,"late_max_us":..,
                  "dropped_frames":..,"dropped_us":..   the next chunk is placed again
  {"t_us":..,"stats":{"records":..,"lost_records":..,"truncated":..,"connection":<n>}}
                                                                        last line
  A {"truncated":true} line before the stats: the 256 MiB limit was reached.
  Drop reasons: "unsupported" (unknown frame type, pixel or sample format),
  "invalid" (empty or too large), "no_memory", "stopped" (the source went away),
  "reset" (feed offline, lost or failed (a hold), or a new output key: queue and
  waiting pictures flushed), "queue_overflow" (the
  decode queue overflowed: its media, and the waiting pictures, flushed),
  "waiting_keyframe" (a delta while video waits for a keyframe), "no_config" (before
  any codec config), "decoder_open", "decode" (the decoder failed on it), "bad_ts",
  "waiting_picture" (audio before the first picture's tick phase, up to 0.5 s),
  "late" (audio OBS has already played past), "near" (audio OBS would smooth onto
  its old chain while a re-placement waits). Frames the core gated never reach the
  plugin (the core's stats count them). The plugin's core does not hand the
  connection's frame_seq to the plugin, so there is none.
  Never media bytes, keys, secrets, output keys or URLs. Unknown events are skipped.
  Fields this script reads: ev, slot, frame_type, orig_capture_ts, t_us, obs_ts_ns,
  tick_ns (else obs_ts_ns), late, frames, rate, dur_ns, fill, placed, reason and the
  one-off events' fields.

Stdlib only; run with python3 -I.
"""

import argparse
import json
import statistics
import sys
import tempfile
from bisect import bisect_left
from collections import defaultdict
from pathlib import Path

VIDEO = ("video_key", "video_delta")
STAGES = ("phone", "network", "ingest", "plugin")


def read_jsonl(path):
    out, bad = [], 0
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                bad += 1
    return out, bad


# ---------------------------------------------------------------------------
# Loading


def load_phone(path):
    lines, bad = read_jsonl(path)
    header = next((o for o in lines if o.get("trace") == "swl-sender-frames"), {})
    frames = {}
    by_seq = {}
    for o in lines:
        ev = o.get("ev")
        if ev is None or ev == "rx":  # rx lines (version 2) have no frame
            continue
        key = (o["frame_type"], o["capture_ts"])
        fr = frames.setdefault(key, {"frame_type": o["frame_type"], "capture_ts": o["capture_ts"], "size": o.get("size")})
        if ev == "queued":
            fr["queued"] = o["t_us"]
            fr["depth"] = o.get("depth")
        elif ev == "start":
            fr["start"] = o["t_us"]
            fr["frame_seq"] = o.get("frame_seq")
            if fr["frame_seq"] is not None:
                by_seq[fr["frame_seq"]] = key
        elif ev == "sent":
            fr["sent"] = o["t_us"]
            fr["frags"] = o.get("frags", 1)
            fr["filtered"] = o.get("filtered", 0)
            fr["failed"] = o.get("failed", 0)
        elif ev == "drop":
            fr["drop"] = o.get("reason", "?")
            fr["drop_t"] = o["t_us"]
    return {"header": header, "frames": frames, "by_seq": by_seq, "bad": bad}


def ingest_files(path, session):
    p = Path(path)
    if p.is_file():
        return [p]
    files = sorted(p.glob("*.jsonl"))
    if session:
        mine = [f for f in files if f.name.startswith(session)]
        if mine:
            return mine
    if len(files) == 1:
        return files
    names = ", ".join(f.name for f in files) or "none"
    sys.exit(f"error: no ingest trace for session {session or '?'} in {path} (files: {names})")


def load_ingest(files):
    data = {}
    release = {}
    stamps = []
    lost, late = [], []
    bad = 0
    for f in files:
        lines, b = read_jsonl(f)
        bad += b
        for o in lines:
            if o.get("dir") == "in" and o.get("type") == "DATA" and o.get("verdict") == "ok" and "frame_type" in o:
                key = (o["frame_type"], o["capture_ts"])
                d = data.setdefault(key, {"frame_seq": o.get("frame_seq"), "frag_count": o.get("frag_count", 1), "seen": set(), "first": o["ts_us"], "complete": None})
                d["seen"].add(o.get("frag_index", 0))
                if d["complete"] is None and len(d["seen"]) >= d["frag_count"]:
                    d["complete"] = o["ts_us"]
            ev = o.get("ev")
            if ev == "release":
                key = (o["frame_type"], o["capture_ts"])
                rel = o.get("release_us")
                now = o.get("now_us", 0)
                release[key] = {
                    "frame_seq": o.get("frame_seq"),
                    "ts_us": o["ts_us"],
                    "release_us": rel if rel is not None else now,
                    "wall_us": o["ts_us"] + ((rel - now) if rel is not None else 0),
                }
            elif ev == "plugin_stamp" and o.get("frame_type") == "audio":
                stamps.append({"capture_ts": o["capture_ts"], "pts": o["pts"], "stamp_us": o["stamp_us"], "fill": bool(o.get("fill")), "wall_us": o["ts_us"]})
            elif ev == "lost":
                lost.append(o)
            elif ev == "late":
                late.append(o)
    stamps.sort(key=lambda s: s["stamp_us"])
    lost_seqs = {}
    for o in lost:
        for k in range(o.get("count", 0)):
            lost_seqs[(o.get("first_frame_seq", 0) + k) & 0xFFFFFFFF] = o.get("frame_type")
    late_seqs = {o.get("frame_seq"): o.get("frame_type") for o in late}
    return {"data": data, "release": release, "stamps": stamps, "lost": lost_seqs, "late": late_seqs, "bad": bad, "files": [str(f) for f in files]}


PLUGIN_EVENTS = ("anchor", "reanchor", "restart", "audio_placed", "audio_replaced")


def plugin_files(paths):
    out = []
    for p in paths:
        p = Path(p)
        if p.is_dir():
            out += sorted(p.glob("frames-plugin-*.jsonl")) or sorted(p.glob("*.jsonl"))
        else:
            out.append(p)
    return out


def load_plugin(paths, slot=None):
    """Every file's events per slot; slot None: chosen in analyze() (select_slot)."""
    files = plugin_files(paths)
    slots = defaultdict(lambda: {"audio": [], "present": [], "drops": [], "events": [], "arrive": 0})
    bad = unknown = 0
    stats, headers = [], []
    for f in files:
        lines, b = read_jsonl(f)
        bad += b
        for o in lines:
            if o.get("trace") == "swl-plugin-frames":
                headers.append(o)
                continue
            if "stats" in o:
                stats.append(o["stats"])
                continue
            ev = o.get("ev")
            if ev is None:
                continue
            s = slots[o.get("slot", 0)]
            if ev == "audio":
                s["audio"].append(o)
            elif ev == "present":
                s["present"].append(o)
            elif ev == "arrive":
                s["arrive"] += 1
            elif ev == "drop":
                s["drops"].append(o)
            elif ev in PLUGIN_EVENTS:
                s["events"].append(o)
            else:
                unknown += 1
    for s in slots.values():
        s["audio"].sort(key=lambda o: o.get("obs_ts_ns") or 0)
        s["present"].sort(key=lambda o: o.get("obs_ts_ns") or 0)
    return {
        "slots": dict(slots),
        "slot": slot,
        "files": [str(f) for f in files],
        "bad": bad,
        "unknown_events": unknown,
        "stats": stats,
        "headers": headers,
    }


def select_slot(plugin, stamps, match_us):
    """The slot to join: the given one, the only one, or the one whose audio matches the most
    ingest plugin_stamp pts."""
    slots = plugin["slots"]
    if plugin["slot"] is not None:
        return plugin["slot"]
    if len(slots) <= 1:
        return next(iter(slots), 0)
    pts = sorted(s["pts"] for s in stamps)
    best, best_n = None, -1
    for k in sorted(slots):
        n = sum(1 for o in slots[k]["audio"] if o.get("orig_capture_ts") is not None and nearest(pts, o["orig_capture_ts"], match_us) is not None)
        if n > best_n:
            best, best_n = k, n
    return best


# ---------------------------------------------------------------------------
# Analysis


def median(v):
    return statistics.median(v) if v else None


def nearest(sorted_keys, x, tol):
    """Index of the value in sorted_keys nearest to x within tol, else None."""
    i = bisect_left(sorted_keys, x)
    best = None
    for j in (i - 1, i):
        if 0 <= j < len(sorted_keys) and abs(sorted_keys[j] - x) <= tol:
            if best is None or abs(sorted_keys[j] - x) < abs(sorted_keys[best] - x):
                best = j
    return best


def walk(seq, dur):
    """E per real frame of a stage's audio output. seq: [(ts_us, key or None, dur_us or None
    [, placed])] in output order; key None = a fill; placed: put at its own timestamp, so the
    jump before it moves nothing. Returns {key: (E_us, position)} and the fills' positions."""
    e, out, fills = 0.0, {}, []
    prev_ts, prev_dur = None, dur
    for pos, item in enumerate(seq):
        ts, key, d = item[0], item[1], item[2]
        placed = len(item) > 3 and item[3]
        if placed:
            e = 0.0  # played at its own timestamp
        elif prev_ts is not None:
            e += (ts - prev_ts) - prev_dur
        prev_ts, prev_dur = ts, (d if d else dur)
        if key is None:
            fills.append(pos)
        else:
            out[key] = (e, pos)
    return out, fills


def delay_stats(pairs):
    """pairs: [(capture_ts, delay_us)] -> start/end median (first/last 10 %) in ms."""
    if not pairs:
        return None
    pairs = sorted(pairs)
    n = max(1, len(pairs) // 10)
    a = [d for _, d in pairs[:n]]
    b = [d for _, d in pairs[-n:]]
    return {"n": len(pairs), "median_ms": statistics.median(d for _, d in pairs) / 1000, "start_ms": statistics.median(a) / 1000, "end_ms": statistics.median(b) / 1000}


def av_delay(audio_pairs, video_pairs):
    a, v = delay_stats(audio_pairs), delay_stats(video_pairs)
    if not a or not v:
        return {"audio": a, "video": v}
    return {
        "audio": a,
        "video": v,
        "a_minus_v_start_ms": a["start_ms"] - v["start_ms"],
        "a_minus_v_end_ms": a["end_ms"] - v["end_ms"],
        "a_minus_v_change_ms": (a["end_ms"] - v["end_ms"]) - (a["start_ms"] - v["start_ms"]),
    }


def plugin_summary(plugin, slot, pv, t0, near_us):
    """The plugin stage's own findings: late pictures (runs), drops by reason, one-off events.
    Times are the phone clock (orig_capture_ts); an event without one gets the orig_capture_ts
    of the audio chunk nearest in t_us, moved by the t_us difference."""
    timed = sorted((o["t_us"], o["orig_capture_ts"]) for o in pv["audio"] + pv["present"] if o.get("orig_capture_ts") is not None and o.get("t_us") is not None)
    tk = [t for t, _ in timed]

    def orig_of(o):
        if o.get("orig_capture_ts") is not None:
            return o["orig_capture_ts"]
        if not timed or o.get("t_us") is None:
            return None
        j = bisect_left(tk, o["t_us"])
        j = min(max(j, 0), len(tk) - 1)
        if j > 0 and abs(tk[j - 1] - o["t_us"]) < abs(tk[j] - o["t_us"]):
            j -= 1
        return timed[j][1] + (o["t_us"] - tk[j])

    def at_s(orig):
        return round((orig - t0) / 1e6, 3)

    late_runs, run = [], []
    for o in pv["present"] + [None]:
        if o is not None and o.get("late"):
            run.append(o)
            continue
        if run:
            orig = orig_of(run[0])
            late_runs.append({"at_s": at_s(orig) if orig is not None else None, "orig_capture_ts": orig, "pictures": len(run)})
            run = []
    drops = defaultdict(lambda: defaultdict(int))
    for o in pv["drops"]:
        drops[o.get("reason", "?")][o.get("frame_type") or "?"] += 1
    events = []
    for o in pv["events"] + [d for d in pv["drops"] if d.get("frame_type") == "audio"]:
        orig = orig_of(o)
        if orig is None:
            continue
        ev = o["ev"]
        if ev == "reanchor":
            what = (f"reanchor ({o.get('reason')}): " + ("own offset" if o.get("own") else "clock")
                    + f" shift {o.get('shift_us', 0) / 1000:+.1f} ms")
        elif ev == "anchor":
            what = "anchor: presentation clock anchored"
        elif ev == "restart":
            what = f"restart ({o.get('reason')}): presentation restarted"
        elif ev == "audio_placed":
            what = f"audio_placed: tick phase {o.get('phase_us', 0) / 1000:+.1f} ms, lead {o.get('lead_us', 0) / 1000:.1f} ms" + (" (provisional)" if o.get("provisional") else "")
        elif ev == "audio_replaced":
            what = (f"audio_replaced ({o.get('reason')}): placed at its own timestamp, {o.get('shift_us', 0) / 1000:+.1f} ms from OBS's timeline, "
                    f"{o.get('dropped_frames', 0)} frame(s) dropped")
        else:
            what = f"drop ({o.get('reason')}): audio frame left out by the plugin"
        events.append({"ev": ev, "at_s": at_s(orig), "orig_capture_ts": orig, "t_us": o.get("t_us"), "what": what})
    events.sort(key=lambda e: e["orig_capture_ts"])
    lost = sum(s.get("lost_records", 0) for s in plugin["stats"])
    truncated = any(s.get("truncated") for s in plugin["stats"])
    return {
        "slot": slot,
        "slots": sorted(plugin["slots"]),
        "files": plugin["files"],
        "arrive": pv["arrive"],
        "present": len(pv["present"]),
        "audio": len(pv["audio"]),
        "placed": sum(1 for o in pv["audio"] if o.get("placed")),
        "late_pictures": sum(r["pictures"] for r in late_runs),
        "late_runs": late_runs,
        "drops": {r: dict(v) for r, v in sorted(drops.items())},
        "events": events,
        "lost_records": lost,
        "truncated": truncated,
        "unknown_events": plugin["unknown_events"],
        "near_ms": near_us / 1000,
    }


def analyze(phone, ingest, plugin=None, threshold_us=5000, audio_frame_us=None, match_us=2000, near_us=500_000):
    frames = phone["frames"]
    audio_keys = sorted(k for k in frames if k[0] == "audio")
    ts_list = [k[1] for k in audio_keys]
    steps = [b - a for a, b in zip(ts_list, ts_list[1:]) if b > a]
    dur = audio_frame_us or (median(steps) if steps else 21333)
    t0 = ts_list[0] if ts_list else 0
    index = {k: i for i, k in enumerate(audio_keys)}
    data, release, stamps = ingest["data"], ingest["release"], ingest["stamps"]

    def complete(key):
        d = data.get(key)
        return d is not None and d["complete"] is not None

    def left_phone(key):
        fr = frames[key]
        if "sent" not in fr:
            return False
        return fr.get("filtered", 0) + fr.get("failed", 0) < fr.get("frags", 1) or complete(key)

    # Stage outputs: [(ts, key or None, dur)] in output order.
    out = {}
    out["phone"] = [(k[1], k, None) for k in audio_keys if left_phone(k)]
    out["network"] = [(k[1], k, None) for k in audio_keys if left_phone(k) and complete(k)]
    if stamps:
        seq = []
        for s in stamps:
            key = ("audio", s["capture_ts"])
            seq.append((s["stamp_us"], None if s["fill"] else key, None))
        out["ingest"] = [x for x in seq if x[1] is None or x[1] in index]
        ingest_ts_kind = "plugin stamps"
    else:
        rel = sorted((r["release_us"], k) for k, r in release.items() if k[0] == "audio")
        out["ingest"] = [(t, k, None) for t, k in rel if k in index]
        ingest_ts_kind = "release times"
    plugin_matched = plugin_unmatched = 0
    pslot = pv = None
    plugin_drop = {}  # phone audio key -> the plugin's drop reason
    plugin_stamp_us = {}  # phone audio key -> its ingest stamp (the plugin's capture_ts)
    plugin_steps = []  # chunks whose obs_ts jumped without a placement (OBS smooths those)
    plugin_cap_us = {}  # phone audio key -> the capture_ts the plugin got it with (its own clock's epoch)
    plugin_fill_pos = set()  # positions of the plugin's chunks of ingest fills (or its own)
    if plugin is not None:
        pslot = select_slot(plugin, stamps, match_us)
        pv = plugin["slots"].get(pslot, {"audio": [], "present": [], "drops": [], "events": [], "arrive": 0})
        pts_sorted = sorted((s["pts"], i) for i, s in enumerate(stamps))
        pts_keys = [p for p, _ in pts_sorted]

        def stamp_key(orig):
            """The phone audio key of the ingest stamp at orig (None: a fill or no match)."""
            j = nearest(pts_keys, orig, match_us)
            if j is None:
                return False, None
            s = stamps[pts_sorted[j][1]]
            if s["fill"]:
                return True, None
            key = ("audio", s["capture_ts"])
            plugin_stamp_us[key] = s["stamp_us"]
            return True, key

        for o in pv["drops"]:
            if o.get("frame_type") == "audio" and o.get("orig_capture_ts") is not None:
                ok, key = stamp_key(o["orig_capture_ts"])
                if ok and key is not None:
                    plugin_drop[key] = o.get("reason", "?")
        seq = []
        for o in pv["audio"]:
            ts = o.get("obs_ts_ns")
            if ts is None:
                continue
            d = o.get("dur_ns")
            if d is None and o.get("frames") and o.get("rate"):
                d = o["frames"] * 1e9 / o["rate"]
            d_us = d / 1000 if d else None
            key = None
            orig = o.get("orig_capture_ts")
            if not o.get("fill") and orig is not None:
                ok, key = stamp_key(orig)
                if ok:
                    plugin_matched += 1
                    if key is None:
                        plugin_fill_pos.add(len(seq))
                    elif o.get("capture_ts") is not None:
                        plugin_cap_us[key] = o["capture_ts"]
                else:
                    plugin_unmatched += 1
            elif o.get("fill"):
                plugin_fill_pos.add(len(seq))
            placed = bool(o.get("placed"))
            if seq and not placed and seq[-1][2]:
                jump = ts / 1000 - seq[-1][0] - seq[-1][2]
                if abs(jump) > threshold_us:
                    plugin_steps.append({"orig_capture_ts": orig, "at_s": round((orig - t0) / 1e6, 3) if orig is not None else None, "jump_ms": round(jump / 1000, 3)})
            seq.append((ts / 1000, key, d_us, placed))
        out["plugin"] = seq

    stages = [s for s in STAGES if s in out]
    walked = {s: walk(out[s], dur) for s in stages}
    if "plugin" in walked:
        # The plugin's audio is where OBS plays it (P = obs_ts - E of the walk: sample-continuous,
        # or at its own timestamp when placed); its reference is the frame's own ingest stamp
        # (pictures go by the same mapped stamps). E' = stamp - P, so a shift is the change of
        # P - stamp, the way every other stage's is the change of its output position against
        # its own timestamps.
        e_walk, p_fills = walked["plugin"]
        ts_of = {x[1]: x[0] for x in out["plugin"] if x[1] is not None}
        walked["plugin"] = ({k: (plugin_stamp_us[k] - (ts_of[k] - e), pos) for k, (e, pos) in e_walk.items() if k in plugin_stamp_us}, p_fills)
    placed_at = {s: [i for i, x in enumerate(out[s]) if len(x) > 3 and x[3]] for s in stages}
    present = {s: {x[1] for x in out[s] if x[1] is not None} for s in stages}
    # Fills: silent frames in the stage's output (the plugin's unmatched chunks, e.g. another
    # session's, are played but are not fills).
    fills_at = {s: ([i for i, x in enumerate(out[s]) if x[1] is None] if s != "plugin" else sorted(plugin_fill_pos)) for s in stages}

    def missing_reason(stage, key):
        fr = frames.get(key, {})
        seq_ = fr.get("frame_seq")
        if stage == "phone":
            if "drop" in fr:
                return f"dropped by the sender: {fr['drop']}"
            if "sent" in fr:
                return "every first send dropped by the send filter at the phone"
            return "not handed to the sender"
        if stage == "network":
            if seq_ is not None and seq_ in ingest["lost"]:
                return "lost between phone and ingest (ingest: lost)"
            return "lost between phone and ingest"
        if stage == "ingest":
            if seq_ is not None and seq_ in ingest["late"]:
                return "arrived too late, not released (ingest: late)"
            if key not in release:
                return "not released"
            return "left out by the plugin feed's audio stamps"
        if key in plugin_drop:
            return f"dropped by the plugin: {plugin_drop[key]}"
        return "not handed to OBS (no chunk of its own: dropped untraced, or held by the resampler)"

    events = []
    summary = []
    for si, stage in enumerate(stages):
        cur, _ = walked[stage]
        ref = walked[stages[si - 1]][0] if si > 0 else None
        seq = out[stage]
        reals = [x[1] for x in seq if x[1] is not None]
        prev = None
        net = drift = 0.0
        n_events = 0
        for key in reals:
            if ref is not None and key not in ref:
                continue
            if prev is None:
                prev = key
                continue
            d_cur = cur[key][0] - cur[prev][0]
            d_ref = (ref[key][0] - ref[prev][0]) if ref is not None else 0.0
            shift = -(d_cur - d_ref)
            net += shift
            if abs(shift) > threshold_us:
                lo, hi = cur[prev][1], cur[key][1]
                n_fills = sum(1 for p in fills_at[stage] if lo < p < hi)
                # Frames the stage before had in this span and this stage has not.
                if si == 0:
                    span = [k for k in audio_keys if prev[1] < k[1] < key[1]]
                    missing = [k for k in span if k not in present[stage]]
                    expected = round((key[1] - prev[1]) / dur) - 1
                    unseen = max(0, expected - len(span))
                else:
                    before = present[stages[si - 1]]
                    missing = [k for k in audio_keys if prev[1] < k[1] < key[1] and k in before and k not in present[stage]]
                    unseen = 0
                causes = []
                for k in missing:
                    causes.append(missing_reason(stage, k))
                if unseen:
                    causes.append(f"{unseen} frame(s) never handed to the sender (capture_ts step)")
                if n_fills:
                    causes.append(f"hole filled with {n_fills} silent frame(s)")
                n_placed = sum(1 for p_ in placed_at[stage] if lo < p_ <= hi)
                if n_placed:
                    causes.append("audio placed at its own timestamp again (the plugin reset OBS's audio), undoing what moved it before")
                if not causes:
                    causes.append("timestamp step" if stage != "plugin" else "the plugin's audio moved against its stamps (resampler timeline or clock)")
                kind = ("placed" if n_placed else "dropped" if (missing or unseen) and shift < 0 else "filled" if n_fills and shift > 0 else "timestamp_step")
                fr = frames.get(key, {})
                events.append({
                    "stage": stage,
                    "kind": kind,
                    "shift_ms": round(shift / 1000, 3),
                    "at_s": round((key[1] - t0) / 1e6, 3),
                    "frame": {"capture_ts": key[1], "frame_seq": fr.get("frame_seq"), "audio_index": index.get(key)},
                    "after": {"capture_ts": prev[1], "frame_seq": frames.get(prev, {}).get("frame_seq")},
                    "missing": [{"capture_ts": k[1], "frame_seq": frames.get(k, {}).get("frame_seq"), "audio_index": index.get(k), "reason": missing_reason(stage, k)} for k in missing],
                    "cause": "; ".join(causes),
                })
                n_events += 1
            else:
                drift += shift
            prev = key
        summary.append({"stage": stage, "audio_out": len(reals), "fills_out": len(fills_at[stage]), "net_shift_ms": round(net / 1000, 3), "small_drift_ms": round(drift / 1000, 3), "events": n_events})

    # Plugin: video moving against the ingest's stamps (presented ticks).
    if plugin is not None and pv["present"]:
        rel_video = sorted((k[1], r["release_us"]) for k, r in release.items() if k[0] in VIDEO)
        vkeys = [c for c, _ in rel_video]
        voff = []
        shown = []  # (phone capture_ts, tick, the plugin's own stamp or the release time)
        for o in pv["present"]:
            orig = o.get("orig_capture_ts")
            t = o.get("tick_ns") or o.get("obs_ts_ns")
            if orig is None or t is None:
                continue
            j = nearest(vkeys, orig, match_us)
            if j is not None:
                voff.append((rel_video[j][0], t / 1000 - rel_video[j][1]))
                shown.append((rel_video[j][0], t / 1000, o["capture_ts"] if o.get("capture_ts") is not None else rel_video[j][1]))
        voff.sort()
        shown.sort()
        caps = [x[1][1] for x in out.get("plugin", []) if x[1] is not None]
        if voff and caps:
            vt = [c for c, _ in voff]
            win_us = 500_000

            def med(lo_t, hi_t):
                w = [v for _, v in voff[bisect_left(vt, lo_t):bisect_left(vt, hi_t)]]
                return statistics.median(w) if w else None

            # The video's offset (presented minus ingest stamp): a step is where the median of
            # the 0.5 s after an audio frame differs from the 0.5 s before it by more than the
            # threshold (the largest difference of a run of such frames); one presentation tick
            # of jitter stays under it. The audio's own timing is the continuity walk above.
            steps = []
            for cap in caps:
                b, a = med(cap - win_us, cap), med(cap, cap + win_us)
                if b is not None and a is not None:
                    steps.append((cap, a - b))
            # A step shows as a plateau of near-full differences around it: take the middle
            # of the frames within 10 % of the run's largest difference.
            run, found = [], []
            for cap, dv in steps + [(None, 0.0)]:
                if cap is not None and abs(dv) > threshold_us:
                    run.append((cap, dv))
                elif run:
                    peak = max(abs(x) for _, x in run)
                    top = [r for r in run if abs(r[1]) >= 0.9 * peak]
                    found.append(top[len(top) // 2])
                    run = []
            plugin_sum = next(s for s in summary if s["stage"] == "plugin")
            # What the trace shows at a step: the phone's own picture stamps stepping (a frame
            # interval off the usual one), or tick rounding (two pictures for one tick, or a
            # tick without a new picture: the camera is not on OBS's frame rate).
            st = [x[0] for x in shown]
            d_ticks = [b[1] - a[1] for a, b in zip(shown, shown[1:]) if b[1] > a[1]]
            d_caps = [b[0] - a[0] for a, b in zip(shown, shown[1:]) if b[0] > a[0]]
            tick_iv = statistics.median(d_ticks) if d_ticks else None
            cap_iv = statistics.median(d_caps) if d_caps else None

            def step_cause(cap):
                w = shown[bisect_left(st, cap - 600_000):bisect_left(st, cap + 600_000)]
                if tick_iv is None or cap_iv is None or len(w) < 2:
                    return None
                odd = [b[0] - a[0] for a, b in zip(w, w[1:]) if abs((b[0] - a[0]) - cap_iv) > 4000 and (b[0] - a[0]) < 1.6 * cap_iv]
                gone = sum(max(0, round((b[0] - a[0]) / cap_iv) - 1) for a, b in zip(w, w[1:]))
                n_ticks = [round((b[1] - a[1]) / tick_iv) for a, b in zip(w, w[1:])]
                same = sum(1 for n in n_ticks if n == 0)
                empty = sum(n - 1 for n in n_ticks if n > 1)
                parts = []
                if odd:
                    parts.append("the phone's picture stamps stepped (frame interval " + ", ".join(f"{x / 1000:.1f}" for x in odd[:4]) + f" ms, usual {cap_iv / 1000:.1f})")
                if gone:
                    parts.append(f"{gone} picture(s) not presented (lost or dropped before)")
                if same or empty > gone:
                    parts.append(f"tick rounding ({same} picture(s) on the tick of the one before, {max(0, empty - gone)} tick(s) without a new picture"
                                 + ("" if odd or gone else ": the camera is off OBS's frame rate") + ")")
                return "; ".join(parts) if parts else None

            for cap, dv in found:
                fr = frames.get(("audio", cap), {})
                why = step_cause(cap)
                events.append({
                    "stage": "plugin",
                    "kind": "av_offset",
                    "shift_ms": round(-dv / 1000, 3),
                    "at_s": round((cap - t0) / 1e6, 3),
                    "frame": {"capture_ts": cap, "frame_seq": fr.get("frame_seq"), "audio_index": index.get(("audio", cap))},
                    "after": None,
                    "missing": [],
                    "cause": "pictures presented later (negative) or earlier (positive) against the ingest's stamps (median of 0.5 s after vs before)"
                             + (f": {why}" if why else ""),
                })
                plugin_sum["events"] += 1
            first, last = med(vt[0], vt[0] + win_us), med(vt[-1] - win_us, vt[-1] + 1)
            if first is not None and last is not None:
                plugin_sum["video_offset_ms"] = {"start": round(first / 1000, 3), "end": round(last / 1000, 3)}
            # The audio against the same stamps (P - stamp), and the pictures against the audio:
            # the presentation clock's slew moves both alike, only their difference is A/V.
            # (in the epoch of the plugin's own capture_ts, which the pictures' stamps have too)
            aoff = sorted((k[1], -e + plugin_stamp_us[k] - plugin_cap_us[k]) for k, (e, _) in walked["plugin"][0].items() if k in plugin_cap_us)
            akeys = [c for c, _ in aoff]

            def audio_at(cap):
                i = bisect_left(akeys, cap)
                if i <= 0 or i >= len(aoff):
                    return None
                (c0, v0), (c1, v1) = aoff[i - 1], aoff[i]
                if c1 - c0 > 10 * dur:
                    return None
                return v0 + (v1 - v0) * (cap - c0) / (c1 - c0)

            def amed(lo_t, hi_t):
                w = [v for _, v in aoff[bisect_left(akeys, lo_t):bisect_left(akeys, hi_t)]]
                return statistics.median(w) if w else None

            a_first, a_last = amed(vt[0], vt[0] + win_us), amed(vt[-1] - win_us, vt[-1] + 1)
            if a_first is not None and a_last is not None:
                plugin_sum["audio_offset_ms"] = {"start": round(a_first / 1000, 3), "end": round(a_last / 1000, 3)}
                span_s = (vt[-1] - vt[0]) / 1e6
                if span_s > 0:
                    plugin_sum["audio_offset_ms"]["ppm"] = round((a_last - a_first) / span_s, 1)
            pav = [(cap, (tick - stamp) - a) for cap, tick, stamp in shown for a in [audio_at(cap)] if a is not None]
            if pav:
                vals = [v for _, v in pav]
                n = max(1, len(pav) // 10)
                plugin_sum["picture_minus_audio_ms"] = {
                    "n": len(pav),
                    "mean": round(statistics.fmean(vals) / 1000, 3),
                    "min": round(min(vals) / 1000, 3),
                    "max": round(max(vals) / 1000, 3),
                    "start": round(statistics.fmean(vals[:n]) / 1000, 3),
                    "end": round(statistics.fmean(vals[-n:]) / 1000, 3),
                }

    # Delays per stage, audio minus video.
    def pairs(fn, kinds):
        r = []
        for k, fr in frames.items():
            if k[0] in kinds:
                v = fn(k, fr)
                if v is not None:
                    r.append((k[1], v))
        return r

    def d_phone(k, fr):
        return fr["sent"] - k[1] if "sent" in fr else None

    def d_net(k, fr):
        d = data.get(k)
        return d["complete"] - fr["sent"] if d and d["complete"] is not None and "sent" in fr else None

    def d_ingest(k, fr):
        d, r = data.get(k), release.get(k)
        return r["wall_us"] - d["complete"] if d and r and d["complete"] is not None else None

    delays = {
        "phone": av_delay(pairs(d_phone, ("audio",)), pairs(d_phone, VIDEO)),
        "network": av_delay(pairs(d_net, ("audio",)), pairs(d_net, VIDEO)),
        "ingest": av_delay(pairs(d_ingest, ("audio",)), pairs(d_ingest, VIDEO)),
    }
    for s in summary:
        s["delay"] = delays.get(s["stage"])
    events.sort(key=lambda e: (e["at_s"], STAGES.index(e["stage"])))
    plugin_report = None
    if plugin is not None:
        plugin_report = plugin_summary(plugin, pslot, pv, t0, near_us)
        plugin_report["obs_ts_steps"] = plugin_steps
        for e in events:
            at = e["frame"]["capture_ts"]
            e["plugin_events"] = [p for p in plugin_report["events"] if abs(p["orig_capture_ts"] - at) <= near_us] if plugin_report["events"] else []
        plugin_sum = next(s for s in summary if s["stage"] == "plugin")
        plugin_sum["late_pictures"] = plugin_report["late_pictures"]
    counts = {
        "phone_frames": len(frames),
        "phone_audio": len(audio_keys),
        "phone_drops": sum(1 for f in frames.values() if "drop" in f),
        "ingest_data_frames": len(data),
        "ingest_released": len(release),
        "ingest_plugin_stamps": len(stamps),
        "ingest_lost": len(ingest["lost"]),
        "ingest_late": len(ingest["late"]),
        "plugin_audio": len(pv["audio"]) if plugin else None,
        "plugin_matched": plugin_matched if plugin else None,
        "plugin_unmatched": plugin_unmatched if plugin else None,
    }
    return {"audio_frame_us": dur, "threshold_ms": threshold_us / 1000, "ingest_audio_ts": ingest_ts_kind, "counts": counts, "stages": summary, "events": events, "plugin": plugin_report}


# ---------------------------------------------------------------------------
# Report


def fmt_ms(v):
    return "-" if v is None else f"{v:+.1f}"


def print_report(r, all_events=True):
    c = r["counts"]
    print(f"audio frame: {r['audio_frame_us']:.0f} us; threshold {r['threshold_ms']} ms; ingest audio timing from {r['ingest_audio_ts']}")
    print("frames: phone {phone_frames} (audio {phone_audio}, dropped by the sender {phone_drops}); ingest DATA {ingest_data_frames}, released {ingest_released}, plugin stamps {ingest_plugin_stamps}, lost {ingest_lost}, late {ingest_late}".format(**c))
    if c["plugin_audio"] is not None:
        print(f"plugin: audio {c['plugin_audio']} (matched {c['plugin_matched']}, unmatched {c['plugin_unmatched']})")
    print()
    print("stage     audio out  fills  net shift  drift <thr  events   delay a-v start / end / change (ms)")
    for s in r["stages"]:
        d = s.get("delay") or {}
        dl = " / ".join(fmt_ms(d.get(k)) for k in ("a_minus_v_start_ms", "a_minus_v_end_ms", "a_minus_v_change_ms")) if d.get("audio") and d.get("video") else "-"
        extra = ""
        if "video_offset_ms" in s:
            vo = s["video_offset_ms"]
            extra = f"   pictures vs stamps {vo['end'] - vo['start']:+.1f} ms over the run"
            ao, pa = s.get("audio_offset_ms"), s.get("picture_minus_audio_ms")
            if ao:
                extra += f", audio vs stamps {ao['end'] - ao['start']:+.1f} ms" + (f" ({ao['ppm']:+.0f} ppm)" if "ppm" in ao else "") + " (negative: earlier; what both share is the presentation clock following the drift, not A/V)"
            if pa:
                extra += (f"\n{'':<9} pictures vs audio (A/V in the plugin; tick rounding is up to half a frame): mean {pa['mean']:+.1f} ms, {pa['min']:+.1f}..{pa['max']:+.1f}, "
                          f"first tenth {pa['start']:+.1f}, last tenth {pa['end']:+.1f}")
        print(f"{s['stage']:<9} {s['audio_out']:>9}  {s['fills_out']:>5}  {s['net_shift_ms']:>+8.1f}  {s['small_drift_ms']:>+9.1f}  {s['events']:>6}   {dl}{extra}")
    print()
    print(f"audio shifts over {r['threshold_ms']} ms: {len(r['events'])}")
    for e in r["events"]:
        f = e["frame"]
        seq = f"frame_seq {f['frame_seq']}" if f["frame_seq"] is not None else "no frame_seq"
        print(f"  {e['stage']:<8} t={e['at_s']:>8.3f} s  audio #{f['audio_index']} capture_ts {f['capture_ts']} ({seq})  {e['shift_ms']:+7.1f} ms  {e['kind']}: {e['cause']}")
        if all_events:
            for m in e["missing"]:
                ms = f"frame_seq {m['frame_seq']}" if m["frame_seq"] is not None else "no frame_seq"
                print(f"           missing audio #{m['audio_index']} capture_ts {m['capture_ts']} ({ms}): {m['reason']}")
        for pe in e.get("plugin_events", []):
            print(f"           plugin near it: t={pe['at_s']:.3f} s  {pe['what']}")
    p = r.get("plugin")
    if p:
        print()
        others = [s for s in p["slots"] if s != p["slot"]]
        print(f"plugin slot {p['slot']}" + (f" (other slots in the trace: {', '.join(map(str, others))})" if others else "") + f"; {len(p['files'])} file(s)")
        print(f"  frames arrived {p['arrive']}, pictures presented {p['present']} (late {p['late_pictures']}), audio chunks {p['audio']} (placed {p['placed']})"
              + (f"; trace lost {p['lost_records']} record(s)" if p["lost_records"] else "") + ("; trace TRUNCATED" if p["truncated"] else ""))
        if p["drops"]:
            print("  drops: " + "; ".join(f"{reason} " + ", ".join(f"{n} {t}" for t, n in sorted(v.items())) for reason, v in p["drops"].items()))
        if p["late_runs"]:
            runs = p["late_runs"] if all_events else p["late_runs"][:20]
            print(f"  pictures presented late ({len(p['late_runs'])} run(s)): " + ", ".join(f"t={x['at_s']:.3f} s x{x['pictures']}" if x["at_s"] is not None else f"? x{x['pictures']}" for x in runs)
                  + (" ..." if len(runs) < len(p["late_runs"]) else ""))
        if p.get("obs_ts_steps"):
            st_ = p["obs_ts_steps"]
            print(f"  audio timestamp jumps OBS smooths away (no placement, no shift; {len(st_)}): "
                  + ", ".join(f"t={x['at_s']:.3f} s {x['jump_ms']:+.1f} ms" if x["at_s"] is not None else f"{x['jump_ms']:+.1f} ms" for x in st_[:20]) + (" ..." if len(st_) > 20 else ""))
        evs = [e for e in p["events"] if e["ev"] != "drop"]
        if evs:
            print(f"  plugin events ({len(evs)}):")
            for e in evs if all_events else evs[:50]:
                print(f"    t={e['at_s']:>8.3f} s  {e['what']}")


def run(args):
    phone = load_phone(args.phone)
    session = phone["header"].get("session")
    ingest = load_ingest(ingest_files(args.ingest, session))
    plugin = load_plugin(args.plugin, args.plugin_slot) if args.plugin else None
    r = analyze(phone, ingest, plugin, threshold_us=args.threshold_ms * 1000, audio_frame_us=args.audio_frame_us, match_us=args.match_us, near_us=args.near_ms * 1000)
    r["inputs"] = {"phone": str(args.phone), "session": session, "ingest": ingest["files"], "plugin": plugin["files"] if plugin else None, "unparsed_lines": phone["bad"] + ingest["bad"] + (plugin["bad"] if plugin else 0)}
    print_report(r, not args.brief)
    if args.json:
        Path(args.json).write_text(json.dumps(r, indent=2))
    return r


# ---------------------------------------------------------------------------
# Self-test


def self_test():
    d = Path(tempfile.mkdtemp(prefix="join-frames-selftest-"))
    dur = 21333
    vdur = 33333
    base = 50_000_000  # phone clock at the first capture
    sess = "5719000000000194"
    wall0 = 1_700_000_000_000_000
    ingest_off = wall0 - base + 3_000  # ingest wall = phone clock + this (3 ms one way)
    epoch_off = base - 1_000_000  # session clock = phone clock - this
    latency = 800_000
    plugin_off = 5_000_000  # plugin obs ts = session clock + this

    audio_ts = [base + i * dur + (8_000 if i >= 140 else 0) for i in range(200)]
    video_ts = [base + i * vdur for i in range(120)]
    phone_lines = [{"t_us": base - 10, "trace": "swl-sender-frames", "version": 1, "session": sess, "wall_us": wall0, "feed_id": 0, "latency_us": latency}]
    ingest_lines = []
    plugin_lines = [{"t_us": 0, "trace": "swl-plugin-frames", "version": 1, "wall_us": wall0}]
    frames = []  # (ts, type, index)
    for i, t in enumerate(audio_ts):
        frames.append((t, "audio", i))
    for i, t in enumerate(video_ts):
        frames.append((t, "video_key" if i % 30 == 0 else "video_delta", i))
    frames.sort()
    seq = 0
    released = []  # (capture_ts, type, frame_seq)
    for t, typ, i in frames:
        a = typ == "audio"
        if a and i == 80:
            continue  # never handed to the sender
        q = t + 200
        phone_lines.append({"t_us": q, "ev": "queued", "frame_type": typ, "capture_ts": t, "size": 300 if a else 5000, "depth": 1, "queued_bytes": 300})
        if a and i == 50:
            phone_lines.append({"t_us": q + 10, "ev": "drop", "frame_type": typ, "capture_ts": t, "size": 300, "reason": "queue_full"})
            continue
        frags = 1 if a else 5
        fs = seq
        seq += 1
        phone_lines.append({"t_us": q + 100, "ev": "start", "frame_type": typ, "capture_ts": t, "size": 300, "frame_seq": fs, "seq": fs, "frags": frags, "wait_us": 100, "pacer_frames": 0})
        filtered = frags if (a and i == 100) else 0
        sent = q + 100 + (frags - 1) * 125
        phone_lines.append({"t_us": sent, "ev": "sent", "frame_type": typ, "capture_ts": t, "size": 300, "frame_seq": fs, "frags": frags, "wait_us": 100, "filtered": filtered, "failed": 0})
        if filtered or (a and i == 120):
            ingest_lines.append({"ts_us": sent + ingest_off + 800_000, "ev": "lost", "feed": 0, "first_frame_seq": fs, "count": 1, "frame_type": None})
            continue
        for k in range(frags):
            ingest_lines.append({"ts_us": sent + ingest_off - (frags - 1 - k) * 125, "dir": "in", "link_id": 0, "addr": "192.0.2.7:5000", "type": "DATA", "tx_counter": fs, "seq": fs, "size": 1200, "verdict": "ok", "frame_type": typ, "capture_ts": t, "frame_seq": fs, "frag_index": k, "frag_count": frags})
        if a and i == 160:
            ingest_lines.append({"ts_us": t + latency + ingest_off, "ev": "late", "feed": 0, "frame_seq": fs, "frame_type": "audio"})
            continue
        released.append((t, typ, fs))
    # Releases (session clock rel = phone clock - epoch_off + latency, at the ingest wall time
    # t + latency + ingest_off) and plugin stamps (release mode: holes filled back from the next
    # real frame).
    prev_audio = None
    for t, typ, fs in released:
        rel = t - epoch_off + latency
        ingest_lines.append({"ts_us": t + latency + ingest_off, "ev": "release", "feed": 0, "frame_type": typ, "capture_ts": t, "frame_seq": fs, "size": 300, "now_us": rel, "release_us": rel})
        if typ != "audio":
            continue
        if prev_audio is not None:
            missing = round((t - prev_audio) / dur) - 1
            if t >= audio_ts[160] and prev_audio < audio_ts[160]:
                missing = 0  # the late frame's hole is not filled (as if too late to place)
            for k in range(missing, 0, -1):
                ingest_lines.append({"ts_us": t + latency + ingest_off, "ev": "plugin_stamp", "frame_type": "audio", "capture_ts": t, "pts": t - k * dur, "stamp_us": rel - k * dur, "fill": True, "size": 6})
        ingest_lines.append({"ts_us": t + latency + ingest_off, "ev": "plugin_stamp", "frame_type": "audio", "capture_ts": t, "pts": t, "stamp_us": rel, "fill": False, "size": 300})
        prev_audio = t
    # Plugin, slot 0: every ingest stamp handed to OBS as the plugin's resampler does it, on a
    # sample-continuous timeline in chunks of 1023/1025 sample frames (each with its own dur_ns),
    # with: audio 60 held whole by the resampler (the next chunk starts with it, about twice as
    # long); 130 dropped late and 131 placed again at its own stamp (no shift); 150 handed 10 ms
    # off the timeline without a placement (OBS smooths that away: no shift, listed apart); 180
    # lost to a decode error on the continuous timeline (-21.3 ms); 190 placed at its own stamp
    # again (a ts_jump re-placement: +50.7 ms, undoing the phone's +8 ms step, the ingest's late
    # frame 160 and the plugin's lost 180, which the continuous timeline had carried on); pictures
    # 50..52 presented late; video presented 12 ms later from video 100 on. Slot 1: another feed,
    # whose audio matches no stamp. An unknown event. Two files (two connections).
    idx_of = {t: i for i, t in enumerate(audio_ts)}
    p0 = []
    pos = None  # the continuous timeline (us, OBS clock)
    held = None
    prev_obs = None
    k = 0
    for o in [x for x in ingest_lines if x.get("ev") == "plugin_stamp"]:
        i = None if o["fill"] else idx_of.get(o["capture_ts"])
        orig = o["pts"] + 300
        common = {"t_us": o["stamp_us"] + plugin_off - 80_000, "slot": 0, "frame_type": "audio", "capture_ts": o["stamp_us"], "orig_capture_ts": orig}
        if i == 60:
            held = o
            continue
        if i in (130, 180):
            p0.append(dict(common, ev="drop", size=300, reason="late" if i == 130 else "decode"))
            continue
        placed = pos is None or i in (131, 190)
        if i in (131, 190):
            p0.append(dict(common, ev="audio_replaced", reason="late" if i == 131 else "ts_jump", shift_us=0.0, late_max_us=0.0, dropped_frames=1 if i == 131 else 0, dropped_us=0.0))
        frames_ = (1023 if k % 2 == 0 else 1025) + (1024 if held is not None else 0)
        dur_ns = frames_ * 1_000_000_000 // 48000
        ts = (o["stamp_us"] + plugin_off) if placed else pos + (10_000 if i == 150 else 0)
        src = held if held is not None else o
        obs_ns = round(ts * 1000)
        p0.append(dict(common, ev="audio", capture_ts=src["stamp_us"], orig_capture_ts=src["pts"] + 300, obs_ts_ns=obs_ns, obs_ts_diff_ns=None if prev_obs is None else obs_ns - prev_obs,
                       frames=frames_, rate=48000, dur_ns=dur_ns, fill=False, placed=placed, resampled=not placed, ratio_ppm=0.0, ts_err_us=0.0, held_us=354.2))
        prev_obs = obs_ns
        pos = ts + dur_ns / 1000
        held = None
        k += 1
    for t, typ, fs in released:
        if typ == "audio":
            continue
        rel = t - epoch_off + latency
        i = (t - base) // vdur
        late = 12_000 if i >= 100 else 0
        tick = rel + plugin_off + late + (16_667 if i % 2 else 0) // 4
        p0.append({"t_us": rel + plugin_off - 20_000, "ev": "present", "slot": 0, "frame_type": typ, "capture_ts": rel, "orig_capture_ts": t - 200, "obs_ts_ns": (rel + plugin_off) * 1000, "tick_ns": tick * 1000,
                   "late": 50 <= i <= 52, "early": False, "deliver_late_us": 0})
    for n in range(30):
        p0.append({"t_us": base + n * dur, "ev": "audio", "slot": 1, "frame_type": "audio", "capture_ts": n * dur, "orig_capture_ts": 900_000_000 + n * dur, "obs_ts_ns": (base + n * dur) * 1000, "obs_ts_diff_ns": None,
                   "frames": 1024, "rate": 48000, "dur_ns": 21333333, "fill": False, "placed": n == 0, "resampled": n > 0, "ratio_ppm": 0.0, "ts_err_us": 0.0, "held_us": 0.0})
    p0.append({"t_us": base, "ev": "something_new", "slot": 0})
    p0.sort(key=lambda o: o["t_us"])
    half = len(p0) // 2
    plugin_files_ = []
    for c, part in ((1, p0[:half]), (2, p0[half:])):
        lines = [{"t_us": part[0]["t_us"] - 1, "trace": "swl-plugin-frames", "version": 1, "wall_us": wall0 + c, "pid": 4242, "connection": c}] + part
        lines.append({"t_us": part[-1]["t_us"] + 1, "stats": {"records": len(part), "lost_records": 0, "truncated": False, "connection": c}})
        plugin_files_.append((f"frames-plugin-4242-c{c}-1764072000000.jsonl", lines))
    phone_lines.append({"t_us": base + 10_000_000, "stats": {"records": len(phone_lines) - 1, "lost_records": 0, "truncated": False}})
    ingest_lines.sort(key=lambda o: o["ts_us"])
    ingest_lines.append({"ts_us": wall0 + 20_000_000, "stats": {"reason": "idle"}})
    (d / "ingest").mkdir()
    (d / "plugin").mkdir()
    pp, ip, gp = d / "phone.jsonl", d / "ingest" / f"{sess}-20261125T120000Z.jsonl", d / "plugin"
    for path, lines in [(pp, phone_lines), (ip, ingest_lines)] + [(gp / n, ls) for n, ls in plugin_files_]:
        path.write_text("\n".join(json.dumps(o) for o in lines) + "\n")
    (d / "ingest" / "0000000000000001-20261125T110000Z.jsonl").write_text("")  # another session: ignored

    args = argparse.Namespace(phone=pp, ingest=d / "ingest", plugin=[gp], plugin_slot=None, threshold_ms=5.0, audio_frame_us=None, match_us=2000, near_ms=500.0, json=str(d / "out.json"), brief=False)
    r = run(args)
    errs = []

    def find(stage, idx, kind=None):
        return [e for e in r["events"] if e["stage"] == stage and e["frame"]["audio_index"] == idx and (kind is None or e["kind"] == kind)]

    def check(name, ok):
        if not ok:
            errs.append(name)

    def shift_is(e, want, tol=0.6):
        return bool(e) and abs(e[0]["shift_ms"] - want) <= tol

    a = dur / 1000
    check("audio frame duration", abs(r["audio_frame_us"] - dur) <= 1)
    # The phone: a sender drop, a frame never handed over, a frame the filter withheld, a ts step.
    e = find("phone", 51, "dropped")
    check("phone drop at 51 (after 50)", shift_is(e, -a) and "queue_full" in e[0]["cause"] and e[0]["missing"][0]["audio_index"] == 50)
    # Clip frame 80 was never handed over: the shift is at the next frame, 81.
    e = [x for x in r["events"] if x["stage"] == "phone" and x["frame"]["capture_ts"] == audio_ts[81]]
    check("phone: never handed over (frame 80)", shift_is(e, -a) and "never handed" in e[0]["cause"] and not e[0]["missing"])
    e = [x for x in r["events"] if x["stage"] == "phone" and any(m["reason"].startswith("every first send") for m in x["missing"])]
    check("phone: withheld frame 100", shift_is(e, -a) and e[0]["missing"][0]["capture_ts"] == audio_ts[100])
    e = [x for x in r["events"] if x["stage"] == "phone" and x["frame"]["capture_ts"] == audio_ts[140]]
    check("phone: capture_ts step +8 ms at 140", shift_is(e, -8.0) and e[0]["kind"] == "timestamp_step")
    # The network: frame 120 lost after it was sent.
    e = [x for x in r["events"] if x["stage"] == "network"]
    check("network: one loss (frame 120)", len(e) == 1 and shift_is(e, -a) and e[0]["missing"][0]["capture_ts"] == audio_ts[120] and "ingest: lost" in e[0]["cause"])
    # The ingest: four holes filled, the late frame 160 not released and not filled.
    e = [x for x in r["events"] if x["stage"] == "ingest" and x["kind"] == "filled"]
    check("ingest: four fills", len(e) == 4 and all(abs(x["shift_ms"] - a) <= 0.6 for x in e))
    e = [x for x in r["events"] if x["stage"] == "ingest" and x["kind"] == "dropped"]
    check("ingest: late frame 160", len(e) == 1 and shift_is(e, -a) and "late" in e[0]["cause"] and e[0]["missing"][0]["capture_ts"] == audio_ts[160])
    # The plugin (slot 0 chosen, two files read, the unknown event skipped): the frame lost on
    # the continuous timeline at 180 (named at 181) and the placement at 190, nothing else.
    p = r["plugin"]
    check("plugin: slot 0 chosen of 0 and 1", p["slot"] == 0 and p["slots"] == [0, 1] and len(p["files"]) == 2)
    check("plugin: unknown event skipped", p["unknown_events"] == 1 and r["inputs"]["unparsed_lines"] == 0)
    pe = [x for x in r["events"] if x["stage"] == "plugin" and x["kind"] != "av_offset"]

    def at(stage, i, kind=None):  # by clip index (audio_index skips the frame never handed over)
        return [x for x in r["events"] if x["stage"] == stage and x["frame"]["capture_ts"] == audio_ts[i] and (kind is None or x["kind"] == kind)]

    check("plugin: two audio shifts (181, 190)", len(pe) == 2)
    e = at("plugin", 181, "dropped")
    check("plugin: lost 180 on the continuous timeline", shift_is(e, -a) and e[0]["missing"][0]["capture_ts"] == audio_ts[180] and "dropped by the plugin: decode" in e[0]["cause"])
    check("plugin: its drop listed near 181", bool(e) and any("drop (decode)" in x["what"] for x in e[0]["plugin_events"]))
    e = at("plugin", 190, "placed")
    check("plugin: placed again at 190 (+8 +21.3 +21.3)", shift_is(e, 8.0 + 2 * a, tol=1.0))
    check("plugin: audio_replaced listed near 190", bool(e) and any("audio_replaced (ts_jump)" in x["what"] for x in e[0]["plugin_events"]))
    check("plugin: nothing at 131 (late drop + placement), 62 (held frame), 150/151 (smoothed jump)", not at("plugin", 131) and not at("plugin", 62) and not at("plugin", 150) and not at("plugin", 151))
    check("plugin: the smoothed jump listed apart", len(p["obs_ts_steps"]) == 1 and abs(p["obs_ts_steps"][0]["jump_ms"] - 10.0) <= 0.1 and abs(p["obs_ts_steps"][0]["at_s"] - 150 * dur / 1e6) <= 0.01)
    check("plugin: three late pictures in one run at video 50", p["late_pictures"] == 3 and len(p["late_runs"]) == 1 and abs(p["late_runs"][0]["at_s"] - 50 * vdur / 1e6) <= 0.01)
    check("plugin: drops by reason", p["drops"] == {"decode": {"audio": 1}, "late": {"audio": 1}})
    check("plugin: matched", r["counts"]["plugin_unmatched"] == 0 and r["counts"]["plugin_matched"] > 190)
    e = [x for x in r["events"] if x["stage"] == "plugin" and x["kind"] == "av_offset"]
    check("plugin: video presented 12 ms later from video 100 on (one av_offset)", len(e) == 1 and abs(e[0]["shift_ms"] + 12.0) <= 3.0 and abs(e[0]["at_s"] - 100 * vdur / 1e6) <= 0.1)
    nets = {s["stage"]: s["net_shift_ms"] for s in r["stages"]}
    ps = next(s for s in r["stages"] if s["stage"] == "plugin")
    pa = ps.get("picture_minus_audio_ms")
    check("plugin: pictures against the audio (12 ms later pictures and 29.3 ms earlier audio add up)",
          pa is not None and "audio_offset_ms" in ps and 30.0 <= pa["end"] - pa["start"] <= 60.0)
    check("phone net", abs(nets["phone"] - (-3 * a - 8.0)) <= 1.0)
    check("ingest net = +4 fills - 1 late", abs(nets["ingest"] - 3 * a) <= 1.0)
    check("plugin net = -21.3 + 50.7", abs(nets["plugin"] - (8.0 + a)) <= 1.0)
    check("plugin small drift (1023/1025 chunks)", abs(next(s for s in r["stages"] if s["stage"] == "plugin")["small_drift_ms"]) <= 0.5)
    check("only the session's file", len(r["inputs"]["ingest"]) == 1)
    check("json written", json.loads(Path(args.json).read_text())["events"] == r["events"])
    # Without the plugin trace the plugin stage is left out.
    args.plugin = None
    args.json = None
    r2 = run(args)
    check("no plugin stage", [s["stage"] for s in r2["stages"]] == ["phone", "network", "ingest"])
    if errs:
        print("SELF-TEST FAIL")
        for e in errs:
            print("  -", e)
        sys.exit(1)
    print("SELF-TEST PASS")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--phone", type=Path)
    ap.add_argument("--ingest", type=Path)
    ap.add_argument("--plugin", type=Path, nargs="+", help="plugin trace files and/or directories")
    ap.add_argument("--plugin-slot", type=int, default=None)
    ap.add_argument("--threshold-ms", type=float, default=5.0)
    ap.add_argument("--audio-frame-us", type=float, default=None, help="audio frame duration (default: the median capture_ts step)")
    ap.add_argument("--match-us", type=int, default=2000, help="plugin orig_capture_ts match tolerance")
    ap.add_argument("--near-ms", type=float, default=500.0, help="plugin events listed under a shift within this distance")
    ap.add_argument("--json", metavar="OUT", help="write the full result as JSON")
    ap.add_argument("--brief", action="store_true", help="do not list the missing frames under each shift")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        self_test()
        return
    if not a.phone or not a.ingest:
        ap.error("--phone and --ingest are required")
    for p in [a.phone, a.ingest] + list(a.plugin or []):
        if not p.exists():
            sys.exit(f"error: no such file or directory: {p}")
    run(a)


if __name__ == "__main__":
    main()
