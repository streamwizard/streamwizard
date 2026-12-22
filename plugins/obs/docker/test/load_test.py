#!/usr/bin/env python3
"""obs-websocket v5 checks for the StreamWizard OBS plugin load test.

Run by run.sh inside the test container, against an OBS with
obs-websocket enabled and authentication off:

    python3 load_test.py --url ws://127.0.0.1:4455 --timeout 120 [--obs-pid PID]

1. GetVersion (prints the OBS and obs-websocket versions).
2. GetInputKindList contains "streamwizard_source".
3. CreateInput of that kind in the current program scene, GetInputSettings,
   the scene lists it, RemoveInput, and it is gone.

Exit status 0 on success, 1 on any failure. Uses python3-websockets
(Ubuntu 24.04: 10.x; the asyncio API used here also works on newer ones).
"""

import argparse
import asyncio
import json
import os
import sys
import time
import uuid

import websockets

KIND = "streamwizard_source"
INPUT_NAME = "swirl-load-test"
REQUEST_TIMEOUT_S = 15


class Failure(Exception):
    pass


class NotReady(Failure):
    """obs-websocket answered 207: OBS is still starting up."""


def obs_alive(pid):
    if pid is None:
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


async def connect(url, deadline, obs_pid):
    last_error = None
    while time.monotonic() < deadline:
        if not obs_alive(obs_pid):
            raise Failure("OBS exited before obs-websocket came up")
        try:
            return await websockets.connect(
                url, subprotocols=["obswebsocket.json"], open_timeout=5, max_size=None
            )
        except (OSError, asyncio.TimeoutError, websockets.exceptions.InvalidHandshake) as e:
            last_error = e
            await asyncio.sleep(1)
    raise Failure(f"obs-websocket not reachable at {url}: {last_error!r}")


async def recv_json(ws):
    raw = await asyncio.wait_for(ws.recv(), REQUEST_TIMEOUT_S)
    return json.loads(raw)


async def identify(ws):
    hello = await recv_json(ws)
    if hello.get("op") != 0:
        raise Failure(f"expected Hello (op 0), got {hello}")
    if hello["d"].get("authentication"):
        raise Failure("obs-websocket wants authentication; the test config was not used")
    await ws.send(json.dumps({"op": 1, "d": {"rpcVersion": 1, "eventSubscriptions": 0}}))
    identified = await recv_json(ws)
    if identified.get("op") != 2:
        raise Failure(f"expected Identified (op 2), got {identified}")


async def request(ws, request_type, data=None):
    request_id = uuid.uuid4().hex
    await ws.send(
        json.dumps(
            {
                "op": 6,
                "d": {
                    "requestType": request_type,
                    "requestId": request_id,
                    "requestData": data or {},
                },
            }
        )
    )
    while True:
        msg = await recv_json(ws)
        if msg.get("op") == 7 and msg["d"].get("requestId") == request_id:
            break
    status = msg["d"]["requestStatus"]
    if status.get("code") == 207:
        raise NotReady(f"{request_type}: OBS is not ready yet")
    if not status.get("result"):
        raise Failure(
            f"{request_type} failed: code {status.get('code')}: {status.get('comment')}"
        )
    return msg["d"].get("responseData") or {}


def check(condition, message):
    if not condition:
        raise Failure(message)
    print(f"[load-test] ok: {message}", flush=True)


async def run(args):
    deadline = time.monotonic() + args.timeout
    ws = await connect(args.url, deadline, args.obs_pid)
    try:
        await identify(ws)

        # obs-websocket is up before OBS has finished starting (code 207).
        while True:
            try:
                version = await request(ws, "GetVersion")
                break
            except NotReady:
                if time.monotonic() > deadline:
                    raise
                await asyncio.sleep(0.5)
        print(
            "[load-test] OBS {} / obs-websocket {} / {}".format(
                version.get("obsVersion"),
                version.get("obsWebSocketVersion"),
                version.get("platformDescription"),
            ),
            flush=True,
        )

        kinds = (await request(ws, "GetInputKindList", {"unversioned": True})).get(
            "inputKinds", []
        )
        check(KIND in kinds, f"input kind {KIND} is registered")

        scene_info = await request(ws, "GetCurrentProgramScene")
        scene = scene_info.get("sceneName") or scene_info.get("currentProgramSceneName")
        check(bool(scene), f"current program scene is {scene!r}")

        created = await request(
            ws,
            "CreateInput",
            {
                "sceneName": scene,
                "inputName": INPUT_NAME,
                "inputKind": KIND,
                "inputSettings": {},
                "sceneItemEnabled": True,
            },
        )
        check("sceneItemId" in created, f"CreateInput {INPUT_NAME} ({KIND})")

        settings = await request(ws, "GetInputSettings", {"inputName": INPUT_NAME})
        check(
            settings.get("inputKind") == KIND,
            f"GetInputSettings: kind {settings.get('inputKind')}, settings {settings.get('inputSettings')}",
        )

        items = (await request(ws, "GetSceneItemList", {"sceneName": scene})).get(
            "sceneItems", []
        )
        check(
            any(item.get("sourceName") == INPUT_NAME for item in items),
            f"scene {scene!r} lists {INPUT_NAME}",
        )

        await request(ws, "RemoveInput", {"inputName": INPUT_NAME})
        # Removal is asynchronous in OBS: the input stays listed until its
        # last reference is released (slow under software GL).
        for _ in range(60):
            inputs = (await request(ws, "GetInputList", {"inputKind": KIND})).get("inputs", [])
            if not inputs:
                break
            await asyncio.sleep(0.25)
        check(not inputs, f"RemoveInput {INPUT_NAME}")
    finally:
        await ws.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="ws://127.0.0.1:4455")
    parser.add_argument("--timeout", type=float, default=120, help="seconds to wait for OBS")
    parser.add_argument("--obs-pid", type=int, default=None, help="fail early if OBS exits")
    args = parser.parse_args()
    try:
        asyncio.run(run(args))
    except Failure as e:
        print(f"[load-test] FAIL: {e}", file=sys.stderr, flush=True)
        return 1
    except Exception as e:  # noqa: BLE001 - any error fails the test
        print(f"[load-test] FAIL: unexpected {e!r}", file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
