#!/usr/bin/env python3
"""A/V sync scenarios (SWIRL-188): parse a scenario file, plan it, judge a run.

Used by run-scenarios.sh and scenario-events.sh; stdlib only, run with
python3 -I. A scenario file (scripts/av-sync/scenarios/<name>.scn) has one
statement per line, '#' starts a comment:

  name <name>                    must match the file name
  about <text>                   one line for the plan
  record_s <s>                   recording length (SWL_SYNC_RECORD_S, >= 20)
  fake_args <args...>            extra fake-phone arguments (SWL_SYNC_FAKE_ARGS)
  restart <at_s> <gap_s>         SWL_SYNC_RESTART_AT_S / _GAP_S: stop the fake
                                 phone at <at_s> s of recording, new stream
                                 <gap_s> s later
  timebase rec|stream            what window / observe / disturb times count
                                 from: the recording start (rec, default) or
                                 the first fake phone start (stream; the run's
                                 recording.env gives the offset). Needed when
                                 fake_args times a disturbance (--outage).
  at <s> <link-shape command>    an event, <s> s after the recording start
                                 (always recording time), run by
                                 scenario-events.sh: squeeze <kbit> <s> |
                                 loss <pct> <delay_ms> <jitter_ms> <s> |
                                 outage <s> | clear
  window <name> <start_s> <len_s>   a clean window: measured and checked
  observe <name> <start_s> <len_s>  measured and shown, not checked
  disturb <start_s> <len_s> [label] an extra disturbance period (the ones of
                                 `at`, `restart` and fake_args --outage /
                                 --video-gap / --mute are derived)
  checks <check...>              the checks that apply (default: all)
  set <key>[.<path>] <value>     override a threshold, for one path or both

Checks, per path (plugin = left half + audio track 1, srt = right half +
track 2), on the clean windows only:
  offset_stable  every window's mean offset within mean_tol_ms of the first
                 window's mean
  step           no step between consecutive pairs above max_step_ms (on the
                 3-point median series of window-analyze.py: a level change
                 counts in full, a single odd pair does not; the raw step and
                 the number of such spikes are shown). With
                 picture_slip_ms set (the clock scenarios: OBS's frame
                 interval), steps within picture_slip_tol_ms of it are
                 picture slips and do not count: a source whose frame rate
                 is off OBS's shows one picture a tick earlier or later
                 once per frame interval of drift, which no receiver can
                 avoid; their number is shown
  range          every offset inside +-max_abs_ms
  readable       readable pairs (within readable_band_ms of the window
                 median) >= min_readable of the expected pairs, per window
  latency        plugin only: the plugin's 10 s "live, latency N ms" lines in
                 obs.log; the last one in the recording within
                 latency_tol_ms of the first one
  obs_events     OBS lines "exceeded TS_SMOOTHING_THRESHOLD", "Restarting
                 source audio" and "re-anchor" for the path's source, between
                 recording start and stop, outside every disturbance period
                 widened by guard_s after it (and 2 s before): at most
                 max_obs_events

Commands:
  scenario.py plan <file>                  shell assignments for run-scenarios.sh
  scenario.py describe <file>              the plan in words (dry run)
  scenario.py events <file>                "<s> <command...>" per event, by time
  scenario.py windows <file> <run dir>     "<kind> <name> <start> <len>" in
                                           recording time (timebase applied)
  scenario.py check <file> <run dir> [--windows-json F] [--obs-log F] [--json OUT]
  scenario.py summary <result.json...>     one table of all results; exit 0
                                           only if every check passed
  scenario.py validate <file...>           parse and sanity-check
  scenario.py --self-test                  the parser and every check on
                                           canned data (each check passes
                                           once and fails once)
"""

import json
import os
import re
import shlex
import statistics
import sys
import tempfile

# --------------------------------------------------------------------------
# Thresholds (defaults; a scenario overrides with `set <key>[.<path>] <value>`)

THRESHOLDS = {
    "mean_tol_ms": 15.0,      # clean window means vs the first clean window
    "max_step_ms": 10.0,      # largest step between consecutive pairs in a clean window
    "picture_slip_ms": 0.0,   # > 0: steps of this size (one OBS frame interval) are picture slips, not counted
    "picture_slip_tol_ms": 2.5,  # how far from picture_slip_ms a step may be to be one
    "max_abs_ms": 40.0,       # every offset in a clean window inside +-this
    "min_readable": 0.98,     # readable pairs / expected pairs, per clean window
    "readable_band_ms": 45.0, # "readable": within this of the window median (window-analyze.py)
    "latency_tol_ms": 30.0,   # plugin latency at the end vs the start of the recording
    "max_obs_events": 0,      # OBS audio events outside the disturbances
    "guard_s": 30.0,          # after a disturbance: events are still allowed this long
}
GUARD_BEFORE_S = 2.0
PATHS = ("plugin", "srt")
CHECKS = ("offset_stable", "step", "range", "readable", "latency", "obs_events")
# The OBS sources of windows-av-sync-test.sh (av_sync_test.ps1).
SOURCES = {"plugin": "swl-avsync-plugin", "srt": "swl-avsync-srt"}
OBS_EVENTS = (("ts_smoothing", "exceeded TS_SMOOTHING_THRESHOLD"),
              ("restart_audio", "Restarting source audio"),
              ("re_anchor", "re-anchor"))
SHAPE_DURATION = {"squeeze": (2, 1), "loss": (4, 3), "outage": (1, 0), "clear": (0, None)}
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
EDGE_S = 5.0  # a stream-time window is clamped to start at least this far into the recording


class ScenarioError(ValueError):
    pass


def _num(text, what, line_no):
    try:
        v = float(text)
    except ValueError:
        raise ScenarioError(f"line {line_no}: {what} must be a number, got {text!r}")
    if v < 0:
        raise ScenarioError(f"line {line_no}: {what} must be >= 0")
    return v


def parse(text, file_name=None):
    sc = {"name": None, "about": "", "record_s": None, "fake_args": [], "restart": None, "timebase": "rec",
          "events": [], "windows": [], "observe": [], "disturb": [], "checks": list(CHECKS), "set": {}}
    for no, raw in enumerate(text.splitlines(), 1):
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        key, _, rest = line.partition(" ")
        rest = rest.strip()
        words = rest.split()
        if key == "name":
            if len(words) != 1 or not NAME_RE.match(words[0]):
                raise ScenarioError(f"line {no}: name wants one word")
            sc["name"] = words[0]
        elif key == "about":
            sc["about"] = rest
        elif key == "record_s":
            if len(words) != 1 or not words[0].isdigit() or int(words[0]) < 20:
                raise ScenarioError(f"line {no}: record_s wants a whole number >= 20")
            sc["record_s"] = int(words[0])
        elif key == "fake_args":
            sc["fake_args"] = shlex.split(rest)
        elif key == "restart":
            if len(words) != 2 or not all(w.isdigit() for w in words) or int(words[0]) < 1:
                raise ScenarioError(f"line {no}: restart wants <at_s> <gap_s> (whole numbers, at >= 1)")
            sc["restart"] = (int(words[0]), int(words[1]))
        elif key == "timebase":
            if words not in (["rec"], ["stream"]):
                raise ScenarioError(f"line {no}: timebase is rec or stream")
            sc["timebase"] = words[0]
        elif key == "at":
            if len(words) < 2:
                raise ScenarioError(f"line {no}: at wants <s> <command...>")
            t = _num(words[0], "at time", no)
            cmd = words[1:]
            if cmd[0] not in SHAPE_DURATION:
                raise ScenarioError(f"line {no}: unknown link-shape command {cmd[0]!r}")
            nargs, dur_i = SHAPE_DURATION[cmd[0]]
            if len(cmd) - 1 != nargs:
                raise ScenarioError(f"line {no}: {cmd[0]} wants {nargs} argument(s)")
            for a in cmd[1:]:
                _num(a, f"{cmd[0]} argument", no)
            dur = float(cmd[1 + dur_i]) if dur_i is not None else 0.0
            sc["events"].append({"at": t, "cmd": cmd, "len": dur})
        elif key in ("window", "observe"):
            if len(words) != 3 or not NAME_RE.match(words[0]):
                raise ScenarioError(f"line {no}: {key} wants <name> <start_s> <len_s>")
            s, n = _num(words[1], "start", no), _num(words[2], "length", no)
            if n < 10:
                raise ScenarioError(f"line {no}: a window needs >= 10 s")
            sc["windows" if key == "window" else "observe"].append({"name": words[0], "start": s, "len": n})
        elif key == "disturb":
            if len(words) < 2:
                raise ScenarioError(f"line {no}: disturb wants <start_s> <len_s> [label]")
            sc["disturb"].append({"start": _num(words[0], "start", no), "len": _num(words[1], "length", no),
                                  "label": " ".join(words[2:]) or "disturb", "timebase": None})
        elif key == "checks":
            bad = [w for w in words if w not in CHECKS]
            if bad or not words:
                raise ScenarioError(f"line {no}: unknown check(s) {bad}; known: {' '.join(CHECKS)}")
            sc["checks"] = words
        elif key == "set":
            if len(words) != 2:
                raise ScenarioError(f"line {no}: set wants <key>[.<path>] <value>")
            k, _, path = words[0].partition(".")
            if k not in THRESHOLDS or (path and path not in PATHS):
                raise ScenarioError(f"line {no}: unknown threshold {words[0]!r}")
            sc["set"][words[0]] = _num(words[1], words[0], no)
        else:
            raise ScenarioError(f"line {no}: unknown statement {key!r}")
    if not sc["name"]:
        raise ScenarioError("no name")
    if file_name:
        base = os.path.basename(file_name)
        if base.endswith(".scn"):
            base = base[:-4]
        if base != sc["name"]:
            raise ScenarioError(f"name {sc['name']!r} does not match the file name {base!r}")
    if sc["record_s"] is None:
        raise ScenarioError("no record_s")
    if not sc["windows"]:
        raise ScenarioError("no clean window")
    names = [w["name"] for w in sc["windows"] + sc["observe"]]
    if len(set(names)) != len(names):
        raise ScenarioError("window names must differ")
    sc["events"].sort(key=lambda e: e["at"])
    return sc


def load(path):
    with open(path) as f:
        try:
            return parse(f.read(), path)
        except ScenarioError as e:
            raise ScenarioError(f"{path}: {e}")


def threshold(sc, key, path=None):
    if path and f"{key}.{path}" in sc["set"]:
        return sc["set"][f"{key}.{path}"]
    return sc["set"].get(key, THRESHOLDS[key])


def fake_disturbances(args):
    """(start, len, label) in stream time from --outage / --video-gap / --mute <s>+<len>."""
    out = []
    for i, a in enumerate(args):
        if a in ("--outage", "--video-gap", "--mute") and i + 1 < len(args):
            m = re.match(r"^(\d+(?:\.\d+)?)\+(\d+(?:\.\d+)?)$", args[i + 1])
            if m:
                out.append((float(m.group(1)), float(m.group(2)), f"fake {a[2:]}"))
    return out


def disturbances(sc, stream_offset_s=0.0):
    """Every disturbance period in recording time: [{start, end, label}]."""
    off = stream_offset_s or 0.0
    tb_off = off if sc["timebase"] == "stream" else 0.0
    out = []
    for e in sc["events"]:
        if e["len"] > 0:
            out.append({"start": e["at"], "end": e["at"] + e["len"], "label": " ".join(e["cmd"])})
    if sc["restart"]:
        at, gap = sc["restart"]
        out.append({"start": at, "end": at + gap, "label": f"restart (gap {gap} s)"})
    for s, n, label in fake_disturbances(sc["fake_args"]):
        out.append({"start": s - off, "end": s - off + n, "label": label})
    for d in sc["disturb"]:
        out.append({"start": d["start"] - tb_off, "end": d["start"] - tb_off + d["len"], "label": d["label"]})
    return sorted(out, key=lambda d: d["start"])


def windows_rec(sc, stream_offset_s=0.0):
    """[(kind, name, start, len)] in recording time; stream-time windows are shifted and clamped."""
    off = (stream_offset_s or 0.0) if sc["timebase"] == "stream" else 0.0
    out = []
    for kind, key in (("window", "windows"), ("observe", "observe")):
        for w in sc[key]:
            s, e = w["start"] - off, w["start"] - off + w["len"]
            s, e = max(s, EDGE_S), min(e, float(sc["record_s"]))
            if e - s < 10:
                raise ScenarioError(f"window {w['name']} is shorter than 10 s in the recording "
                                    f"(stream offset {off:.1f} s)")
            out.append((kind, w["name"], round(s, 3), round(e - s, 3)))
    return out


def problems(sc, stream_offset_s=0.0):
    """Plan errors: windows in a disturbance (+ guard), events past the recording."""
    errs = []
    guard = threshold(sc, "guard_s")
    try:
        wins = windows_rec(sc, stream_offset_s)
    except ScenarioError as e:
        return [str(e)]
    dist = disturbances(sc, stream_offset_s)
    for kind, name, s, n in wins:
        if kind != "window":
            continue
        for d in dist:
            if s < d["end"] + guard and s + n > d["start"] - GUARD_BEFORE_S:
                errs.append(f"clean window {name} ({s:g}..{s + n:g} s) overlaps {d['label']} "
                            f"({d['start']:g}..{d['end']:g} s + {guard:g} s guard)")
    for e in sc["events"]:
        if e["at"] + e["len"] > sc["record_s"]:
            errs.append(f"event at {e['at']:g} s ({' '.join(e['cmd'])}) ends after the recording")
    if sc["restart"] and sc["restart"][0] + sc["restart"][1] >= sc["record_s"]:
        errs.append("the restart ends after the recording")
    return errs


def read_recording_env(run_dir):
    env = {}
    try:
        with open(os.path.join(run_dir, "recording.env")) as f:
            for line in f:
                k, _, v = line.strip().partition("=")
                env[k] = v
    except OSError:
        pass
    return env


def stream_offset(sc, run_dir):
    if sc["timebase"] != "stream" and not fake_disturbances(sc["fake_args"]):
        return 0.0
    v = read_recording_env(run_dir).get("stream_offset_s", "")
    if not v:
        raise ScenarioError(f"{run_dir}/recording.env has no stream_offset_s (needed for stream time)")
    return float(v)


# --------------------------------------------------------------------------
# obs.log

TIME_RE = re.compile(r"^(\d\d):(\d\d):(\d\d)\.(\d{3}): (.*)$")
LATENCY_RE = re.compile(r"source '([^']*)': live, latency (-?\d+(?:\.\d+)?) ms")


def parse_obs_log(text):
    """{rec_start, rec_stop, lines: [(t, msg)]}, t in seconds of the day (crossing midnight adds 24 h)."""
    lines, last, day = [], None, 0.0
    for raw in text.splitlines():
        m = TIME_RE.match(raw.rstrip("\r"))
        if not m:
            continue
        t = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) + int(m.group(4)) / 1000 + day
        if last is not None and t < last - 3600:
            day += 86400
            t += 86400
        last = t
        lines.append((t, m.group(5)))
    start = next((t for t, msg in lines if msg.startswith("==== Recording Start")), None)
    stop = next((t for t, msg in lines if msg.startswith("==== Recording Stop")), None)
    return {"rec_start": start, "rec_stop": stop, "lines": lines}


def obs_events(log, path):
    """[(rec time s, kind)] of the path's source between recording start and stop."""
    src = SOURCES[path]
    out = []
    if log["rec_start"] is None:
        return out
    stop = log["rec_stop"] if log["rec_stop"] is not None else float("inf")
    for t, msg in log["lines"]:
        if not (log["rec_start"] <= t <= stop) or f"'{src}'" not in msg and f" {src} " not in msg:
            continue
        for kind, needle in OBS_EVENTS:
            if needle in msg:
                out.append((round(t - log["rec_start"], 3), kind))
    return out


def plugin_latencies(log):
    """[(rec time s, latency ms)] of the plugin source inside the recording."""
    out = []
    if log["rec_start"] is None:
        return out
    stop = log["rec_stop"] if log["rec_stop"] is not None else float("inf")
    for t, msg in log["lines"]:
        m = LATENCY_RE.search(msg)
        if m and m.group(1) == SOURCES["plugin"] and log["rec_start"] <= t <= stop:
            out.append((round(t - log["rec_start"], 3), float(m.group(2))))
    return out


# --------------------------------------------------------------------------
# Checks

def fmt(v, f="{:+.1f}"):
    return "-" if v is None else f.format(v)


def judge(sc, win_json, obs_text, stream_offset_s=0.0):
    """[{path, check, pass, detail}] for the scenario's checks."""
    rows = []
    clean = [w for k, w, _, _ in windows_rec(sc, stream_offset_s) if k == "window"]
    log = parse_obs_log(obs_text) if obs_text is not None else None
    dist = disturbances(sc, stream_offset_s)
    for path in PATHS:
        half = (win_json or {}).get("halves", {}).get(path, {}).get("windows", {})
        ws = [(name, half.get(name)) for name in clean]
        missing = [n for n, w in ws if not w or w.get("error") or not w.get("pairs")]
        for check in sc["checks"]:
            if check == "latency" and path != "plugin":
                continue
            if check in ("offset_stable", "step", "range", "readable") and missing:
                rows.append({"path": path, "check": check, "pass": False,
                             "detail": "no pairs in window(s) " + ", ".join(
                                 f"{n} ({(half.get(n) or {}).get('error', 'not analysed')})" for n in missing)})
                continue
            if check == "offset_stable":
                tol = threshold(sc, "mean_tol_ms", path)
                ref = ws[0][1]["mean_ms"]
                diffs = [abs(w["mean_ms"] - ref) for _, w in ws]
                ok = max(diffs) <= tol
                rows.append({"path": path, "check": check, "pass": ok,
                             "detail": "means " + " ".join(f"{n} {fmt(w['mean_ms'])}" for n, w in ws)
                                       + f" ms; max diff {max(diffs):.1f} (<= {tol:g})"})
            elif check == "step":
                tol = threshold(sc, "max_step_ms", path)
                slip = threshold(sc, "picture_slip_ms", path)
                slip_tol = threshold(sc, "picture_slip_tol_ms", path)
                slips = 0
                per = []  # (largest counted step, where, window)
                for n, w in ws:
                    if slip > 0 and "steps" in w:
                        counted = [(abs(d), t) for t, d in w["steps"] if abs(abs(d) - slip) > slip_tol]
                        slips += len(w["steps"]) - len(counted)
                        # Steps of 5 ms and less are not listed: the window's largest is one of them then.
                        small = min(w["max_step_ms"] or 0.0, 5.0)
                        per.append(max(counted, default=(small, None)) + (n,))
                    else:
                        per.append((w["max_step_ms"] or 0.0, w.get("max_step_at_s"), n))
                v, at, name = max(per, key=lambda x: x[0])
                raw = max(w.get("max_step_raw_ms", w["max_step_ms"]) or 0.0 for _, w in ws)
                spikes = sum(w.get("spikes", 0) for _, w in ws)
                note = f"; {slips} picture slip(s) of {slip:g}+-{slip_tol:g} ms not counted" if slip > 0 else ""
                rows.append({"path": path, "check": check, "pass": v <= tol,
                             "detail": f"largest step {v:.1f} ms in {name} at {fmt(at, '{:.1f}')} s (<= {tol:g}); "
                                       f"raw {raw:.1f} ms, {spikes} single-pair spike(s){note}"})
            elif check == "range":
                tol = threshold(sc, "max_abs_ms", path)
                lo = min(w["min_ms"] for _, w in ws)
                hi = max(w["max_ms"] for _, w in ws)
                rows.append({"path": path, "check": check, "pass": -tol <= lo and hi <= tol,
                             "detail": f"offsets {lo:+.1f}..{hi:+.1f} ms (inside +-{tol:g})"})
            elif check == "readable":
                tol = threshold(sc, "min_readable", path)
                worst = min(ws, key=lambda nw: nw[1]["readable_of_expected"])
                ok = all(w["readable_of_expected"] >= tol for _, w in ws)
                rows.append({"path": path, "check": check, "pass": ok,
                             "detail": " ".join(f"{n} {w['readable']}/{w['expected']}" for n, w in ws)
                                       + f"; lowest {100 * worst[1]['readable_of_expected']:.1f} % (>= {100 * tol:g} %)"})
            elif check == "latency":
                tol = threshold(sc, "latency_tol_ms", path)
                lat = plugin_latencies(log) if log else []
                if len(lat) < 2:
                    rows.append({"path": path, "check": check, "pass": False,
                                 "detail": f"{len(lat)} plugin latency line(s) in the recording (obs.log)"})
                else:
                    d = lat[-1][1] - lat[0][1]
                    rows.append({"path": path, "check": check, "pass": abs(d) <= tol,
                                 "detail": f"latency {lat[0][1]:.1f} -> {lat[-1][1]:.1f} ms ({d:+.1f}, |.| <= {tol:g}; "
                                           f"range {min(x for _, x in lat):.1f}..{max(x for _, x in lat):.1f})"})
            elif check == "obs_events":
                tol = threshold(sc, "max_obs_events", path)
                guard = threshold(sc, "guard_s", path)
                if log is None or log["rec_start"] is None:
                    rows.append({"path": path, "check": check, "pass": False,
                                 "detail": "no obs.log or no 'Recording Start' in it"})
                    continue
                evs = obs_events(log, path)
                out = [(t, k) for t, k in evs
                       if not any(d["start"] - GUARD_BEFORE_S <= t <= d["end"] + guard for d in dist)]
                kinds = {}
                for _, k in out:
                    kinds[k] = kinds.get(k, 0) + 1
                det = f"{len(out)} outside disturbances (+{guard:g} s), {len(evs) - len(out)} inside"
                if out:
                    det += ": " + ", ".join(f"{k} x{n}" for k, n in sorted(kinds.items())) + \
                           f"; first at {out[0][0]:.1f} s"
                rows.append({"path": path, "check": check, "pass": len(out) <= tol, "detail": det + f" (<= {tol:g})"})
    return rows


def table(results):
    lines = []
    w = max([len(r["scenario"]) for r in results] + [8])
    lines.append(f"{'scenario':<{w}}  {'path':<6}  {'check':<13}  {'result':<6}  detail")
    for r in results:
        for row in r["rows"]:
            lines.append(f"{r['scenario']:<{w}}  {row['path']:<6}  {row['check']:<13}  "
                         f"{'pass' if row['pass'] else 'FAIL':<6}  {row['detail']}")
    n = sum(len(r["rows"]) for r in results)
    bad = sum(1 for r in results for row in r["rows"] if not row["pass"])
    lines.append(f"{n - bad} of {n} checks passed" + ("" if not bad else f", {bad} FAILED"))
    return "\n".join(lines)


# --------------------------------------------------------------------------
# Commands

def describe(sc):
    out = [f"{sc['name']}: {sc['about']}" if sc["about"] else sc["name"],
           f"  record {sc['record_s']} s ({sc['record_s'] / 60:.1f} min), times: {sc['timebase']}"]
    if sc["fake_args"]:
        out.append(f"  fake phone args   {' '.join(sc['fake_args'])}")
    if sc["restart"]:
        out.append(f"  restart           at {sc['restart'][0]} s, new stream {sc['restart'][1]} s later")
    for e in sc["events"]:
        out.append(f"  at {e['at']:>6g} s       link-shape {' '.join(e['cmd'])}")
    for kind, key in (("window ", "windows"), ("observe", "observe")):
        for w in sc[key]:
            out.append(f"  {kind}  {w['name']:<10} {w['start']:g}..{w['start'] + w['len']:g} s")
    for d in disturbances(sc):
        out.append(f"  disturbance       {d['start']:g}..{d['end']:g} s {d['label']}"
                   + (" (stream time)" if d["label"].startswith("fake ") else ""))
    out.append(f"  checks            {' '.join(sc['checks'])}")
    if sc["set"]:
        out.append("  thresholds        " + ", ".join(f"{k}={v:g}" for k, v in sc["set"].items()))
    for p in problems(sc, 20.0 if sc["timebase"] == "stream" else 0.0):
        out.append(f"  PROBLEM: {p}")
    return "\n".join(out)


def plan_shell(sc):
    restart_at, restart_gap = sc["restart"] or (0, 8)
    return "\n".join([
        f"scn_name={shlex.quote(sc['name'])}",
        f"scn_record_s={sc['record_s']}",
        f"scn_fake_args={shlex.quote(' '.join(sc['fake_args']))}",
        f"scn_restart_at={restart_at}",
        f"scn_restart_gap={restart_gap}",
        f"scn_events={len(sc['events'])}",
    ])


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    if argv[0] == "--self-test":
        return self_test()
    cmd, args = argv[0], argv[1:]
    try:
        if cmd in ("plan", "describe", "events") and len(args) == 1:
            sc = load(args[0])
            if cmd == "plan":
                print(plan_shell(sc))
            elif cmd == "describe":
                print(describe(sc))
            else:
                for e in sc["events"]:
                    print(f"{e['at']:g} {' '.join(e['cmd'])}")
            return 0
        if cmd == "windows" and len(args) == 2:
            sc = load(args[0])
            for kind, name, s, n in windows_rec(sc, stream_offset(sc, args[1])):
                print(f"{kind} {name} {s:g} {n:g}")
            return 0
        if cmd == "validate" and args:
            bad = 0
            for f in args:
                try:
                    sc = load(f)
                    ps = problems(sc, 20.0 if sc["timebase"] == "stream" else 0.0)
                except ScenarioError as e:
                    ps = [str(e)]
                for p in ps:
                    print(f"{f}: {p}")
                bad += bool(ps)
            return 1 if bad else 0
        if cmd == "check" and len(args) >= 2:
            sc, run = load(args[0]), args[1]
            opts = dict(zip(args[2::2], args[3::2]))
            wj = opts.get("--windows-json", os.path.join(run, "windows.json"))
            ol = opts.get("--obs-log", os.path.join(run, "obs.log"))
            win = json.load(open(wj)) if os.path.exists(wj) else None
            obs = open(ol, errors="replace").read() if os.path.exists(ol) else None
            rows = judge(sc, win, obs, stream_offset(sc, run))
            if win is None:
                rows.insert(0, {"path": "-", "check": "analysis", "pass": False, "detail": f"no {wj}"})
            res = {"scenario": sc["name"], "run_dir": run, "rows": rows, "pass": all(r["pass"] for r in rows)}
            if "--json" in opts:
                with open(opts["--json"], "w") as f:
                    json.dump(res, f, indent=2)
            print(table([res]))
            return 0 if res["pass"] else 1
        if cmd == "summary" and args:
            results = []
            for f in args:
                try:
                    results.append(json.load(open(f)))
                except (OSError, ValueError) as e:
                    results.append({"scenario": os.path.basename(os.path.dirname(f)) or f, "pass": False,
                                    "rows": [{"path": "-", "check": "result", "pass": False, "detail": f"unreadable: {e}"}]})
            print(table(results))
            return 0 if results and all(r.get("pass") for r in results) else 1
    except ScenarioError as e:
        print(f"[scenario] FAIL: {e}", file=sys.stderr)
        return 2
    print(__doc__)
    return 2


# --------------------------------------------------------------------------
# Self-test (canned data)

def _win(mean, step=1.0, lo=None, hi=None, readable=162, expected=164, pairs=164, err=None):
    if err:
        return {"error": err, "pairs": 0}
    return {"pairs": pairs, "expected": expected, "readable": readable, "readable_of_expected": min(1.0, readable / expected),
            "mean_ms": mean, "median_ms": mean, "stdev_ms": 0.3, "min_ms": mean - 1 if lo is None else lo,
            "max_ms": mean + 1 if hi is None else hi, "max_step_ms": step, "max_step_at_s": 42.0}


def _obs(latencies, events, rec_start="10:00:00.000", rec_stop="10:20:00.000"):
    """A canned obs.log: latency lines every 10 s and events at given recording seconds."""
    h, m, s = map(float, rec_start.split(":"))
    t0 = h * 3600 + m * 60 + s

    def ts(sec):
        t = t0 + sec
        return f"{int(t // 3600) % 24:02d}:{int(t % 3600 // 60):02d}:{int(t % 60):02d}.{int(round(t * 1000)) % 1000:03d}"
    lines = [f"{ts(-30)}: [streamwizard-live] source '{SOURCES['plugin']}': live, latency 2300.0 ms (min 1 max 2), before"]
    lines.append(f"{rec_start}: ==== Recording Start ===============================================")
    for i, v in enumerate(latencies):
        lines.append(f"{ts(5 + 10 * i)}: [streamwizard-live] source '{SOURCES['plugin']}': live, latency {v:.1f} ms "
                     "(min 1.0 max 2.0), 300 video / 469 audio frames")
    for sec, path, kind in events:
        src = SOURCES[path]
        msg = {"ts": f"Audio timestamp for '{src}' exceeded TS_SMOOTHING_THRESHOLD, diff=70010442 ns, expected 1, input 2",
               "restart": f"Source {src} audio is lagging (over by 11005.00 ms) at max audio buffering. Restarting source audio.",
               "anchor": f"[streamwizard-live] presentation clock re-anchored by source '{src}' (late): shift +80.0 ms"}[kind]
        lines.append(f"{ts(sec)}: {msg}")
    lines.append(f"{rec_stop}: ==== Recording Stop ================================================")
    # An event after the stop never counts.
    lines.append(f"{ts(1300)}: Audio timestamp for '{SOURCES['plugin']}' exceeded TS_SMOOTHING_THRESHOLD, diff=1 ns")
    return "\r\n".join(sorted(lines, key=lambda l: l[:12]))


SELF_SCN = """
# canned scenario
name   selftest
about  two clean windows around a squeeze
record_s 400
at 180 squeeze 400 30
window before 15 160
window after  240 150
observe during 180 30
set max_step_ms.srt 22.3
"""


def self_test():
    results = []

    def expect(label, cond):
        results.append((label, bool(cond)))

    sc = parse(SELF_SCN)
    expect("parse: name, record, event, windows", sc["name"] == "selftest" and sc["record_s"] == 400
           and sc["events"][0]["len"] == 30 and len(sc["windows"]) == 2 and len(sc["observe"]) == 1)
    expect("threshold override per path", threshold(sc, "max_step_ms", "srt") == 22.3
           and threshold(sc, "max_step_ms", "plugin") == THRESHOLDS["max_step_ms"])
    expect("plan: no problems", problems(sc) == [])
    bad = parse(SELF_SCN.replace("window after  240 150", "window after  200 150"))
    expect("plan: a clean window inside the guard time is a problem", len(problems(bad)) == 1)
    for wrong in ("name x y", "record_s 10", "at 5 squeeze 400", "at 5 jump 1", "window w 1", "checks magic",
                  "set nope 1", "bogus 1"):
        try:
            parse(SELF_SCN + "\n" + wrong)
            expect(f"parse rejects '{wrong}'", False)
        except ScenarioError:
            expect(f"parse rejects '{wrong}'", True)
    try:
        parse(SELF_SCN, "/x/other.scn")
        expect("parse: name must match the file", False)
    except ScenarioError:
        expect("parse: name must match the file", True)

    # Stream time: fake-phone outage at stream 210 s, offset 20 s -> recording 190 s.
    st = parse("name s\nrecord_s 400\ntimebase stream\nfake_args --clock-ppm 0 --outage 210+8\n"
               "window before 45 155\nwindow after 248 150\n")
    d = disturbances(st, 20.0)
    w = windows_rec(st, 20.0)
    expect("stream time: outage and windows shifted by the offset",
           d == [{"start": 190.0, "end": 198.0, "label": "fake outage"}]
           and w[0] == ("window", "before", 25.0, 155.0) and w[1] == ("window", "after", 228.0, 150.0))
    expect("stream time: clamped at the recording start", windows_rec(st, 44.0)[0] == ("window", "before", 5.0, 151.0))
    rs = parse("name r\nrecord_s 420\nrestart 180 8\nwindow a 15 160\nwindow b 230 180\n")
    expect("restart is a disturbance", disturbances(rs) == [{"start": 180, "end": 188, "label": "restart (gap 8 s)"}]
           and problems(rs) == [])

    good = {"halves": {"plugin": {"windows": {"before": _win(0.5), "after": _win(1.0), "during": _win(-40, 50)}},
                       "srt": {"windows": {"before": _win(-16.0, step=21.4), "after": _win(-17.0, step=21.4)}}}}
    lat_ok = [2370.0 + 0.5 * i for i in range(40)]
    obs_ok = _obs(lat_ok, [(185, "plugin", "ts"), (205, "srt", "restart"), (230, "plugin", "anchor")])

    def by(rows):
        return {(r["path"], r["check"]): r["pass"] for r in rows}

    rows = judge(sc, good, obs_ok)
    expect("good run: every check passes (the srt step of 21.4 ms is allowed by the override)",
           all(r["pass"] for r in rows) and len(rows) == 11)
    expect("observe windows are not checked (the -40 ms / 50 ms step in 'during' is ignored)", by(rows)[("plugin", "step")])

    def fails(label, mutate, path, check, obs=obs_ok):
        g = json.loads(json.dumps(good))
        mutate(g)
        r = by(judge(sc, g, obs))
        others = all(v for k, v in r.items() if k != (path, check))
        expect(f"{label}: {path} {check} fails, the rest passes", r[(path, check)] is False and others)

    fails("mean moved 16 ms", lambda g: g["halves"]["plugin"]["windows"]["after"].update(mean_ms=16.5, median_ms=16.5,
                                                                                          min_ms=15.5, max_ms=17.5),
          "plugin", "offset_stable")
    fails("step of 11 ms", lambda g: g["halves"]["plugin"]["windows"]["before"].update(max_step_ms=11.0), "plugin", "step")
    fails("srt step over one AAC frame + 1 ms", lambda g: g["halves"]["srt"]["windows"]["after"].update(max_step_ms=23.0),
          "srt", "step")
    slip_sc = parse(SELF_SCN + "\nset picture_slip_ms 33.33\n")
    g = json.loads(json.dumps(good))
    g["halves"]["plugin"]["windows"]["before"].update(max_step_ms=34.0, steps=[[60.0, 34.0], [127.0, -33.1]])
    r = by(judge(slip_sc, g, obs_ok))
    expect("picture slips of one frame interval do not count when picture_slip_ms is set", r[("plugin", "step")])
    expect("... and count without it", not by(judge(sc, g, obs_ok))[("plugin", "step")])
    g["halves"]["plugin"]["windows"]["before"].update(max_step_ms=34.0, steps=[[60.0, 34.0], [90.0, -21.3]])
    expect("a 21 ms step next to a picture slip still fails", not by(judge(slip_sc, g, obs_ok))[("plugin", "step")])
    g["halves"]["plugin"]["windows"]["before"].update(max_step_ms=40.0, steps=[[60.0, 40.0]])
    expect("a 40 ms step is no picture slip", not by(judge(slip_sc, g, obs_ok))[("plugin", "step")])

    fails("one offset at -41 ms", lambda g: g["halves"]["srt"]["windows"]["before"].update(min_ms=-41.0), "srt", "range")
    fails("readable 160 of 164 (97.6 %)", lambda g: g["halves"]["plugin"]["windows"]["after"].update(
        readable=160, readable_of_expected=160 / 164), "plugin", "readable")
    fails("latency +31 ms", lambda g: None, "plugin", "latency",
          obs=_obs([2370.0] * 20 + [2401.0], [(185, "plugin", "ts")]))
    fails("TS_SMOOTHING outside the disturbance", lambda g: None, "plugin", "obs_events",
          obs=_obs(lat_ok, [(185, "plugin", "ts"), (100, "plugin", "ts")]))
    fails("Restarting source audio 31 s after the squeeze ended", lambda g: None, "srt", "obs_events",
          obs=_obs(lat_ok, [(241, "srt", "restart")]))
    r = by(judge(sc, {"halves": {"plugin": {"windows": {"before": _win(0, err="too few flash/beep pairs")}}}}, obs_ok))
    expect("a window without pairs fails the window checks of that path", not r[("plugin", "offset_stable")]
           and not r[("plugin", "step")] and not r[("srt", "range")] and r[("plugin", "latency")])
    r = by(judge(sc, good, None))
    expect("no obs.log: latency and obs_events fail", not r[("plugin", "latency")] and not r[("srt", "obs_events")])
    sel = parse(SELF_SCN + "\nchecks range step\n")
    expect("checks line limits the checks", {c for _, c in by(judge(sel, good, obs_ok))} == {"range", "step"})

    # obs.log across midnight, CRLF.
    log = parse_obs_log("23:59:59.500: ==== Recording Start ====\r\n00:00:10.500: [streamwizard-live] source "
                        f"'{SOURCES['plugin']}': live, latency 2000.0 ms\r\n00:01:00.000: ==== Recording Stop ====\r\n")
    expect("obs.log: midnight crossing and CRLF", plugin_latencies(log) == [(11.0, 2000.0)])

    # Command line: check + summary on files.
    with tempfile.TemporaryDirectory() as tmp:
        scn = os.path.join(tmp, "selftest.scn")
        open(scn, "w").write(SELF_SCN)
        run = os.path.join(tmp, "run")
        os.makedirs(run)
        json.dump(good, open(os.path.join(run, "windows.json"), "w"))
        open(os.path.join(run, "obs.log"), "w").write(obs_ok)
        out = os.path.join(run, "result.json")
        rc = main(["check", scn, run, "--json", out])
        rc2 = main(["summary", out])
        expect("check + summary commands: exit 0 on a good run", rc == 0 and rc2 == 0)
        open(os.path.join(run, "obs.log"), "w").write(_obs(lat_ok, [(100, "srt", "anchor")]))
        rc = main(["check", scn, run, "--json", out])
        rc2 = main(["summary", out])
        expect("check + summary commands: exit 1 when a check fails", rc == 1 and rc2 == 1)

    print("\n== self-test")
    for label, ok in results:
        print(f"  {'ok  ' if ok else 'FAIL'} {label}")
    return 0 if all(ok for _, ok in results) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
