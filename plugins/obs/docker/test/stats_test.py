#!/usr/bin/env python3
"""obs-websocket checks for the plugin's stats events and settings
(SWIRL-236, SWIRL-237).

Run by stats-run.sh inside the test container, against a headless OBS with
obs-websocket enabled and authentication off, once per OBS run:

    python3 stats_test.py --url ws://127.0.0.1:4455 --timeout 120 [--obs-pid PID] \
        --config-dir ~/.config/obs-studio --mode main|off|on|old [...]

--mode main (no settings file in place):
1. GetVersion (prints the OBS and obs-websocket versions).
2. Builds a scene state: in the current program scene a color source with
   a Color Correction filter, and a Media Source (an async source).
3. Collects vendor events (subscription Vendors, 1 << 9) for --seconds
   (default 10) and checks: vendor name "streamwizard-stats"; SourceStats
   and OutputStats about once per second, each SourceStats followed by
   its OutputStats; every field the old streamwizard-obs-stats-plugin
   (plugin.cpp) sends in this state is there with its JSON type, nothing
   else is; sources[].children nest (scene, scene item, its filter).
4. Studio mode on: OutputStats says so and names the preview scene.
5. Cases a, b, c (SWIRL-237): GetStatus defaults; SetEnabled off / on with
   the events and stats.json; SetEnabled with gpuProfiling alone and with
   nothing. Ends with {enabled: false, gpuProfiling: false} saved.
--mode off: stats are off from the start (--expect-gpu: the gpuProfiling
   it must report): no events, GetStatus and SetEnabled {} answer;
   --then-enable: SetEnabled {enabled: true} brings the events and writes
   stats.json.
--mode on: stats are on from the start with gpuProfiling false.
--mode old: the old plugin sends (this one steps aside): GetStatus has the
   old plugin's --expect-version, one SourceStats and one OutputStats per
   second.

Prints the field lists it saw; --cases FILE gets one line per case passed
here (a, b, c). Exit status 0 on success, 1 on failure.
"""

import argparse
import asyncio
import json
import os
import statistics
import sys
import time
import uuid

from load_test import Failure, NotReady, connect

VENDOR = "streamwizard-stats"
SUBSCRIBE_VENDORS = 1 << 9
REQUEST_TIMEOUT_S = 15
COLOR_NAME = "swirl-stats-color"
FILTER_NAME = "swirl-stats-filter"
MEDIA_NAME = "swirl-stats-media"

STR, INT, FLOAT, BOOL, ARRAY, OBJ = "string", "int", "float", "bool", "array", "object"

# --- The old plugin's wire format (plugin.cpp), field -> JSON type ---------

# SourceStats payload.
SOURCE_PAYLOAD = {"sources": ARRAY, "frameTime": FLOAT}
# Every node.
NODE_ALWAYS = {
    "name": STR, "category": STR, "displayName": STR,
    "width": INT, "height": INT,
    "active": BOOL, "rendered": BOOL, "enabled": BOOL,
    "async": BOOL, "filter": BOOL, "private": BOOL,
    "tickAvg": FLOAT, "tickMax": FLOAT,
    "renderAvg": FLOAT, "renderMax": FLOAT, "renderTotal": FLOAT,
    "renderGpuAvg": FLOAT, "renderGpuMax": FLOAT, "renderGpuTotal": FLOAT,
    "total": FLOAT,
    "childCount": INT, "children": ARRAY,
}
# Present when: the source has a UUID (always on OBS 30+), the frame
# interval is not 0 (always while OBS renders).
NODE_UUID = {"uuid": STR}
NODE_PERCENT = {"cpuPercentage": FLOAT, "gpuPercentage": FLOAT, "totalPercentage": FLOAT}
# Inputs only.
NODE_INPUT = {"kindId": STR}
# Async (non-filter) sources only.
NODE_ASYNC = {
    "asyncInputFps": FLOAT, "asyncRenderedFps": FLOAT,
    "asyncInputBest": FLOAT, "asyncInputWorst": FLOAT,
    "asyncRenderedBest": FLOAT, "asyncRenderedWorst": FLOAT,
}
CATEGORIES = {"source", "filter", "transition", "scene", "group", "unknown"}

OUTPUT_PAYLOAD = {"streaming": OBJ, "recording": OBJ, "render": OBJ, "system": OBJ, "session": OBJ}
STREAMING_ALWAYS = {"active": BOOL}
# When the streaming output handle exists.
STREAMING_HANDLE = {
    "reconnecting": BOOL, "kbps": FLOAT, "totalBytes": INT,
    "droppedFrames": INT, "totalFrames": INT, "dropPercent": FLOAT,
    "congestion": FLOAT, "connectTimeMs": INT,
}
# With the handle: when the output has video / encoders.
STREAMING_VIDEO = {"encodeSkippedFrames": INT, "encodeTotalFrames": INT, "encodeLagPercent": FLOAT}
STREAMING_ENCODERS = {"videoEncoder": OBJ, "audioEncoder": OBJ}
ENCODER = {"id": STR, "codec": STR, "width": INT, "height": INT, "bitrate": INT}
RECORDING_ALWAYS = {"active": BOOL}
RECORDING_OPTIONAL = {"totalBytes": INT, "diskFreeBytes": INT}
RENDER_ALWAYS = {
    "activeFps": FLOAT, "targetFps": FLOAT, "avgFrameRenderMs": FLOAT,
    "totalFrames": INT, "laggedFrames": INT, "renderLagPercent": FLOAT,
}
# cpuPercent: when the CPU meter started (always on Linux).
SYSTEM_ALWAYS = {"cpuPercent": FLOAT, "memoryRssBytes": INT, "sysTotalBytes": INT, "sysFreeBytes": INT}
SESSION_ALWAYS = {"streaming": BOOL, "recording": BOOL, "studioMode": BOOL}
# programScene and transition: always with a scene and a transition;
# previewScene: studio mode only.
SESSION_NAMES = {"programScene": STR, "transition": STR}
SESSION_PREVIEW = {"previewScene": STR}


def log(msg):
    print(f"[stats-test] {msg}", flush=True)


def check(condition, message):
    if not condition:
        raise Failure(message)
    log(f"ok: {message}")


def json_type(value):
    if isinstance(value, bool):
        return BOOL
    if isinstance(value, int):
        return INT
    if isinstance(value, float):
        return FLOAT
    if isinstance(value, str):
        return STR
    if isinstance(value, list):
        return ARRAY
    if isinstance(value, dict):
        return OBJ
    return type(value).__name__


def check_fields(where, obj, required, optional=None):
    """Every required field with its type, optional ones typed if there,
    nothing else."""
    optional = optional or {}
    if not isinstance(obj, dict):
        raise Failure(f"{where}: not an object: {obj!r}")
    for name, want in required.items():
        if name not in obj:
            raise Failure(f"{where}: missing field {name!r} (have {sorted(obj)})")
    allowed = {**required, **optional}
    for name, value in obj.items():
        if name not in allowed:
            raise Failure(f"{where}: unknown field {name!r} = {value!r}")
        got = json_type(value)
        if got != allowed[name]:
            raise Failure(f"{where}: {name!r} is {got} ({value!r}), expected {allowed[name]}")


class Client:
    """obs-websocket v5 client that keeps vendor events while requests run."""

    def __init__(self, ws):
        self.ws = ws
        self.pending = {}
        self.events = []  # (monotonic time, vendorName, eventType, eventData)
        self.reader = None

    async def identify(self):
        hello = json.loads(await asyncio.wait_for(self.ws.recv(), REQUEST_TIMEOUT_S))
        if hello.get("op") != 0:
            raise Failure(f"expected Hello (op 0), got {hello}")
        if hello["d"].get("authentication"):
            raise Failure("obs-websocket wants authentication; the test config was not used")
        await self.ws.send(
            json.dumps({"op": 1, "d": {"rpcVersion": 1, "eventSubscriptions": SUBSCRIBE_VENDORS}})
        )
        identified = json.loads(await asyncio.wait_for(self.ws.recv(), REQUEST_TIMEOUT_S))
        if identified.get("op") != 2:
            raise Failure(f"expected Identified (op 2), got {identified}")
        self.reader = asyncio.ensure_future(self._read())

    async def _read(self):
        async for raw in self.ws:
            now = time.monotonic()
            msg = json.loads(raw)
            op, d = msg.get("op"), msg.get("d", {})
            if op == 7:
                fut = self.pending.pop(d.get("requestId"), None)
                if fut and not fut.done():
                    fut.set_result(d)
            elif op == 5 and d.get("eventType") == "VendorEvent":
                ev = d.get("eventData", {})
                self.events.append((now, ev.get("vendorName"), ev.get("eventType"), ev.get("eventData")))

    async def request(self, request_type, data=None):
        request_id = uuid.uuid4().hex
        fut = asyncio.get_event_loop().create_future()
        self.pending[request_id] = fut
        await self.ws.send(
            json.dumps(
                {"op": 6, "d": {"requestType": request_type, "requestId": request_id, "requestData": data or {}}}
            )
        )
        d = await asyncio.wait_for(fut, REQUEST_TIMEOUT_S)
        status = d["requestStatus"]
        if status.get("code") == 207:
            raise NotReady(f"{request_type}: OBS is not ready yet")
        if not status.get("result"):
            raise Failure(f"{request_type} failed: code {status.get('code')}: {status.get('comment')}")
        return d.get("responseData") or {}

    async def close(self):
        if self.reader:
            self.reader.cancel()
        await self.ws.close()


# --- Checks ------------------------------------------------------------------


def check_node(path, node, seen, nodes):
    """One SourceStats node and, recursively, its children."""
    where = f"SourceStats {path}"
    category = node.get("category")
    if category not in CATEGORIES:
        raise Failure(f"{where}: category {category!r}")
    is_input = category == "source"
    is_async = bool(node.get("async"))
    required = dict(NODE_ALWAYS)
    required.update(NODE_UUID)
    required.update(NODE_PERCENT)
    if is_input:
        required.update(NODE_INPUT)
    if is_async:
        required.update(NODE_ASYNC)
    check_fields(where, node, required)
    if node["filter"] != (category == "filter"):
        raise Failure(f"{where}: filter={node['filter']} but category {category}")
    if node["filter"] and is_async:
        raise Failure(f"{where}: a filter is never async")
    if node["childCount"] != len(node["children"]):
        raise Failure(f"{where}: childCount {node['childCount']} but {len(node['children'])} children")
    seen.setdefault(category + (" (async)" if is_async else ""), set()).update(node)
    nodes.append(node)
    for child in node["children"]:
        check_node(f"{path} > {child.get('name')!r}", child, seen, nodes)


def check_source_stats(data, seen):
    check_fields("SourceStats", data, SOURCE_PAYLOAD)
    seen.setdefault("payload", set()).update(data)
    nodes = []
    for root in data["sources"]:
        if root.get("category") != "scene":
            raise Failure(f"SourceStats root {root.get('name')!r} is a {root.get('category')}, not a scene")
        check_node(repr(root.get("name")), root, seen, nodes)
    return nodes


def check_encoder(where, enc, video):
    required = {"id": STR, "codec": STR}
    optional = {"bitrate": INT}
    if video:
        required.update({"width": INT, "height": INT})
    check_fields(where, enc, required, optional)


def check_output_stats(data, seen):
    check_fields("OutputStats", data, OUTPUT_PAYLOAD)
    seen.setdefault("payload", set()).update(data)
    s = data["streaming"]
    handle = len(s) > 1
    if handle:
        check_fields(
            "OutputStats.streaming", s, {**STREAMING_ALWAYS, **STREAMING_HANDLE},
            {**STREAMING_VIDEO, **STREAMING_ENCODERS},
        )
        if any(k in s for k in STREAMING_VIDEO) and not all(k in s for k in STREAMING_VIDEO):
            raise Failure(f"OutputStats.streaming: only part of the encode fields: {sorted(s)}")
        if "videoEncoder" in s:
            check_encoder("OutputStats.streaming.videoEncoder", s["videoEncoder"], True)
        if "audioEncoder" in s:
            check_encoder("OutputStats.streaming.audioEncoder", s["audioEncoder"], False)
    else:
        check_fields("OutputStats.streaming", s, STREAMING_ALWAYS)
    seen.setdefault("streaming", set()).update(s)
    check_fields("OutputStats.recording", data["recording"], RECORDING_ALWAYS, RECORDING_OPTIONAL)
    seen.setdefault("recording", set()).update(data["recording"])
    check_fields("OutputStats.render", data["render"], RENDER_ALWAYS)
    seen.setdefault("render", set()).update(data["render"])
    check_fields("OutputStats.system", data["system"], SYSTEM_ALWAYS)
    seen.setdefault("system", set()).update(data["system"])
    session = data["session"]
    if session.get("studioMode"):
        check_fields("OutputStats.session", session, {**SESSION_ALWAYS, **SESSION_NAMES, **SESSION_PREVIEW})
    else:
        check_fields("OutputStats.session", session, {**SESSION_ALWAYS, **SESSION_NAMES})
    seen.setdefault("session", set()).update(session)
    return handle


def find_child(node, name, category):
    for child in node["children"]:
        if child.get("name") == name and child.get("category") == category:
            return child
    raise Failure(
        f"SourceStats: {node.get('name')!r} has no {category} child {name!r} "
        f"(children: {[(c.get('name'), c.get('category')) for c in node['children']]})"
    )


async def wait_ready(client, deadline):
    while True:
        try:
            return await client.request("GetVersion")
        except NotReady:
            if time.monotonic() > deadline:
                raise
            await asyncio.sleep(0.5)


async def build_scene(client):
    scene_info = await client.request("GetCurrentProgramScene")
    scene = scene_info.get("sceneName") or scene_info.get("currentProgramSceneName")
    check(bool(scene), f"current program scene is {scene!r}")
    await client.request(
        "CreateInput",
        {
            "sceneName": scene, "inputName": COLOR_NAME, "inputKind": "color_source_v3",
            "inputSettings": {"width": 320, "height": 180}, "sceneItemEnabled": True,
        },
    )
    await client.request(
        "CreateSourceFilter",
        {"sourceName": COLOR_NAME, "filterName": FILTER_NAME, "filterKind": "color_filter_v2", "filterSettings": {}},
    )
    await client.request(
        "CreateInput",
        {
            "sceneName": scene, "inputName": MEDIA_NAME, "inputKind": "ffmpeg_source",
            "inputSettings": {}, "sceneItemEnabled": True,
        },
    )
    log(f"scene {scene!r}: {COLOR_NAME} (color_source_v3) with filter {FILTER_NAME} (color_filter_v2), "
        f"{MEDIA_NAME} (ffmpeg_source)")
    return scene


def check_timing(events, seconds):
    types = [e[2] for e in events]
    # The collection can start between the two events of a tick.
    while types and types[0] != "SourceStats":
        types.pop(0)
        events = events[1:]
    for i, t in enumerate(types):
        want = "SourceStats" if i % 2 == 0 else "OutputStats"
        if t != want:
            raise Failure(f"event {i} is {t}, expected {want} (order: {types})")
    check(True, f"{len(types)} events, alternating SourceStats then OutputStats")
    for kind in ("SourceStats", "OutputStats"):
        times = [e[0] for e in events if e[2] == kind]
        n = len(times)
        if n < 3:
            raise Failure(f"only {n} {kind} events in {seconds} s")
        gaps = [b - a for a, b in zip(times, times[1:])]
        mean = statistics.mean(gaps)
        check(
            0.85 <= mean <= 1.2 and seconds * 0.7 <= n <= seconds * 1.2 + 1,
            f"{kind}: {n} events in {seconds} s, mean gap {mean:.3f} s "
            f"(min {min(gaps):.3f}, max {max(gaps):.3f})",
        )
    # OutputStats follows its SourceStats at once (same UI job).
    pairs = [(events[i][0], events[i + 1][0]) for i in range(0, len(events) - 1, 2)]
    worst = max(b - a for a, b in pairs)
    check(worst < 0.25, f"OutputStats within {worst * 1000:.1f} ms of its SourceStats")


async def check_events(client, args):
    """The SWIRL-236 checks: events, fields, nesting, studio mode."""
    scene = await build_scene(client)

    # Let the new sources show up and the profiler collect a frame.
    await asyncio.sleep(2)
    client.events.clear()
    log(f"collecting vendor events for {args.seconds} s")
    await asyncio.sleep(args.seconds)
    events = list(client.events)

    vendors = sorted({e[1] for e in events})
    check(vendors == [VENDOR], f"vendor names {vendors}")
    kinds = sorted({e[2] for e in events})
    check(kinds == ["OutputStats", "SourceStats"], f"event types {kinds}")
    check_timing(events, args.seconds)

    seen_source, seen_output = {}, {}
    handle = False
    last_nodes = None
    for _, _, kind, data in events:
        if kind == "SourceStats":
            last_nodes = check_source_stats(data, seen_source)
        else:
            handle = check_output_stats(data, seen_output) or handle
    check(True, "every event has the old plugin's fields and JSON types, no others")
    log(f"streaming output handle: {'yes' if handle else 'no'} (not streaming)")

    # Nesting in the last SourceStats: scene > scene item > its filter.
    last = next(e[3] for e in reversed(events) if e[2] == "SourceStats")
    root = next((r for r in last["sources"] if r.get("name") == scene), None)
    check(root is not None, f"SourceStats has the scene {scene!r} as a root")
    color = find_child(root, COLOR_NAME, "source")
    # kindId is the unversioned id (obs_source_get_unversioned_id), as in the old plugin.
    check(color["kindId"] == "color_source" and color["enabled"] is True and not color["async"],
          f"{COLOR_NAME} is a scene item of {scene!r} (kindId {color['kindId']}, enabled, not async)")
    filt = find_child(color, FILTER_NAME, "filter")
    check(filt["filter"] is True and filt["enabled"] is True and "kindId" not in filt,
          f"{FILTER_NAME} is a filter child of {COLOR_NAME}")
    check(color["childCount"] == 1 and filt["childCount"] == 0, "child counts 1 (color) and 0 (filter)")
    media = find_child(root, MEDIA_NAME, "source")
    check(media["async"] is True and "asyncInputFps" in media, f"{MEDIA_NAME} is async with the async fields")
    rendered = [n for n in last_nodes if n["renderTotal"] > 0 or n["tickAvg"] > 0]
    check(len(rendered) > 0, f"the source profiler measures: {len(rendered)} nodes with time > 0")
    check(last["frameTime"] > 0, f"frameTime {last['frameTime']:.3f} ms")

    # Studio mode: previewScene shows up.
    await client.request("SetStudioModeEnabled", {"studioModeEnabled": True})
    try:
        t_end = time.monotonic() + 5
        found = None
        while time.monotonic() < t_end and not found:
            await asyncio.sleep(0.5)
            for _, _, kind, data in client.events:
                if kind == "OutputStats" and data["session"].get("studioMode"):
                    check_output_stats(data, seen_output)
                    found = data["session"]
        check(found is not None and "previewScene" in found,
              f"studio mode: session {found}")
    finally:
        await client.request("SetStudioModeEnabled", {"studioModeEnabled": False})

    for group in sorted(seen_source):
        log(f"SourceStats fields ({group}): {', '.join(sorted(seen_source[group]))}")
    for group in ("payload", "streaming", "recording", "render", "system", "session"):
        log(f"OutputStats fields ({group}): {', '.join(sorted(seen_output.get(group, ())))}")


# --- Settings (SWIRL-237) ------------------------------------------------------

STATUS_FIELDS = {"enabled": BOOL, "gpuProfiling": BOOL, "intervalMs": INT, "version": STR}
SET_FIELDS = {"enabled": BOOL, "gpuProfiling": BOOL}
# A job queued just before SetEnabled {enabled: false} may still send.
QUIET_GRACE_S = 1.5
QUIET_S = 3


class Settings:
    def __init__(self, config_dir):
        self.new = os.path.join(config_dir, "plugin_config", "streamwizard-live", "stats.json")

    def read(self):
        """stats.json as a dict: exactly enabled and gpuProfiling, bools."""
        if not os.path.isfile(self.new):
            raise Failure(f"no {self.new}")
        with open(self.new, encoding="utf-8") as f:
            data = json.load(f)
        check_fields(self.new, data, SET_FIELDS)
        return data


def pass_case(args, case, text):
    line = f"[stats-test] case {case}: PASS - {text}"
    print(line, flush=True)
    if args.cases:
        with open(args.cases, "a", encoding="utf-8") as f:
            f.write(line + "\n")


async def vendor_request(client, request_type, data=None):
    """CallVendorRequest on our vendor; fails when it is not answered."""
    d = await client.request(
        "CallVendorRequest", {"vendorName": VENDOR, "requestType": request_type, "requestData": data or {}}
    )
    if d.get("vendorName") != VENDOR or d.get("requestType") != request_type:
        raise Failure(f"CallVendorRequest {request_type}: unexpected answer {d}")
    return d.get("responseData") or {}


async def get_status(client, enabled, gpu):
    st = await vendor_request(client, "GetStatus")
    check_fields("GetStatus", st, STATUS_FIELDS)
    check(st["enabled"] is enabled and st["gpuProfiling"] is gpu and st["intervalMs"] == 1000 and st["version"],
          f"GetStatus {st}")
    return st


async def set_enabled(client, data, enabled, gpu):
    res = await vendor_request(client, "SetEnabled", data)
    check_fields(f"SetEnabled {data}", res, SET_FIELDS)
    check(res == {"enabled": enabled, "gpuProfiling": gpu}, f"SetEnabled {data} -> {res}")
    return res


async def quiet(client, what):
    """No vendor event for QUIET_S seconds (after QUIET_GRACE_S)."""
    await asyncio.sleep(QUIET_GRACE_S)
    client.events.clear()
    await asyncio.sleep(QUIET_S)
    got = [(e[1], e[2]) for e in client.events]
    check(not got, f"{what}: no vendor events for {QUIET_S} s (got {len(got)})")


def all_nodes(data):
    out = []
    stack = list(data.get("sources", []))
    while stack:
        n = stack.pop()
        out.append(n)
        stack.extend(n.get("children", []))
    return out


async def wait_events_back(client, what, timeout=8):
    """SourceStats with profiler numbers (time > 0) and OutputStats again."""
    client.events.clear()
    t_end = time.monotonic() + timeout
    while time.monotonic() < t_end:
        await asyncio.sleep(0.5)
        kinds = {e[2] for e in client.events}
        measured = [
            n for e in client.events if e[2] == "SourceStats"
            for n in all_nodes(e[3]) if n.get("renderTotal", 0) > 0 or n.get("tickAvg", 0) > 0
        ]
        if "OutputStats" in kinds and measured:
            check(True, f"{what}: events back, SourceStats with {len(measured)} measured nodes")
            return
    raise Failure(f"{what}: no SourceStats with numbers and OutputStats within {timeout} s "
                  f"(got {[e[2] for e in client.events]})")


async def cases_abc(client, args):
    settings = Settings(args.config_dir)

    # a. No file: the defaults; starting writes no file.
    await get_status(client, True, False)
    check(not os.path.exists(settings.new), f"no {settings.new} before any SetEnabled")
    pass_case(args, "a", "no settings file: GetStatus enabled true, gpuProfiling false, intervalMs 1000 (int), "
                         "version (string); events flow")

    # b. Off: no events, saved; on again: events with numbers.
    await set_enabled(client, {"enabled": False}, False, False)
    await quiet(client, "SetEnabled {enabled: false}")
    saved = settings.read()
    check(saved == {"enabled": False, "gpuProfiling": False}, f"stats.json {saved}")
    await get_status(client, False, False)
    await set_enabled(client, {"enabled": True}, True, False)
    await wait_events_back(client, "SetEnabled {enabled: true}")
    saved = settings.read()
    check(saved == {"enabled": True, "gpuProfiling": False}, f"stats.json {saved}")
    pass_case(args, "b", "SetEnabled off: answer false, no events for 3 s, stats.json with both keys, GetStatus "
                         "false; on again: SourceStats with numbers")

    # c. gpuProfiling alone keeps enabled (on and off) and is saved; {} does nothing.
    await set_enabled(client, {"gpuProfiling": True}, True, True)
    saved = settings.read()
    check(saved == {"enabled": True, "gpuProfiling": True}, f"stats.json {saved}")
    await get_status(client, True, True)
    before = os.stat(settings.new)
    with open(settings.new, "rb") as f:
        before_bytes = f.read()
    await asyncio.sleep(0.2)
    await set_enabled(client, {}, True, True)
    await asyncio.sleep(0.5)
    after = os.stat(settings.new)
    with open(settings.new, "rb") as f:
        after_bytes = f.read()
    # A save replaces the file (temporary file and rename): a new inode.
    check(after_bytes == before_bytes and after.st_ino == before.st_ino and after.st_mtime_ns == before.st_mtime_ns,
          "SetEnabled {} saved nothing (same bytes, inode and mtime)")
    await get_status(client, True, True)
    await set_enabled(client, {"enabled": False}, False, True)
    await set_enabled(client, {"gpuProfiling": False}, False, False)
    saved = settings.read()
    check(saved == {"enabled": False, "gpuProfiling": False}, f"stats.json {saved}")
    await quiet(client, "enabled false after gpuProfiling alone")
    pass_case(args, "c", "SetEnabled {gpuProfiling} alone keeps enabled (true and false) and is saved; "
                         "SetEnabled {} changes and saves nothing and answers")


async def mode_off(client, args):
    gpu = args.expect_gpu == "true"
    client.events.clear()
    await get_status(client, False, gpu)
    await asyncio.sleep(QUIET_S + 1)
    got = [e[2] for e in client.events]
    check(not got, f"case {args.case}: no vendor events while stats are off (got {len(got)})")
    await set_enabled(client, {}, False, gpu)
    await get_status(client, False, gpu)
    if args.then_enable:
        await set_enabled(client, {"enabled": True}, True, gpu)
        await wait_events_back(client, f"case {args.case}: SetEnabled {{enabled: true}}")
        saved = Settings(args.config_dir).read()
        check(saved == {"enabled": True, "gpuProfiling": gpu}, f"stats.json written: {saved}")
        # Back to the cheap state before OBS stops (gpuProfiling off).
        await set_enabled(client, {"gpuProfiling": False}, True, False)


async def mode_on(client, args):
    await get_status(client, True, False)
    await wait_events_back(client, f"case {args.case}: stats on from the start")


async def mode_old(client, args):
    st = await get_status(client, True, False)
    check(st["version"] == args.expect_version,
          f"case {args.case}: GetStatus answered by the old plugin (version {st['version']})")
    await asyncio.sleep(2)
    client.events.clear()
    log(f"collecting vendor events for {args.seconds} s")
    await asyncio.sleep(args.seconds)
    events = list(client.events)
    vendors = sorted({e[1] for e in events})
    check(vendors == [VENDOR], f"vendor names {vendors}")
    # One sender: alternating, about one of each per second (two senders
    # would double the rate).
    check_timing(events, args.seconds)
    n_source = sum(1 for e in events if e[2] == "SourceStats")
    n_output = sum(1 for e in events if e[2] == "OutputStats")
    check(abs(n_source - n_output) <= 1, f"{n_source} SourceStats and {n_output} OutputStats")


async def run(args):
    deadline = time.monotonic() + args.timeout
    ws = await connect(args.url, deadline, args.obs_pid)
    client = Client(ws)
    try:
        await client.identify()
        version = await wait_ready(client, deadline)
        log(
            "OBS {} / obs-websocket {} / {}".format(
                version.get("obsVersion"), version.get("obsWebSocketVersion"), version.get("platformDescription")
            )
        )
        if args.mode == "main":
            await check_events(client, args)
            await cases_abc(client, args)
        elif args.mode == "off":
            await mode_off(client, args)
        elif args.mode == "on":
            await mode_on(client, args)
        else:
            await mode_old(client, args)
    finally:
        await client.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="ws://127.0.0.1:4455")
    parser.add_argument("--timeout", type=float, default=120, help="seconds to wait for OBS")
    parser.add_argument("--seconds", type=float, default=10, help="how long to collect events")
    parser.add_argument("--obs-pid", type=int, default=None, help="fail early if OBS exits")
    parser.add_argument("--config-dir", default=os.path.expanduser("~/.config/obs-studio"))
    parser.add_argument("--mode", choices=("main", "off", "on", "old"), default="main")
    parser.add_argument("--case", default="", help="case name for the log")
    parser.add_argument("--expect-gpu", choices=("true", "false"), default="false")
    parser.add_argument("--then-enable", action="store_true")
    parser.add_argument("--expect-version", default="")
    parser.add_argument("--cases", default=None, help="file to append the passed cases to")
    args = parser.parse_args()
    if args.mode == "old" and not args.expect_version:
        parser.error("--mode old needs --expect-version")
    try:
        asyncio.run(run(args))
    except Failure as e:
        print(f"[stats-test] FAIL: {e}", file=sys.stderr, flush=True)
        return 1
    except Exception as e:  # noqa: BLE001 - any error fails the test
        print(f"[stats-test] FAIL: unexpected {e!r}", file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
