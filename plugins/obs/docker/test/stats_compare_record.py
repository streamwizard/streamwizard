#!/usr/bin/env python3
"""Recorder for the side-by-side stats comparison (SWIRL-238).

Run by stats-compare-run.sh inside the compare image (the test image plus
ffmpeg), against a headless OBS with obs-websocket on 127.0.0.1:4455
without auth:

  --mode setup       builds the scene collection and the profile through
                     obs-websocket (see build_collection), once, before
                     run OLD; OBS saves both when it quits.
  --mode make-group  with OBS stopped: turns the scene item GROUPED in MAIN
                     into a group (obs-websocket cannot create groups), by
                     editing the saved scene collection JSON.
  --mode record      records every vendor event for --seconds to
                     <out>/events.jsonl and follows the action script
                     (ACTIONS) at the same offsets in every run; writes
                     <out>/meta.json (action times, GetStatus at start and
                     end, OBS version).

The comparison itself is stats_compare.py (runs without Docker).
"""

import argparse
import asyncio
import copy
import glob
import json
import os
import sys
import time
import uuid

from load_test import Failure, connect
from stats_test import VENDOR, Client, vendor_request, wait_ready


def log(msg):
    print(f"[stats-compare] {msg}", flush=True)


def check(condition, message):
    if not condition:
        raise Failure(message)
    log(f"ok: {message}")

MAIN = "cmp-main"
SECOND = "cmp-second"
COLOR = "cmp-color"
FILTER_ON = "cmp-color-filter"
FILTER_OFF = "cmp-color-filter-off"
MEDIA = "cmp-media"
GROUP = "cmp-group"
GROUPED = "cmp-group-color"
SECOND_COLOR = "cmp-second-color"
HIDDEN = "cmp-hidden"

# Small canvas and bit rate: x264 holds real time on a loaded machine.
CANVAS = (640, 360)
FPS = 30
STREAM_SERVER = "rtmp://127.0.0.1:1935/live"
# A fixed dummy (the sink is ffmpeg on the container's loopback); no secret.
STREAM_KEY = "swirl238-dummy"
RECORD_DIR = os.path.expanduser("~/rec")

# The action script: (fraction of --seconds, action). The phase after an
# action is named after it; before the first one the phase is "idle".
ACTIONS = [
    (0.10, "stream-start"),
    (0.30, "record-start"),
    (0.45, "record-stop"),
    (0.55, "studio-on"),
    (0.70, "studio-off"),
    (0.85, "stream-stop"),
]
# Time after OBS is ready before the recording starts (the profiler fills).
WARMUP_S = 4


async def setup(client):
    """The scene collection and profile both runs load."""
    # The profile first: the canvas and the outputs.
    await client.request(
        "SetVideoSettings",
        {
            "baseWidth": CANVAS[0], "baseHeight": CANVAS[1],
            "outputWidth": CANVAS[0], "outputHeight": CANVAS[1],
            "fpsNumerator": FPS, "fpsDenominator": 1,
        },
    )
    os.makedirs(RECORD_DIR, exist_ok=True)
    params = [
        ("Output", "Mode", "Simple"),
        ("SimpleOutput", "StreamEncoder", "x264"),
        ("SimpleOutput", "Preset", "ultrafast"),
        # A keyframe every second: a recording that shares the stream's
        # encoder writes nothing before its first keyframe (x264's default
        # GOP is 250 frames, 8 s here), so recording.totalBytes would
        # depend on where the GOP happens to be. Simple output applies
        # x264Settings only with UseAdvanced.
        ("SimpleOutput", "UseAdvanced", "true"),
        ("SimpleOutput", "x264Settings", f"keyint={FPS} min-keyint={FPS}"),
        ("SimpleOutput", "VBitrate", "600"),
        ("SimpleOutput", "ABitrate", "64"),
        ("SimpleOutput", "RecQuality", "Stream"),
        ("SimpleOutput", "RecFormat2", "mkv"),
        ("SimpleOutput", "FilePath", RECORD_DIR),
    ]
    for cat, name, value in params:
        await client.request(
            "SetProfileParameter", {"parameterCategory": cat, "parameterName": name, "parameterValue": value}
        )
    await client.request(
        "SetStreamServiceSettings",
        {"streamServiceType": "rtmp_custom",
         "streamServiceSettings": {"server": STREAM_SERVER, "key": STREAM_KEY, "use_auth": False}},
    )
    log(f"profile: canvas {CANVAS[0]}x{CANVAS[1]} @ {FPS}, simple output x264 ultrafast 600 kbps, "
        f"aac 64 kbps, recording same as stream (mkv in {RECORD_DIR}), stream {STREAM_SERVER}")

    # The scenes.
    current = await client.request("GetCurrentProgramScene")
    first = current.get("sceneName") or current.get("currentProgramSceneName")
    await client.request("SetSceneName", {"sceneName": first, "newSceneName": MAIN})
    await client.request("CreateScene", {"sceneName": SECOND})

    async def add_input(scene, name, kind, settings, enabled=True):
        await client.request(
            "CreateInput",
            {"sceneName": scene, "inputName": name, "inputKind": kind,
             "inputSettings": settings, "sceneItemEnabled": enabled},
        )

    await add_input(MAIN, COLOR, "color_source_v3", {"width": 320, "height": 180, "color": 0xFF3060C0})
    await client.request(
        "CreateSourceFilter",
        {"sourceName": COLOR, "filterName": FILTER_ON, "filterKind": "color_filter_v2", "filterSettings": {}},
    )
    await client.request(
        "CreateSourceFilter",
        {"sourceName": COLOR, "filterName": FILTER_OFF, "filterKind": "color_filter_v2",
         "filterSettings": {"gamma": 0.5}},
    )
    await client.request(
        "SetSourceFilterEnabled", {"sourceName": COLOR, "filterName": FILTER_OFF, "filterEnabled": False}
    )
    await add_input(MAIN, MEDIA, "ffmpeg_source", {})
    # Becomes the group's item (make-group).
    await add_input(MAIN, GROUPED, "color_source_v3", {"width": 160, "height": 90, "color": 0xFF20A040})
    await add_input(SECOND, SECOND_COLOR, "color_source_v3", {"width": 200, "height": 100, "color": 0xFFC04020})
    await add_input(SECOND, HIDDEN, "color_source_v3", {"width": 120, "height": 60, "color": 0xFF808080},
                    enabled=False)
    # One scene nested in the other.
    await client.request("CreateSceneItem", {"sceneName": MAIN, "sourceName": SECOND, "sceneItemEnabled": True})
    await client.request("SetCurrentProgramScene", {"sceneName": MAIN})

    items = await client.request("GetSceneItemList", {"sceneName": MAIN})
    names = [i["sourceName"] for i in items.get("sceneItems", [])]
    check(sorted(names) == sorted([COLOR, MEDIA, GROUPED, SECOND]), f"{MAIN} items {names}")
    items = await client.request("GetSceneItemList", {"sceneName": SECOND})
    state = {i["sourceName"]: i["sceneItemEnabled"] for i in items.get("sceneItems", [])}
    check(state == {SECOND_COLOR: True, HIDDEN: False}, f"{SECOND} items {state}")
    filters = await client.request("GetSourceFilterList", {"sourceName": COLOR})
    fstate = {f["filterName"]: f["filterEnabled"] for f in filters.get("filters", [])}
    check(fstate == {FILTER_ON: True, FILTER_OFF: False}, f"{COLOR} filters {fstate}")
    coll = await client.request("GetSceneCollectionList")
    log(f"scene collection {coll.get('currentSceneCollectionName')!r} built")


def collection_file(config_dir):
    """The saved scene collection that has MAIN (one collection only)."""
    found = []
    for path in sorted(glob.glob(os.path.join(config_dir, "basic", "scenes", "*.json"))):
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            continue
        if any(s.get("name") == MAIN for s in data.get("sources", [])):
            found.append((path, data))
    if len(found) != 1:
        raise Failure(f"expected one saved scene collection with {MAIN!r}, found {[p for p, _ in found]}")
    return found[0]


def make_group(config_dir):
    """MAIN's item GROUPED goes into a new group GROUP, an item of MAIN.

    The format is libobs's (obs-scene.c scene_save / scene_load_item) and
    the frontend's ("groups" next to "sources", OBSBasic::Save / Load): a
    group is a scene source with id "group" whose settings.items hold its
    items; the parent scene has an item that names it by source_uuid."""
    path, coll = collection_file(config_dir)
    sources = coll["sources"]
    main = next(s for s in sources if s.get("name") == MAIN and s.get("id") == "scene")
    settings = main["settings"]
    items = settings["items"]
    idx = next((i for i, it in enumerate(items) if it.get("name") == GROUPED), None)
    if idx is None:
        raise Failure(f"{MAIN} has no item {GROUPED!r} in {path}")
    if any(g.get("name") == GROUP for g in coll.get("groups", [])):
        raise Failure(f"{path} already has a group {GROUP!r}")
    grouped = items.pop(idx)

    group_uuid = str(uuid.uuid4())
    inner = copy.deepcopy(grouped)
    inner["id"] = 1
    group = copy.deepcopy(main)
    group.update({
        "id": "group", "versioned_id": "group", "name": GROUP, "uuid": group_uuid,
        "filters": [], "hotkeys": {},
        "settings": {"items": [inner], "id_counter": 1, "custom_size": False},
    })
    item = copy.deepcopy(grouped)
    counter = int(settings.get("id_counter", len(items) + 1)) + 1
    settings["id_counter"] = counter
    item.update({"name": GROUP, "source_uuid": group_uuid, "id": counter, "group_item_backup": False})
    items.append(item)
    coll.setdefault("groups", []).append(group)

    tmp = path + ".swirl-tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(coll, f, indent=4)
    os.replace(tmp, path)
    log(f"make-group: {GROUPED!r} moved into group {GROUP!r} (uuid {group_uuid}) in {path}")


async def record(client, args):
    out = args.out
    os.makedirs(out, exist_ok=True)
    version = await wait_ready(client, time.monotonic() + args.timeout)
    status_start = await vendor_request(client, "GetStatus")
    log(f"OBS {version.get('obsVersion')}, GetStatus {status_start}")
    await asyncio.sleep(WARMUP_S)

    client.events.clear()
    t0 = time.monotonic()
    wall0 = time.time()
    done = []

    async def at(offset):
        delay = t0 + offset - time.monotonic()
        if delay > 0:
            await asyncio.sleep(delay)

    for frac, action in ACTIONS:
        await at(frac * args.seconds)
        t_req = time.monotonic() - t0
        if action == "stream-start":
            await client.request("StartStream")
        elif action == "stream-stop":
            await client.request("StopStream")
        elif action == "record-start":
            await client.request("StartRecord")
        elif action == "record-stop":
            await client.request("StopRecord")
        elif action == "studio-on":
            await client.request("SetStudioModeEnabled", {"studioModeEnabled": True})
            await client.request("SetCurrentPreviewScene", {"sceneName": SECOND})
        elif action == "studio-off":
            await client.request("SetStudioModeEnabled", {"studioModeEnabled": False})
        done.append({"action": action, "t": round(t_req, 4), "planned": round(frac * args.seconds, 4)})
        log(f"t={t_req:6.2f} s: {action}")
    await at(args.seconds)
    events = list(client.events)
    status_end = await vendor_request(client, "GetStatus")

    path = os.path.join(out, "events.jsonl")
    with open(path, "w", encoding="utf-8") as f:
        for mono, vendor, kind, data in events:
            f.write(json.dumps({"t": round(mono - t0, 4), "vendor": vendor, "type": kind, "data": data}) + "\n")
    meta = {
        "label": args.label,
        "seconds": args.seconds,
        "warmupS": WARMUP_S,
        "startedWall": wall0,
        "obsVersion": version.get("obsVersion"),
        "obsWebSocketVersion": version.get("obsWebSocketVersion"),
        "actions": done,
        "getStatusStart": status_start,
        "getStatusEnd": status_end,
    }
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    kinds = {}
    for e in events:
        kinds[e[2]] = kinds.get(e[2], 0) + 1
    vendors = sorted({e[1] for e in events})
    check(vendors == [VENDOR], f"vendor names {vendors}")
    log(f"recorded {len(events)} vendor events {kinds} in {args.seconds} s to {path}")


async def run(args):
    deadline = time.monotonic() + args.timeout
    ws = await connect(args.url, deadline, args.obs_pid)
    client = Client(ws)
    try:
        await client.identify()
        await wait_ready(client, deadline)
        if args.mode == "setup":
            await setup(client)
        else:
            await record(client, args)
    finally:
        await client.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--mode", choices=("setup", "make-group", "record"), required=True)
    parser.add_argument("--url", default="ws://127.0.0.1:4455")
    parser.add_argument("--timeout", type=float, default=120, help="seconds to wait for OBS")
    parser.add_argument("--obs-pid", type=int, default=None)
    parser.add_argument("--config-dir", default=os.path.expanduser("~/.config/obs-studio"))
    parser.add_argument("--seconds", type=float, default=60)
    parser.add_argument("--out", default=None, help="record: the run's output directory")
    parser.add_argument("--label", default="", help="record: old or new")
    args = parser.parse_args()
    if args.mode == "record" and not args.out:
        parser.error("--mode record needs --out")
    try:
        if args.mode == "make-group":
            make_group(args.config_dir)
        else:
            asyncio.run(run(args))
    except Failure as e:
        print(f"[stats-compare] FAIL: {e}", file=sys.stderr, flush=True)
        return 1
    except Exception as e:  # noqa: BLE001 - any error fails the run
        print(f"[stats-compare] FAIL: unexpected {e!r}", file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
