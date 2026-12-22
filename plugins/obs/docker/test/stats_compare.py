#!/usr/bin/env python3
"""Field-by-field comparison of two stats recordings (SWIRL-238).

    python3 stats_compare.py OLD_DIR NEW_DIR [--report FILE]

OLD_DIR and NEW_DIR each hold events.jsonl (one vendor event per line:
t, vendor, type, data; t in seconds from the start of the action script)
and meta.json (action times, GetStatus at start and end), as written by
stats_compare_record.py. Standard library only; needs no Docker.

What is compared (each check prints its rule and a verdict; any FAIL makes
the exit status 1):

- Phases: the action script cuts each run into phases (idle, streaming,
  ...). The first GUARD_S seconds after an action are a transition and are
  left out of the per-phase checks (outputs need a moment to start or stop).
- Field groups: the SourceStats payload, each node category (scene, group,
  source, async source, filter, ...), the OutputStats payload and its
  blocks (streaming, streaming.videoEncoder, streaming.audioEncoder,
  recording, render, system, session).
- Per group: the same field names, each field with the same JSON type(s),
  and each field present in the same phases (in all, some or none of the
  group's objects of that phase).
- JSON types are taken as written on the wire: obs-websocket writes an
  obs_data double with a decimal point (60.0) and an int without one, so a
  double that happens to be whole is still a float. A field that is an int
  in one run and a float in the other is a FAIL.
- Exact fields: per object (a node by its path of names) and per phase the
  same set of values in both runs.
- Measured fields: each has a stated rule (RULES), printed with the result.
- Event timing, the tree shape, GetStatus (all but version) and coverage
  (the scene collection and the action script exercise what they must).
"""

import argparse
import json
import math
import os
import statistics
import sys

GUARD_S = 2.0

PHASE_AFTER = {
    "stream-start": "streaming",
    "record-start": "stream+record",
    "record-stop": "stream,rec-stopped",
    "studio-on": "stream+studio",
    "studio-off": "stream,studio-off",
    "stream-stop": "stream-stopped",
}
STREAM_PHASES = {"streaming", "stream+record", "stream,rec-stopped", "stream+studio", "stream,studio-off"}

# --- Loading -------------------------------------------------------------------


class Run:
    def __init__(self, path):
        self.path = path
        with open(os.path.join(path, "meta.json"), encoding="utf-8") as f:
            self.meta = json.load(f)
        self.events = []
        with open(os.path.join(path, "events.jsonl"), encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    self.events.append(json.loads(line))
        self.events.sort(key=lambda e: e["t"])
        self.seconds = float(self.meta["seconds"])
        self.label = self.meta.get("label") or os.path.basename(path)
        self.phases = self._phases()
        self.records = list(self._records())

    def _phases(self):
        """[(name, start, end, steady_start)] from the actual action times."""
        cuts = [("idle", 0.0)] + [(PHASE_AFTER[a["action"]], float(a["t"])) for a in self.meta["actions"]]
        out = []
        for i, (name, start) in enumerate(cuts):
            end = cuts[i + 1][1] if i + 1 < len(cuts) else self.seconds
            guard = 0.0 if i == 0 else min(GUARD_S, 0.4 * (end - start))
            out.append((name, start, end, start + guard))
        return out

    def phase_of(self, t):
        for name, start, end, steady in self.phases:
            if start <= t < end or (end == self.seconds and t >= end):
                return name, t >= steady
        return None, False

    def _records(self):
        for idx, ev in enumerate(self.events):
            phase, steady = self.phase_of(ev["t"])
            data = ev["data"] or {}
            base = {"t": ev["t"], "phase": phase, "steady": steady, "event": idx}
            if ev["type"] == "SourceStats":
                yield Rec("SourceStats", "payload", data, **base)
                for root in data.get("sources", []) if isinstance(data.get("sources"), list) else []:
                    yield from walk(root, "", base)
            elif ev["type"] == "OutputStats":
                yield Rec("OutputStats", "payload", data, **base)
                for block in ("streaming", "recording", "render", "system", "session"):
                    obj = data.get(block)
                    if isinstance(obj, dict):
                        yield Rec(f"OutputStats.{block}", block, obj, **base)
                        if block == "streaming":
                            for enc in ("videoEncoder", "audioEncoder"):
                                if isinstance(obj.get(enc), dict):
                                    yield Rec(f"OutputStats.streaming.{enc}", enc, obj[enc], **base)
            else:
                yield Rec(f"other:{ev['type']}", "payload", data, **base)


class Rec:
    __slots__ = ("group", "key", "obj", "t", "phase", "steady", "event")

    def __init__(self, group, key, obj, t, phase, steady, event):
        self.group, self.key, self.obj = group, key, obj
        self.t, self.phase, self.steady, self.event = t, phase, steady, event


def node_group(node):
    cat = node.get("category")
    return f"SourceStats.node[{cat}{' async' if node.get('async') is True else ''}]"


def walk(node, parent, base):
    path = f"{parent}/{node.get('name')}"
    yield Rec(node_group(node), path, node, **base)
    for child in node.get("children", []) if isinstance(node.get("children"), list) else []:
        yield from walk(child, path, base)


def tree_shape(event):
    out = []

    def rec(node, parent):
        path = f"{parent}/{node.get('name')}"
        out.append((path, node.get("category"), node.get("childCount")))
        for c in node.get("children", []):
            rec(c, path)

    for root in event["data"].get("sources", []):
        rec(root, "")
    return tuple(out)


# --- Helpers ----------------------------------------------------------------------


def jtype(v):
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, int):
        return "int"
    if isinstance(v, float):
        return "float"
    if isinstance(v, str):
        return "string"
    if isinstance(v, list):
        return "array"
    if isinstance(v, dict):
        return "object"
    if v is None:
        return "null"
    return type(v).__name__


def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def med(vals):
    return statistics.median(vals) if vals else None


def pctl(vals, p):
    if not vals:
        return None
    s = sorted(vals)
    k = (len(s) - 1) * p
    lo, hi = math.floor(k), math.ceil(k)
    return s[lo] + (s[hi] - s[lo]) * (k - lo)


def fmt(v):
    if v is None:
        return "-"
    if isinstance(v, bool):
        return str(v).lower()
    if isinstance(v, int):
        a = abs(v)
        if a >= 10**9:
            return f"{v / 1e9:.2f}G"
        if a >= 10**6:
            return f"{v / 1e6:.2f}M"
        if a >= 10**4:
            return f"{v / 1e3:.1f}k"
        return str(v)
    if isinstance(v, float):
        a = abs(v)
        if a >= 10**9:
            return f"{v / 1e9:.2f}G"
        if a >= 10**6:
            return f"{v / 1e6:.2f}M"
        if a >= 1000:
            return f"{v:.0f}"
        if a >= 10 or a == 0:
            return f"{v:.1f}"
        return f"{v:.3g}"
    return str(v)


def within_factor(a, b, factor, floor):
    """a and b within `factor` of each other, or both at most `floor`."""
    if a is None or b is None:
        return False
    if abs(a) <= floor and abs(b) <= floor:
        return True
    lo, hi = sorted((abs(a), abs(b)))
    return lo > 0 and hi / lo <= factor


def within_rel(a, b, rel):
    if a is None or b is None:
        return False
    hi = max(abs(a), abs(b))
    return hi == 0 or abs(a - b) <= rel * hi


# --- Rules for measured fields --------------------------------------------------------
#
# Each rule: (text, function(ctx) -> (ok, detail)). ctx gives the field's
# values in both runs: values(run, steady_only=True, phases=None), the
# per-object series in time order, and the runs.


class Ctx:
    def __init__(self, group, field, runs, recs):
        self.group, self.field, self.runs, self.recs = group, field, runs, recs

    def values(self, i, phases=None, steady=True):
        return [r.obj[self.field] for r in self.recs[i]
                if self.field in r.obj and is_num(r.obj[self.field])
                and (not steady or r.steady) and (phases is None or r.phase in phases)]

    def series(self, i):
        """{object key: [(t, value)]} over the whole run, in time order."""
        out = {}
        for r in self.recs[i]:
            v = r.obj.get(self.field)
            if is_num(v):
                out.setdefault(r.key, []).append((r.t, v))
        return out


def rule_factor(factor, floor, p_hi=0.9, factor_hi=None, floor_hi=None, unit=""):
    factor_hi = factor_hi or factor * 2
    floor_hi = floor_hi if floor_hi is not None else floor * 4
    text = (f"median within x{factor:g} of each other or both <= {floor:g}{unit}; "
            f"p{int(p_hi * 100)} within x{factor_hi:g} or both <= {floor_hi:g}{unit}")

    def f(ctx):
        o, n = ctx.values(0), ctx.values(1)
        if not o or not n:
            return False, "no values"
        mo, mn = med(o), med(n)
        po, pn = pctl(o, p_hi), pctl(n, p_hi)
        ok = within_factor(mo, mn, factor, floor) and within_factor(po, pn, factor_hi, floor_hi)
        return ok, f"median {fmt(mo)}/{fmt(mn)}, p{int(p_hi * 100)} {fmt(po)}/{fmt(pn)}"

    return text, f


def rule_zero():
    def f(ctx):
        o, n = ctx.values(0, steady=False), ctx.values(1, steady=False)
        nz = sum(1 for v in o if v != 0), sum(1 for v in n if v != 0)
        return (bool(o) and bool(n) and nz == (0, 0)), f"non-zero values {nz[0]}/{nz[1]}"

    return "0 in every event of both runs (gpuProfiling false; GPU timers give no data on OpenGL)", f


def monotonic(ctx, i):
    """(ok, first value, last value, max) over every object of the run."""
    ok = True
    first = last = top = None
    for key, pts in ctx.series(i).items():
        for (_, a), (_, b) in zip(pts, pts[1:]):
            if b < a:
                ok = False
        if pts:
            first = pts[0][1] if first is None else min(first, pts[0][1])
            last = pts[-1][1] if last is None else max(last, pts[-1][1])
            top = max(v for _, v in pts) if top is None else max(top, max(v for _, v in pts))
    return ok, first, last, top


def rule_counter(rel=None, abs_tol=None, abs_of=None, abs_rel=0.0, use_max=False):
    """Never goes down within a run; the increase over the run (or the
    largest value, use_max) within rel of each other, or within an absolute
    tolerance max(abs_tol, abs_rel * the other run's increase of the field
    abs_of)."""
    parts = ["never goes down within a run"]
    what = "largest value" if use_max else "increase over the run"
    if rel is not None:
        parts.append(f"{what} within {rel * 100:g}% of each other")
    if abs_tol is not None:
        extra = f", {abs_rel * 100:g}% of {abs_of}'s increase" if abs_of else ""
        parts.append(f"{what} differs by at most max({abs_tol}{extra})")
    text = "; ".join(parts)

    def f(ctx):
        res = [monotonic(ctx, i) for i in (0, 1)]
        if any(r[1] is None for r in res):
            return False, "no values"
        incs = [(r[3] if use_max else r[2] - r[1]) for r in res]
        ok = res[0][0] and res[1][0]
        detail = f"monotonic {str(res[0][0]).lower()}/{str(res[1][0]).lower()}, {what} {fmt(incs[0])}/{fmt(incs[1])}"
        if rel is not None:
            ok = ok and within_rel(incs[0], incs[1], rel)
        if abs_tol is not None:
            tol = abs_tol
            if abs_of:
                other = Ctx(ctx.group, abs_of, ctx.runs, ctx.recs)
                o_res = [monotonic(other, i) for i in (0, 1)]
                if all(r[1] is not None for r in o_res):
                    tol = max(tol, abs_rel * max(r[2] - r[1] for r in o_res))
            ok = ok and abs(incs[0] - incs[1]) <= tol
            detail += f" (tolerance {fmt(tol)})"
        return ok, detail

    return text, f


def rule_kbps():
    text = ("median over the steady streaming phases within 25% of each other and > 0; "
            "median outside streaming <= 1 kbps in both")

    def f(ctx):
        so, sn = ctx.values(0, STREAM_PHASES), ctx.values(1, STREAM_PHASES)
        oo = ctx.values(0, {"idle", "stream-stopped"})
        on = ctx.values(1, {"idle", "stream-stopped"})
        if not so or not sn:
            return False, "no values while streaming"
        mo, mn = med(so), med(sn)
        ok = mo > 0 and mn > 0 and within_rel(mo, mn, 0.25)
        outside = (med(oo) if oo else 0.0, med(on) if on else 0.0)
        ok = ok and outside[0] <= 1 and outside[1] <= 1
        return ok, f"streaming median {fmt(mo)}/{fmt(mn)}, outside {fmt(outside[0])}/{fmt(outside[1])}"

    return text, f


def rule_band(points, lo=0.0, hi=100.0):
    text = f"every value in [{lo:g}, {hi:g}]; medians differ by at most {points:g}"

    def f(ctx):
        o, n = ctx.values(0, steady=False), ctx.values(1, steady=False)
        if not o or not n:
            return False, "no values"
        inside = all(lo <= v <= hi for v in o + n)
        mo, mn = med(o), med(n)
        return inside and abs(mo - mn) <= points, f"median {fmt(mo)}/{fmt(mn)}, all in band {str(inside).lower()}"

    return text, f


def rule_cpu():
    text = "medians differ by at most max(10 points, 50% of the larger)"

    def f(ctx):
        o, n = ctx.values(0), ctx.values(1)
        if not o or not n:
            return False, "no values"
        mo, mn = med(o), med(n)
        return abs(mo - mn) <= max(10.0, 0.5 * max(mo, mn)), f"median {fmt(mo)}/{fmt(mn)}"

    return text, f


def rule_rel(rel, what="median"):
    text = f"{what}s within {rel * 100:g}% of each other"

    def f(ctx):
        o, n = ctx.values(0), ctx.values(1)
        if not o or not n:
            return False, "no values"
        mo, mn = med(o), med(n)
        return within_rel(mo, mn, rel), f"median {fmt(mo)}/{fmt(mn)}"

    return text, f


def rule_mem_factor(factor):
    text = f"medians within x{factor:g} of each other"

    def f(ctx):
        o, n = ctx.values(0), ctx.values(1)
        if not o or not n:
            return False, "no values"
        mo, mn = med(o), med(n)
        return within_factor(mo, mn, factor, 0), f"median {fmt(mo)}/{fmt(mn)}"

    return text, f


def rule_connect():
    text = "every value in [0, 5000] ms; medians within x5 or both <= 500 ms"

    def f(ctx):
        o, n = ctx.values(0, steady=False), ctx.values(1, steady=False)
        if not o or not n:
            return False, "no values"
        inside = all(0 <= v <= 5000 for v in o + n)
        mo, mn = med(o), med(n)
        return inside and within_factor(mo, mn, 5, 500), f"median {fmt(mo)}/{fmt(mn)}"

    return text, f


EXACT = "exact"
STATE = "state"
TREE = "tree"

NODE_RULES = {
    **{k: EXACT for k in ("name", "category", "displayName", "kindId", "uuid", "width", "height",
                          "enabled", "async", "filter", "private", "childCount")},
    "active": STATE, "rendered": STATE, "children": TREE,
    "tickAvg": rule_factor(3, 0.05, unit=" ms"), "tickMax": rule_factor(3, 0.1, unit=" ms"),
    "renderAvg": rule_factor(3, 0.05, unit=" ms"), "renderMax": rule_factor(3, 0.1, unit=" ms"),
    "renderTotal": rule_factor(3, 0.05, unit=" ms"), "total": rule_factor(3, 0.05, unit=" ms"),
    "renderGpuAvg": rule_zero(), "renderGpuMax": rule_zero(), "renderGpuTotal": rule_zero(),
    "gpuPercentage": rule_zero(),
    "cpuPercentage": rule_factor(3, 0.15, unit="%"), "totalPercentage": rule_factor(3, 0.15, unit="%"),
    "asyncInputFps": rule_factor(1.5, 0.5, unit=" fps"), "asyncRenderedFps": rule_factor(1.5, 0.5, unit=" fps"),
    "asyncInputBest": rule_factor(3, 0.1, unit=" ms"), "asyncInputWorst": rule_factor(3, 0.1, unit=" ms"),
    "asyncRenderedBest": rule_factor(3, 0.1, unit=" ms"), "asyncRenderedWorst": rule_factor(3, 0.1, unit=" ms"),
}

RULES = {
    "SourceStats": {"sources": TREE, "frameTime": EXACT},
    "OutputStats": {k: TREE for k in ("streaming", "recording", "render", "system", "session")},
    "OutputStats.streaming": {
        "active": STATE, "reconnecting": STATE,
        "kbps": rule_kbps(),
        "totalBytes": rule_counter(rel=0.25),
        "totalFrames": rule_counter(rel=0.05),
        "droppedFrames": rule_counter(abs_tol=10, abs_of="totalFrames", abs_rel=0.02),
        "dropPercent": rule_band(2),
        "congestion": rule_band(0.1, 0.0, 1.0),
        "connectTimeMs": rule_connect(),
        "encodeTotalFrames": rule_counter(rel=0.05),
        "encodeSkippedFrames": rule_counter(abs_tol=10, abs_of="encodeTotalFrames", abs_rel=0.02),
        "encodeLagPercent": rule_band(2),
        "videoEncoder": TREE, "audioEncoder": TREE,
    },
    "OutputStats.streaming.videoEncoder": {k: EXACT for k in ("id", "codec", "width", "height", "bitrate")},
    "OutputStats.streaming.audioEncoder": {k: EXACT for k in ("id", "codec", "width", "height", "bitrate")},
    "OutputStats.recording": {
        "active": STATE,
        "totalBytes": rule_counter(rel=0.25, use_max=True),
        "diskFreeBytes": rule_rel(0.05),
    },
    "OutputStats.render": {
        "targetFps": EXACT,
        "activeFps": rule_rel(0.10),
        "avgFrameRenderMs": rule_factor(3, 0.5, unit=" ms"),
        "totalFrames": rule_counter(rel=0.03),
        "laggedFrames": rule_counter(abs_tol=10, abs_of="totalFrames", abs_rel=0.02),
        "renderLagPercent": rule_band(2),
    },
    "OutputStats.system": {
        "sysTotalBytes": EXACT,
        "cpuPercent": rule_cpu(),
        "memoryRssBytes": rule_mem_factor(1.5),
        "sysFreeBytes": rule_mem_factor(2),
    },
    "OutputStats.session": {k: EXACT for k in ("streaming", "recording", "studioMode", "programScene",
                                                "previewScene", "transition")},
}


def rule_for(group, field):
    if group.startswith("SourceStats.node["):
        return NODE_RULES.get(field)
    return RULES.get(group, {}).get(field)


# --- The comparison ------------------------------------------------------------------------


class Report:
    def __init__(self):
        self.lines = []
        self.failures = []

    def out(self, line=""):
        self.lines.append(line)
        print(line, flush=True)

    def verdict(self, ok, what):
        if not ok:
            self.failures.append(what)
        return "PASS" if ok else "FAIL"


def presence(recs, phases, field):
    """{phase: all|some|none} over the steady objects of each phase."""
    out = {}
    for ph in phases:
        objs = [r for r in recs if r.steady and r.phase == ph]
        if not objs:
            out[ph] = "-"
            continue
        n = sum(1 for r in objs if field in r.obj)
        out[ph] = "all" if n == len(objs) else ("none" if n == 0 else "some")
    return out


def value_sets(recs, field):
    """{(key, phase): set of JSON values} over the steady objects."""
    out = {}
    for r in recs:
        if r.steady and field in r.obj:
            out.setdefault((r.key, r.phase), set()).add(json.dumps(r.obj[field], sort_keys=True))
    return out


def summary(recs, field):
    vals = [r.obj[field] for r in recs if field in r.obj]
    types = sorted({jtype(v) for v in vals}) or ["-"]
    nums = [v for v in vals if is_num(v)]
    if nums:
        stats = f"{fmt(min(nums))}/{fmt(med(nums))}/{fmt(max(nums))}"
    elif vals and not isinstance(vals[0], (list, dict)):
        distinct = sorted({json.dumps(v) for v in vals})
        stats = f"{len(distinct)} value{'s' if len(distinct) != 1 else ''}"
        if len(distinct) <= 2:
            stats += " " + ",".join(d[:24] for d in distinct)
    else:
        stats = ""
    return "|".join(types), len(vals), stats


def compare(old, new, rep):
    runs = (old, new)
    phase_names = [p[0] for p in old.phases]
    rep.out(f"stats comparison (SWIRL-238): OLD {old.path}  NEW {new.path}")
    rep.out(f"OBS {old.meta.get('obsVersion')} / {new.meta.get('obsVersion')}; "
            f"{old.seconds:g} s / {new.seconds:g} s per run; guard {GUARD_S:g} s after each action")
    for run in runs:
        rep.out(f"  {run.label:>3} phases: " + ", ".join(
            f"{n} {s:.1f}-{e:.1f}s" for n, s, e, _ in run.phases))
    if [p[0] for p in new.phases] != phase_names:
        rep.out(f"phases differ: {phase_names} vs {[p[0] for p in new.phases]}  FAIL")
        rep.failures.append("phases")
    rep.out("JSON types as written on the wire: a double is a float even when whole (60.0); "
            "int in one run and float in the other is a FAIL.")
    rep.out("Columns: field  type OLD/NEW  present OLD/NEW (objects)  min/median/max OLD | NEW  verdict  rule")

    # Group records per run.
    by_group = [{}, {}]
    for i, run in enumerate(runs):
        for r in run.records:
            by_group[i].setdefault(r.group, []).append(r)
    groups = sorted(set(by_group[0]) | set(by_group[1]), key=group_order)

    for g in groups:
        recs = (by_group[0].get(g, []), by_group[1].get(g, []))
        fields = [set(), set()]
        for i in (0, 1):
            for r in recs[i]:
                fields[i].update(r.obj)
        rep.out("")
        rep.out(f"== {g}: {len(recs[0])}/{len(recs[1])} objects, {len(fields[0])}/{len(fields[1])} fields")
        gp = (presence_of_group(recs[0], phase_names), presence_of_group(recs[1], phase_names))
        ok = gp[0] == gp[1] and bool(recs[0]) and bool(recs[1])
        rep.out(f"   group in phases: OLD {fmt_presence(gp[0], phase_names)} | NEW {fmt_presence(gp[1], phase_names)}"
                f"  {rep.verdict(ok, g + ' presence')}")
        for field in sorted(fields[0] | fields[1]):
            compare_field(g, field, recs, runs, phase_names, fields, rep)

    compare_tree(runs, rep)
    compare_timing(runs, rep)
    compare_status(runs, rep)
    coverage(runs, by_group, rep)
    streaming_presence(by_group, phase_names, rep)

    rep.out("")
    if rep.failures:
        rep.out(f"FAIL ({len(rep.failures)}): " + "; ".join(rep.failures))
    else:
        rep.out("PASS")


def group_order(g):
    order = ["SourceStats", "SourceStats.node[scene]", "SourceStats.node[group]", "SourceStats.node[source]",
             "SourceStats.node[source async]", "SourceStats.node[filter]", "OutputStats",
             "OutputStats.streaming", "OutputStats.streaming.videoEncoder", "OutputStats.streaming.audioEncoder",
             "OutputStats.recording", "OutputStats.render", "OutputStats.system", "OutputStats.session"]
    return (order.index(g) if g in order else len(order), g)


def presence_of_group(recs, phases):
    have = {r.phase for r in recs if r.steady}
    return {ph: ph in have for ph in phases}


def fmt_presence(p, phases):
    return "".join("+" if p[ph] is True else ("." if p[ph] is False else p[ph]) for ph in phases)


PRES_SHORT = {"all": "A", "some": "s", "none": ".", "-": "-"}


def compare_field(g, field, recs, runs, phase_names, fields, rep):
    problems = []
    so, sn = summary(recs[0], field), summary(recs[1], field)
    if field not in fields[0] or field not in fields[1]:
        problems.append(f"only in {'NEW' if field not in fields[0] else 'OLD'}")
    if so[0] != sn[0]:
        problems.append(f"type {so[0]} vs {sn[0]}")
    if "|" in so[0] or "|" in sn[0]:
        problems.append("more than one type")
    po, pn = presence(recs[0], phase_names, field), presence(recs[1], phase_names, field)
    if po != pn:
        problems.append("presence by phase differs")
    pres = "".join(PRES_SHORT[po[p]] for p in phase_names)
    if po != pn:
        pres += "/" + "".join(PRES_SHORT[pn[p]] for p in phase_names)

    rule = rule_for(g, field)
    rule_text = ""
    if rule is None:
        problems.append("no rule for this field")
    elif rule in (EXACT, STATE):
        rule_text = "same values per object and phase" if rule == EXACT else "state: same values per object and phase"
        vo, vn = value_sets(recs[0], field), value_sets(recs[1], field)
        diff = sorted(k for k in set(vo) | set(vn) if vo.get(k) != vn.get(k))
        if diff:
            k = diff[0]
            problems.append(f"{len(diff)} object/phase value sets differ, e.g. {k[0]} in {k[1]}: "
                            f"{sorted(vo.get(k, []))} vs {sorted(vn.get(k, []))}")
    elif rule == TREE:
        rule_text = "structure (checked by the group lines and the tree shape)"
    else:
        rule_text, fn = rule
        ok, detail = fn(Ctx(g, field, runs, recs))
        rule_text = f"{rule_text} [{detail}]"
        if not ok:
            problems.append("rule failed")
    ok = not problems
    verdict = rep.verdict(ok, f"{g}.{field}" + (f" ({'; '.join(problems)})" if problems else ""))
    rep.out(f"   {field:<20} {so[0]}/{sn[0]:<7} n {so[1]}/{sn[1]:<5} {so[2]:<22} | {sn[2]:<22} "
            f"{verdict}  phases {pres}  {rule_text}")
    if problems:
        rep.out(f"      -> {'; '.join(problems)}")


def compare_tree(runs, rep):
    rep.out("")
    rep.out("== SourceStats tree shape (path, category, childCount) per steady phase")
    shapes = []
    for run in runs:
        per = {}
        for ev in run.events:
            if ev["type"] != "SourceStats":
                continue
            ph, steady = run.phase_of(ev["t"])
            if steady:
                per.setdefault(ph, set()).add(tree_shape(ev))
        shapes.append(per)
    ok = shapes[0] == shapes[1] and all(len(s) == 1 for s in shapes[0].values())
    one = next(iter(next(iter(shapes[0].values()), {None})), None)
    if one:
        for path, cat, cc in one:
            rep.out(f"   {cat:<10} {path}  ({cc} children)")
    rep.out(f"   one shape per phase in both runs and the same: {rep.verdict(ok, 'tree shape')}")


def compare_timing(runs, rep):
    rep.out("")
    rep.out("== Event timing (rules: SourceStats then OutputStats strictly alternating; mean gap in "
            "[0.95, 1.05] s; max gap <= 2.1 s; OutputStats within 0.25 s of its SourceStats; "
            "counts of the runs differ by <= 2)")
    counts = []
    for run in runs:
        evs = [e for e in run.events if e["type"] in ("SourceStats", "OutputStats")]
        while evs and evs[0]["type"] != "SourceStats":
            evs.pop(0)
        alternating = all(e["type"] == ("SourceStats" if i % 2 == 0 else "OutputStats") for i, e in enumerate(evs))
        others = [e["type"] for e in run.events if e["type"] not in ("SourceStats", "OutputStats")]
        line = []
        ok = alternating and not others
        for kind in ("SourceStats", "OutputStats"):
            ts = [e["t"] for e in evs if e["type"] == kind]
            gaps = [b - a for a, b in zip(ts, ts[1:])]
            mean = statistics.mean(gaps) if gaps else 0
            mx = max(gaps) if gaps else 0
            ok = ok and len(ts) >= 3 and 0.95 <= mean <= 1.05 and mx <= 2.1
            line.append(f"{kind} {len(ts)}, mean gap {mean:.3f} s, max {mx:.3f} s")
            counts.append(len(ts))
        pairs = [evs[i + 1]["t"] - evs[i]["t"] for i in range(0, len(evs) - 1, 2)]
        worst = max(pairs) if pairs else 0
        ok = ok and worst < 0.25
        rep.out(f"   {run.label:>3}: " + "; ".join(line) +
                f"; alternating {str(alternating).lower()}; OutputStats after SourceStats max {worst * 1000:.1f} ms"
                + (f"; other events {sorted(set(others))}" if others else "")
                + f"  {rep.verdict(ok, run.label + ' timing')}")
    ok = abs(counts[0] - counts[2]) <= 2 and abs(counts[1] - counts[3]) <= 2
    rep.out(f"   counts OLD {counts[0]}/{counts[1]}, NEW {counts[2]}/{counts[3]}  {rep.verdict(ok, 'event counts')}")


def compare_status(runs, rep):
    rep.out("")
    rep.out("== GetStatus (all fields but version the same, at the start and the end of each run)")
    st = []
    for run in runs:
        for when in ("getStatusStart", "getStatusEnd"):
            st.append(run.meta.get(when) or {})
    strip = [{k: v for k, v in s.items() if k != "version"} for s in st]
    types = [{k: jtype(v) for k, v in s.items()} for s in st]
    ok = all(s == strip[0] for s in strip) and all(t == types[0] for t in types) and bool(strip[0])
    rep.out(f"   OLD {st[0]} / end {st[1]}")
    rep.out(f"   NEW {st[2]} / end {st[3]}")
    rep.out(f"   version OLD {st[0].get('version')!r}, NEW {st[2].get('version')!r}  {rep.verdict(ok, 'GetStatus')}")


def coverage(runs, by_group, rep):
    rep.out("")
    rep.out("== Coverage: what the scene collection and the action script must exercise (both runs)")
    checks = []

    def nodes(i, group):
        return [r for r in by_group[i].get(group, [])]

    def steady_vals(i, group, field, phases):
        return [r.obj.get(field) for r in by_group[i].get(group, []) if r.steady and r.phase in phases]

    for i, run in enumerate(runs):
        roots = {r.key for r in by_group[i].get("SourceStats.node[scene]", []) if r.key.count("/") == 1}
        nested = {r.key for r in by_group[i].get("SourceStats.node[scene]", []) if r.key.count("/") > 1}
        groups = [r for r in nodes(i, "SourceStats.node[group]") if r.obj.get("childCount", 0) >= 1]
        asyncs = nodes(i, "SourceStats.node[source async]")
        filters = nodes(i, "SourceStats.node[filter]")
        hidden = [r for r in nodes(i, "SourceStats.node[source]") if r.obj.get("enabled") is False]
        rec_bytes = max([x for x in steady_vals(i, "OutputStats.recording", "totalBytes", {"stream+record"})
                         if is_num(x)] or [0])
        res = [
            ("two scenes (roots)", len(roots) == 2, f"{sorted(roots)}"),
            ("a scene nested in the other", bool(nested), f"{sorted(nested)}"),
            ("a group with a source in it", bool(groups), f"{sorted({r.key for r in groups})}"),
            ("an async (media) source", bool(asyncs), f"{sorted({r.key for r in asyncs})}"),
            ("a filter enabled and one disabled",
             any(r.obj.get("enabled") is True for r in filters) and any(r.obj.get("enabled") is False for r in filters),
             f"{sorted({(r.key.rsplit('/', 1)[-1], r.obj.get('enabled')) for r in filters})}"),
            ("a hidden scene item", bool(hidden), f"{sorted({r.key for r in hidden})}"),
            ("streaming.active true while streaming",
             (v := steady_vals(i, "OutputStats.streaming", "active", STREAM_PHASES)) and all(x is True for x in v),
             f"{len(v)} events"),
            ("encoder blocks while streaming",
             bool(steady_vals(i, "OutputStats.streaming.videoEncoder", "id", STREAM_PHASES))
             and bool(steady_vals(i, "OutputStats.streaming.audioEncoder", "id", STREAM_PHASES)), ""),
            ("recording.active and totalBytes > 0 while recording",
             (v := steady_vals(i, "OutputStats.recording", "active", {"stream+record"})) and all(x is True for x in v)
             and rec_bytes > 0,
             f"totalBytes while recording: max {fmt(rec_bytes)}"),
            ("previewScene in studio mode",
             (v := steady_vals(i, "OutputStats.session", "previewScene", {"stream+studio"})) and all(v),
             f"{sorted({x for x in v if x})}"),
        ]
        checks.append(res)
    for (name, ok_o, d_o), (_, ok_n, d_n) in zip(*checks):
        ok = bool(ok_o) and bool(ok_n)
        rep.out(f"   {name:<58} OLD {str(bool(ok_o)).lower():<5} NEW {str(bool(ok_n)).lower():<5} "
                f"{rep.verdict(ok, 'coverage: ' + name)}  {d_o if d_o == d_n else d_o + ' | ' + d_n}")


def streaming_presence(by_group, phase_names, rep):
    """For the docs: which streaming fields are sent in which phase."""
    rep.out("")
    rep.out("== OutputStats.streaming fields per phase (A all, s some, . none; OLD then NEW)")
    rep.out("   phases: " + ", ".join(phase_names))
    for g in ("OutputStats.streaming", "OutputStats.recording"):
        fields = set()
        for i in (0, 1):
            for r in by_group[i].get(g, []):
                fields.update(r.obj)
        for field in sorted(fields):
            p = [presence(by_group[i].get(g, []), phase_names, field) for i in (0, 1)]
            rep.out(f"   {g.split('.', 1)[1]}.{field:<20} " + " / ".join(
                "".join(PRES_SHORT[pp[ph]] for ph in phase_names) for pp in p))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("old")
    parser.add_argument("new")
    parser.add_argument("--report", default=None, help="also write the report to this file")
    args = parser.parse_args()
    rep = Report()
    try:
        compare(Run(args.old), Run(args.new), rep)
    except (OSError, ValueError, KeyError) as e:
        rep.out(f"FAIL: cannot read the recordings: {e!r}")
        rep.failures.append("input")
    if args.report:
        with open(args.report, "w", encoding="utf-8") as f:
            f.write("\n".join(rep.lines) + "\n")
        print(f"report written to {args.report}", flush=True)
    return 1 if rep.failures else 0


if __name__ == "__main__":
    sys.exit(main())
