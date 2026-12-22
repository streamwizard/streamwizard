#!/usr/bin/env python3
"""Rig OBS driver (SWIRL-215): obs-websocket commands for the A/V sync scene.

Runs inside the rig container (docker exec <name> rig <command>), or from
another container on the same private Docker network with SWIRL_RIG_WS_URL
(then `quit` and `logs` are not available: they need the container's
files). Reuses the obs-websocket client of the load test
(/opt/swirl-test/load_test.py: connect, request; python3-websockets from
Ubuntu); no other dependency.

Commands (chain several with a lone "+": `rig scene + wait-live + record 60`):

  ready [--timeout S]       wait until obs-websocket answers GetVersion
  scene [--left plugin|file:PATH] [--right srt|file:PATH] [--live-timeout S] [--srt-now]
        scene 'swl-avsync' as in the Windows A/V sync test: the left source
        on the LEFT half, audio on track 1 only; the right source on the
        RIGHT half, track 2 only; monitoring OFF on every input (set and
        checked, never turned on); recording tracks 1+2 MKV into the rec dir.
          plugin   StreamWizard source, output_key from SWIRL_RIG_OUTPUT_KEY
          srt      Media Source with the URL from SWIRL_RIG_SRT_URL (low
                   buffering, SWIRL_RIG_SRT_BUFFERING_MB, default 1)
          file:P   Media Source playing local file P in a loop (stand-in)
        With plugin + srt the SRT source is created only once the plugin
        source shows video (the ingest accepts the key only while the feed is
        live, and OBS logs the URL of every failed open), unless --srt-now.
  wait-live [--timeout S] [--no-audio]
        until both sources show video, every Media Source plays and both
        audio meters saw a peak above -40 dBFS
  record SECONDS [--json]   checks, StartRecord, wait, StopRecord; checks that
        a new MKV exists; prints `path=<path>` and the GetStats deltas
  stats [--json]            GetStats: render (lagged) and output (skipped)
        frames, average frame render time, CPU, memory
  logs [--tail N] [--out DIR]   the OBS log, keys redacted (to stdout, or
        redacted copies into DIR)
  gpu-info                  GL renderer (glxinfo -B, OBS log), /dev/dri,
        /dev/dxg
  quit [--timeout S]        stop a recording if one runs, stop OBS (SIGTERM),
        wait for it to exit

Secrets (SWIRL_RIG_SRT_URL, SWIRL_RIG_OUTPUT_KEY, SWIRL_RIG_WS_PASSWORD) come
from the environment only and are never printed: every line this driver
prints, and every OBS log line it shows or copies, has them and any
`streamid=` value replaced by <redacted>.

Exit status 0 on success, 1 on failure, 2 on bad usage.
"""

import argparse
import asyncio
import base64
import glob
import hashlib
import json
import math
import os
import re
import signal
import subprocess
import sys
import time

sys.path.insert(0, os.environ.get("SWIRL_RIG_CLIENT_DIR", "/opt/swirl-test"))
import load_test as obsws  # noqa: E402  (connect, request, recv_json, Failure)

Failure = obsws.Failure

PLUGIN_KIND = "streamwizard_source"
MEDIA_KIND = "ffmpeg_source"
SCENE = "swl-avsync"
LEFT_NAME = "swl-avsync-plugin"
RIGHT_NAME = "swl-avsync-srt"
MONITOR_NONE = "OBS_MONITORING_TYPE_NONE"
EVENT_INPUT_VOLUME_METERS = 1 << 16
PEAK_MIN = 0.01  # linear, -40 dBFS

RUN = "/tmp/swirl-rig"
CFG = os.path.expanduser("~/.config/obs-studio")
WIDTH = int(os.environ.get("SWIRL_RIG_WIDTH", "1920"))
HEIGHT = int(os.environ.get("SWIRL_RIG_HEIGHT", "1080"))
FPS = int(os.environ.get("SWIRL_RIG_FPS", "30"))
REC_DIR = os.environ.get("SWIRL_RIG_REC_DIR", "/rec")
WS_URL = os.environ.get(
    "SWIRL_RIG_WS_URL", "ws://127.0.0.1:{}".format(os.environ.get("SWIRL_RIG_WS_PORT", "4455"))
)

# --- redaction -------------------------------------------------------------------

_STREAMID = re.compile(r"(streamid=)[^&\s'\"]+", re.IGNORECASE)


def _secrets():
    out = []
    for name in ("SWIRL_RIG_SRT_URL", "SWIRL_RIG_OUTPUT_KEY", "SWIRL_RIG_WS_PASSWORD"):
        v = os.environ.get(name, "")
        if len(v) >= 4:
            out.append(v)
    m = _STREAMID.search(os.environ.get("SWIRL_RIG_SRT_URL", ""))
    if m:
        v = m.group(0)[len(m.group(1)):]
        if len(v) >= 4:
            out.append(v)
    # Longest first, so a URL goes before the key inside it.
    return sorted(set(out), key=len, reverse=True)


def redact(text):
    for s in _secrets():
        text = text.replace(s, "<redacted>")
    return _STREAMID.sub(r"\1<redacted>", text)


def say(msg):
    print(redact(f"[rig] {msg}"), flush=True)


def check(cond, msg):
    if not cond:
        raise Failure(msg)
    say(f"ok: {msg}")


# --- obs-websocket -----------------------------------------------------------------


class MeterSocket:
    """Wraps the websocket so load_test.request() can be reused unchanged:
    every message passes through, InputVolumeMeters events update `peaks`."""

    def __init__(self, ws):
        self.ws = ws
        self.peaks = {}

    async def send(self, data):
        await self.ws.send(data)

    async def recv(self):
        raw = await self.ws.recv()
        # Keys come sorted: "eventType" follows the (long) "eventData".
        if '"InputVolumeMeters"' in raw:
            try:
                msg = json.loads(raw)
                for inp in msg["d"]["eventData"]["inputs"]:
                    # Seen once (OBS 32.2): a peak of 3e29. Linear peaks
                    # above +20 dBFS are not audio: ignore them.
                    peak = max(
                        (ch[1] for ch in inp.get("inputLevelsMul", [])
                         if len(ch) >= 2 and isinstance(ch[1], (int, float)) and 0.0 <= ch[1] <= 10.0),
                        default=0.0,
                    )
                    name = inp.get("inputName")
                    if peak > self.peaks.get(name, 0.0):
                        self.peaks[name] = peak
            except (ValueError, KeyError, TypeError):
                pass
        return raw

    async def close(self):
        await self.ws.close()


def obs_pid():
    try:
        return int(open(os.path.join(RUN, "obs.pid")).read().strip())
    except (OSError, ValueError):
        return None


async def open_obs(timeout=60, events=0):
    deadline = time.monotonic() + timeout
    ws = await obsws.connect(WS_URL, deadline, obs_pid())
    hello = await obsws.recv_json(ws)
    if hello.get("op") != 0:
        raise Failure(f"expected Hello (op 0), got op {hello.get('op')}")
    ident = {"rpcVersion": 1, "eventSubscriptions": events}
    auth = hello["d"].get("authentication")
    if auth:
        pw = os.environ.get("SWIRL_RIG_WS_PASSWORD", "")
        if not pw:
            raise Failure("obs-websocket wants a password; SWIRL_RIG_WS_PASSWORD is not set")
        secret = base64.b64encode(hashlib.sha256((pw + auth["salt"]).encode()).digest()).decode()
        ident["authentication"] = base64.b64encode(
            hashlib.sha256((secret + auth["challenge"]).encode()).digest()
        ).decode()
    await ws.send(json.dumps({"op": 1, "d": ident}))
    identified = await obsws.recv_json(ws)
    if identified.get("op") != 2:
        raise Failure(f"expected Identified (op 2), got op {identified.get('op')}")
    return MeterSocket(ws)


async def req(ws, request_type, data=None, ready_wait_s=30):
    """load_test.request with a wait while OBS answers 207 (still starting)."""
    until = time.monotonic() + ready_wait_s
    while True:
        try:
            return await obsws.request(ws, request_type, data)
        except obsws.NotReady:
            if time.monotonic() > until:
                raise
            await asyncio.sleep(0.5)


async def try_req(ws, request_type, data=None):
    try:
        return await obsws.request(ws, request_type, data)
    except Failure:
        return None


def tracks(only):
    return {str(k): k == only for k in range(1, 7)}


async def assert_tracks(ws, name, only):
    got = (await req(ws, "GetInputAudioTracks", {"inputName": name})).get("inputAudioTracks", {})
    for k in range(1, 7):
        if bool(got.get(str(k))) != (k == only):
            raise Failure(f"'{name}' audio track {k} is {got.get(str(k))}, want {k == only}")
    say(f"ok: '{name}' audio on track {only} only")


async def assert_monitoring_off(ws):
    """Every input with audio must have monitoring NONE. Sets NONE on this
    test's inputs if they differ (never anything else); fails on others."""
    inputs = (await req(ws, "GetInputList")).get("inputs", [])
    n = 0
    for i in inputs:
        name = i.get("inputName")
        r = await try_req(ws, "GetInputAudioMonitorType", {"inputName": name})
        if r is None:
            continue
        if r.get("monitorType") != MONITOR_NONE:
            if name in (LEFT_NAME, RIGHT_NAME):
                await req(ws, "SetInputAudioMonitorType", {"inputName": name, "monitorType": MONITOR_NONE})
                r = await req(ws, "GetInputAudioMonitorType", {"inputName": name})
            if r.get("monitorType") != MONITOR_NONE:
                raise Failure(f"input '{name}' monitors audio ({r.get('monitorType')})")
        n += 1
    check(n >= 1, f"audio monitoring OFF ({MONITOR_NONE}) on all {n} audio input(s)")


async def profile_param(ws, cat, name):
    r = await req(ws, "GetProfileParameter", {"parameterCategory": cat, "parameterName": name})
    v = r.get("parameterValue")
    return str(v if v is not None else r.get("defaultParameterValue"))


async def set_profile_param(ws, cat, name, value):
    await req(ws, "SetProfileParameter", {"parameterCategory": cat, "parameterName": name, "parameterValue": value})
    got = await profile_param(ws, cat, name)
    if got != value:
        raise Failure(f"profile {cat}/{name} is '{got}', want '{value}'")


async def item_id(ws, name):
    return (await req(ws, "GetSceneItemId", {"sceneName": SCENE, "sourceName": name}))["sceneItemId"]


async def place(ws, name, x):
    await req(
        ws,
        "SetSceneItemTransform",
        {
            "sceneName": SCENE,
            "sceneItemId": await item_id(ws, name),
            "sceneItemTransform": {
                "positionX": x,
                "positionY": 0,
                "alignment": 5,
                "boundsType": "OBS_BOUNDS_STRETCH",
                "boundsAlignment": 0,
                "boundsWidth": WIDTH / 2,
                "boundsHeight": HEIGHT,
            },
        },
    )


async def source_size(ws, name):
    t = (
        await req(ws, "GetSceneItemTransform", {"sceneName": SCENE, "sceneItemId": await item_id(ws, name)})
    )["sceneItemTransform"]
    return int(t.get("sourceWidth") or 0), int(t.get("sourceHeight") or 0)


def media_settings_file(path):
    return {
        "is_local_file": True,
        "local_file": path,
        "looping": True,
        "restart_on_activate": False,
        "close_when_inactive": False,
        "clear_on_media_end": False,
        "hw_decode": False,
    }


def media_settings_srt(url):
    return {
        "is_local_file": False,
        "input": url,
        "input_format": "",
        "buffering_mb": int(os.environ.get("SWIRL_RIG_SRT_BUFFERING_MB", "1")),
        "reconnect_delay_sec": 1,
        "restart_on_activate": False,
        "close_when_inactive": False,
        "clear_on_media_end": False,
        "hw_decode": False,
        "log_changes": False,
    }


def parse_side(value, kind_word):
    if value == kind_word:
        return (kind_word, None)
    if value.startswith("file:") and len(value) > 5:
        return ("file", value[5:])
    raise SystemExit(f"rig: expected '{kind_word}' or 'file:PATH', got {value!r}")


async def add_source(ws, name, side, x, track):
    kind, path = side
    if kind == "plugin":
        key = os.environ.get("SWIRL_RIG_OUTPUT_KEY", "").strip()
        if not key:
            raise Failure("SWIRL_RIG_OUTPUT_KEY is not set (the plugin source's output key)")
        input_kind, settings, what = PLUGIN_KIND, {"output_key": key}, "StreamWizard source (output key from env)"
    elif kind == "srt":
        url = os.environ.get("SWIRL_RIG_SRT_URL", "").strip()
        if not url.startswith("srt://"):
            raise Failure("SWIRL_RIG_SRT_URL is not set or not an srt:// URL")
        input_kind, settings, what = MEDIA_KIND, media_settings_srt(url), "SRT Media Source (URL from env)"
    else:
        if not os.path.isfile(path):
            raise Failure(f"stand-in file {path} does not exist in the container")
        input_kind, settings, what = MEDIA_KIND, media_settings_file(path), f"Media Source looping {path}"
    await req(
        ws,
        "CreateInput",
        {
            "sceneName": SCENE,
            "inputName": name,
            "inputKind": input_kind,
            "inputSettings": settings,
            "sceneItemEnabled": True,
        },
    )
    settings = None
    await place(ws, name, x)
    await req(ws, "SetInputAudioMonitorType", {"inputName": name, "monitorType": MONITOR_NONE})
    await req(ws, "SetInputAudioTracks", {"inputName": name, "inputAudioTracks": tracks(track)})
    await req(ws, "SetInputMute", {"inputName": name, "inputMuted": False})
    await assert_tracks(ws, name, track)
    await assert_monitoring_off(ws)
    say(f"ok: '{name}': {what}, {'LEFT' if x == 0 else 'RIGHT'} half, track {track}")


async def cmd_ready(a):
    ws = await open_obs(a.timeout)
    try:
        v = await req(ws, "GetVersion", ready_wait_s=a.timeout)
        say(f"OBS {v.get('obsVersion')} / obs-websocket {v.get('obsWebSocketVersion')} / {v.get('platformDescription')}")
    finally:
        await ws.close()


async def cmd_scene(a):
    left = parse_side(a.left, "plugin")
    right = parse_side(a.right, "srt")
    ws = await open_obs()
    try:
        kinds = (await req(ws, "GetInputKindList", {"unversioned": True})).get("inputKinds", [])
        if "plugin" in (left[0], right[0]):
            check(PLUGIN_KIND in kinds, f"input kind {PLUGIN_KIND} is registered")
        check(MEDIA_KIND in kinds, f"input kind {MEDIA_KIND} is registered")
        check(not (await req(ws, "GetRecordStatus")).get("outputActive"), "not recording yet")

        v = await req(ws, "GetVideoSettings")
        want = dict(baseWidth=WIDTH, baseHeight=HEIGHT, outputWidth=WIDTH, outputHeight=HEIGHT, fpsNumerator=FPS, fpsDenominator=1)
        if any(v.get(k) != w for k, w in want.items()):
            await req(ws, "SetVideoSettings", want)
            v = await req(ws, "GetVideoSettings")
        check(all(v.get(k) == w for k, w in want.items()), f"canvas and output {WIDTH}x{HEIGHT} at {FPS} fps")

        # Mode and container are read at startup (the entrypoint wrote them).
        check(await profile_param(ws, "Output", "Mode") == "Advanced", "output mode Advanced")
        check(await profile_param(ws, "AdvOut", "RecType") == "Standard", "recording type Standard")
        check(await profile_param(ws, "AdvOut", "RecFormat2") == "mkv", "recording format MKV")
        check(await profile_param(ws, "AdvOut", "RecEncoder") == "obs_x264", "recording encoder x264")
        await set_profile_param(ws, "AdvOut", "RecTracks", "3")
        await set_profile_param(ws, "AdvOut", "RecFilePath", REC_DIR)
        say(f"ok: recording tracks 1+2 into {REC_DIR}")

        scenes = [s.get("sceneName") for s in (await req(ws, "GetSceneList")).get("scenes", [])]
        if SCENE in scenes:
            raise Failure(f"scene '{SCENE}' exists already (restart the container for a fresh config)")
        await req(ws, "CreateScene", {"sceneName": SCENE})
        await req(ws, "SetCurrentProgramScene", {"sceneName": SCENE})

        await add_source(ws, LEFT_NAME, left, 0, 1)

        if left[0] == "plugin" and right[0] == "srt" and not a.srt_now:
            say(f"waiting up to {a.live_timeout:.0f} s for the plugin source to show video")
            t0 = time.monotonic()
            while True:
                w, h = await source_size(ws, LEFT_NAME)
                if w > 0:
                    break
                if time.monotonic() - t0 > a.live_timeout:
                    raise Failure(f"the plugin source showed no video within {a.live_timeout:.0f} s (is the feed live?)")
                await asyncio.sleep(0.5)
            say(f"ok: plugin source shows video {w}x{h} after {time.monotonic() - t0:.1f} s")

        await add_source(ws, RIGHT_NAME, right, WIDTH // 2, 2)
    finally:
        await ws.close()


async def cmd_wait_live(a):
    ws = await open_obs(events=EVENT_INPUT_VOLUME_METERS)
    try:
        kinds = {i["inputName"]: i.get("unversionedInputKind") or i.get("inputKind") for i in (await req(ws, "GetInputList")).get("inputs", [])}
        for n in (LEFT_NAME, RIGHT_NAME):
            if n not in kinds:
                raise Failure(f"no input '{n}' (run `rig scene` first)")
        ws.peaks = {}
        t0 = time.monotonic()
        while True:
            state = {}
            for n in (LEFT_NAME, RIGHT_NAME):
                w, h = await source_size(ws, n)
                ms = None
                if kinds[n] == MEDIA_KIND:
                    ms = (await req(ws, "GetMediaInputStatus", {"inputName": n})).get("mediaState")
                state[n] = (w, h, ms, ws.peaks.get(n, 0.0))
            ok = all(
                w > 0 and ms in (None, "OBS_MEDIA_STATE_PLAYING") and (a.no_audio or p > PEAK_MIN)
                for (w, h, ms, p) in state.values()
            )
            if ok:
                break
            if time.monotonic() - t0 > a.timeout:
                raise Failure(
                    f"not live on both sources within {a.timeout:.0f} s: "
                    + "; ".join(f"{n} {w}x{h} {ms or ''} peak {p:.3f}" for n, (w, h, ms, p) in state.items())
                )
            await asyncio.sleep(0.5)
        parts = []
        for n, (w, h, ms, p) in state.items():
            db = "n/a" if p <= 0 else f"{20 * math.log10(p):.1f} dBFS"
            parts.append(f"{n} {w}x{h}{' playing' if ms else ''} peak {db}")
        say(f"ok: live on both after {time.monotonic() - t0:.1f} s: " + ", ".join(parts))
    finally:
        await ws.close()


STAT_KEYS = (
    "renderSkippedFrames",
    "renderTotalFrames",
    "outputSkippedFrames",
    "outputTotalFrames",
    "averageFrameRenderTime",
    "activeFps",
    "cpuUsage",
    "memoryUsage",
)


def stats_line(s):
    return (
        "render lagged {}/{}, output skipped {}/{}, {:.2f} fps, avg render {:.2f} ms, CPU {:.1f} %, mem {:.0f} MB".format(
            s.get("renderSkippedFrames"),
            s.get("renderTotalFrames"),
            s.get("outputSkippedFrames"),
            s.get("outputTotalFrames"),
            s.get("activeFps") or 0,
            s.get("averageFrameRenderTime") or 0,
            s.get("cpuUsage") or 0,
            s.get("memoryUsage") or 0,
        )
    )


async def cmd_stats(a):
    ws = await open_obs()
    try:
        s = await req(ws, "GetStats")
        if a.json:
            print(json.dumps({k: s.get(k) for k in STAT_KEYS}), flush=True)
        else:
            say("stats: " + stats_line(s))
    finally:
        await ws.close()


async def cmd_record(a):
    if a.seconds <= 0:
        raise SystemExit("rig: record needs a positive number of seconds")
    ws = await open_obs()
    try:
        await assert_monitoring_off(ws)
        names = [i["inputName"] for i in (await req(ws, "GetInputList")).get("inputs", [])]
        if LEFT_NAME in names:
            await assert_tracks(ws, LEFT_NAME, 1)
        if RIGHT_NAME in names:
            await assert_tracks(ws, RIGHT_NAME, 2)
        check(await profile_param(ws, "AdvOut", "RecTracks") == "3", "recording tracks 1+2")
        check(not (await req(ws, "GetRecordStatus")).get("outputActive"), "not recording yet")
        before = await req(ws, "GetStats")
        say("stats before: " + stats_line(before))
        start_wall = time.time()
        await req(ws, "StartRecord")
        t_dead = time.monotonic() + 10
        while not (await req(ws, "GetRecordStatus")).get("outputActive"):
            if time.monotonic() > t_dead:
                raise Failure("the recording did not start")
            await asyncio.sleep(0.1)
        t0 = time.monotonic()
        rec_before = await req(ws, "GetStats")
        say(f"ok: recording for {a.seconds:.0f} s")
        # Every 5 s: lagged/skipped so far, to see when they happen.
        samples, next_sample = [], 5.0
        while time.monotonic() - t0 < a.seconds:
            await asyncio.sleep(min(1.0, a.seconds - (time.monotonic() - t0)))
            pid = obs_pid()
            if pid is not None and not obsws.obs_alive(pid):
                raise Failure("OBS exited during the recording")
            if time.monotonic() - t0 >= next_sample and time.monotonic() - t0 < a.seconds - 0.5:
                s = await req(ws, "GetStats")
                samples.append([
                    round(time.monotonic() - t0, 1),
                    s["renderSkippedFrames"] - rec_before["renderSkippedFrames"],
                    s["outputSkippedFrames"] - rec_before["outputSkippedFrames"],
                ])
                next_sample += 5.0
        rec_after = await req(ws, "GetStats")
        r = await req(ws, "StopRecord")
        wall = time.monotonic() - t0
        t_dead = time.monotonic() + 30
        while (await req(ws, "GetRecordStatus")).get("outputActive"):
            if time.monotonic() > t_dead:
                raise Failure("the recording did not stop")
            await asyncio.sleep(0.2)
        after = await req(ws, "GetStats")
        say("stats after: " + stats_line(after))
        path = r.get("outputPath")
        if not path:
            raise Failure("StopRecord returned no path")
        if os.path.isdir(REC_DIR) or not os.environ.get("SWIRL_RIG_WS_URL"):
            st = os.stat(path) if os.path.exists(path) else None
            check(st is not None and st.st_size > 0, f"recording {path} exists, {st.st_size if st else 0} bytes")
            check(st.st_mtime >= start_wall - 1, "the recording is new")
        delta = {
            "wall_s": round(wall, 3),
            "render_lagged": rec_after["renderSkippedFrames"] - rec_before["renderSkippedFrames"],
            "render_total": rec_after["renderTotalFrames"] - rec_before["renderTotalFrames"],
            "output_skipped": rec_after["outputSkippedFrames"] - rec_before["outputSkippedFrames"],
            "output_total": rec_after["outputTotalFrames"] - rec_before["outputTotalFrames"],
            "avg_frame_render_ms": rec_after.get("averageFrameRenderTime"),
            "obs_cpu_percent": rec_after.get("cpuUsage"),
            "obs_memory_mb": rec_after.get("memoryUsage"),
            # [seconds into the recording, render lagged, output skipped]
            "samples": samples,
        }
        for k in ("render", "output"):
            tot = delta[f"{k}_total"]
            bad = delta["render_lagged" if k == "render" else "output_skipped"]
            delta[f"{k}_pct"] = round(100.0 * bad / tot, 3) if tot else None
        say(
            "during the recording ({wall_s:.1f} s): render lagged {render_lagged}/{render_total} ({render_pct} %), "
            "output skipped {output_skipped}/{output_total} ({output_pct} %), avg render {avg_frame_render_ms:.2f} ms".format(**delta)
        )
        if a.json:
            print("stats_delta=" + json.dumps(delta), flush=True)
        print(redact(f"path={path}"), flush=True)
    finally:
        await ws.close()


def log_files():
    files = sorted(glob.glob(os.path.join(CFG, "logs", "*.txt")))
    out = os.path.join(RUN, "obs-stdout.txt")
    return files + ([out] if os.path.exists(out) else [])


def cmd_logs(a):
    files = log_files()
    if not files:
        raise Failure(f"no OBS log in {CFG}/logs or {RUN}")
    if a.out:
        os.makedirs(a.out, exist_ok=True)
        for f in files:
            dst = os.path.join(a.out, os.path.basename(f))
            with open(f, errors="replace") as src, open(dst, "w") as d:
                d.write(redact(src.read()))
        say(f"ok: {len(files)} OBS log file(s), redacted, in {a.out}")
        return
    # The newest OBS log file (it holds everything stdout has too).
    with open(files[-2] if len(files) > 1 and files[-1].endswith("obs-stdout.txt") else files[-1], errors="replace") as f:
        lines = f.read().splitlines()
    if a.tail:
        lines = lines[-a.tail:]
    for line in lines:
        print(redact(line))
    sys.stdout.flush()


def cmd_gpu_info(_a):
    for dev in ("/dev/dri", "/dev/dxg"):
        say(f"{dev}: {'present' if os.path.exists(dev) else 'absent'}")
    env = dict(os.environ, DISPLAY=os.environ.get("DISPLAY", ":99"))
    for k in ("SWIRL_RIG_SRT_URL", "SWIRL_RIG_OUTPUT_KEY", "SWIRL_RIG_WS_PASSWORD"):
        env.pop(k, None)
    try:
        r = subprocess.run(["glxinfo", "-B"], env=env, capture_output=True, text=True, timeout=30)
        for line in r.stdout.splitlines():
            if re.search(r"(OpenGL (renderer|vendor|version|core profile version) string|Accelerated|Device:)", line):
                say("glxinfo: " + line.strip())
        if r.returncode != 0:
            say(f"glxinfo exited {r.returncode}: {r.stderr.strip()[:200]}")
    except (OSError, subprocess.TimeoutExpired) as e:
        say(f"glxinfo not usable: {e}")
    for f in log_files()[:1]:
        for line in open(f, errors="replace"):
            if re.search(r"(Loading up OpenGL|OpenGL loaded|Renderer:|GL_RENDERER|OpenGL version|Initializing OpenGL|adapter)", line, re.I):
                say("obs log: " + line.strip())


async def cmd_quit(a):
    pid = obs_pid()
    if pid is None:
        raise Failure(f"no OBS pid file in {RUN} (quit works inside the rig container only; else docker stop it)")
    try:
        ws = await open_obs(10)
        try:
            if (await req(ws, "GetRecordStatus")).get("outputActive"):
                r = await req(ws, "StopRecord")
                say(redact(f"stopped the running recording: {r.get('outputPath')}"))
                t_dead = time.monotonic() + 30
                while (await req(ws, "GetRecordStatus")).get("outputActive") and time.monotonic() < t_dead:
                    await asyncio.sleep(0.2)
        finally:
            await ws.close()
    except Failure as e:
        say(f"obs-websocket not usable ({e}); stopping OBS anyway")
    # OBS exiting ends the container (its entrypoint), which can cut off a
    # `docker exec` before the last line: say it first.
    say(f"stopping OBS (PID {pid}); the rig container ends with it")
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        say("OBS was not running")
        return
    t_dead = time.monotonic() + a.timeout
    while obsws.obs_alive(pid) and os.path.exists(f"/proc/{pid}"):
        if time.monotonic() > t_dead:
            raise Failure(f"OBS (PID {pid}) did not exit within {a.timeout:.0f} s")
        await asyncio.sleep(0.2)
    say(f"ok: OBS (PID {pid}) exited")


def parser():
    p = argparse.ArgumentParser(prog="rig", add_help=True, description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("ready")
    s.add_argument("--timeout", type=float, default=120)
    s = sub.add_parser("scene")
    s.add_argument("--left", default="plugin")
    s.add_argument("--right", default="srt")
    s.add_argument("--live-timeout", type=float, default=float(os.environ.get("SWIRL_RIG_LIVE_TIMEOUT_S", "90")))
    s.add_argument("--srt-now", action="store_true")
    s = sub.add_parser("wait-live")
    s.add_argument("--timeout", type=float, default=float(os.environ.get("SWIRL_RIG_LIVE_TIMEOUT_S", "90")))
    s.add_argument("--no-audio", action="store_true")
    s = sub.add_parser("record")
    s.add_argument("seconds", type=float)
    s.add_argument("--json", action="store_true")
    s = sub.add_parser("stats")
    s.add_argument("--json", action="store_true")
    s = sub.add_parser("logs")
    s.add_argument("--tail", type=int, default=0)
    s.add_argument("--out", default="")
    sub.add_parser("gpu-info")
    s = sub.add_parser("quit")
    s.add_argument("--timeout", type=float, default=30)
    return p


COMMANDS = {
    "ready": cmd_ready,
    "scene": cmd_scene,
    "wait-live": cmd_wait_live,
    "record": cmd_record,
    "stats": cmd_stats,
    "logs": cmd_logs,
    "gpu-info": cmd_gpu_info,
    "quit": cmd_quit,
}


def split_chain(argv):
    chain, cur = [], []
    for arg in argv:
        if arg == "+":
            if cur:
                chain.append(cur)
            cur = []
        else:
            cur.append(arg)
    if cur:
        chain.append(cur)
    return chain


def main(argv):
    chain = split_chain(argv)
    if not chain:
        parser().print_help()
        return 2
    p = parser()
    parsed = [p.parse_args(c) for c in chain]  # all usage errors before any action
    for a in parsed:
        try:
            fn = COMMANDS[a.cmd]
            if asyncio.iscoroutinefunction(fn):
                asyncio.run(fn(a))
            else:
                fn(a)
        except Failure as e:
            print(redact(f"[rig] FAIL: {a.cmd}: {e}"), file=sys.stderr, flush=True)
            return 1
        except Exception as e:  # noqa: BLE001 - any error fails the command
            print(redact(f"[rig] FAIL: {a.cmd}: unexpected {type(e).__name__}: {e}"), file=sys.stderr, flush=True)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
