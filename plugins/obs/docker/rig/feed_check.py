#!/usr/bin/env python3
"""SWIRL-230: the feed picker of the StreamWizard source, over obs-websocket,
in the rig OBS (scripts/obs-plugin/rig-feed-picker-test.sh). Reuses rig.py
(connection) and exchange_check.py (moving-picture check).

  feed_check.py add <source> --feed <id> [--place]   new source, settings {feed_id}
  feed_check.py feed <source>                          print its saved feed_id
  feed_check.py items <source> [--want TEXT]... [--not TEXT]... [--timeout S]
      the feed_id list items as `value=name`; waits until every --want is a
      substring of some item and no --not is (exit 1 at the timeout)
  feed_check.py refresh <source>                       press "Refresh feed list"
  feed_check.py wait-live <source> [--timeout S]       a moving picture
  feed_check.py collection <name>                      switch scene collection

Feed ids are row ids, not secrets; no key or token passes through here.
"""

import argparse
import asyncio
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import exchange_check  # noqa: E402
import rig  # noqa: E402

SCENE = "swl-feeds"


async def items_of(ws, source):
    r = await rig.req(ws, "GetInputPropertiesListPropertyItems", {"inputName": source, "propertyName": "feed_id"})
    return [f"{i.get('itemValue')}={i.get('itemName')}" for i in r.get("propertyItems", [])]


async def run(a):
    ws = await rig.open_obs()
    try:
        if a.cmd == "add":
            scenes = [s.get("sceneName") for s in (await rig.req(ws, "GetSceneList")).get("scenes", [])]
            if SCENE not in scenes:
                await rig.req(ws, "CreateScene", {"sceneName": SCENE})
            await rig.req(ws, "SetCurrentProgramScene", {"sceneName": SCENE})
            await rig.req(ws, "CreateInput", {"sceneName": SCENE, "inputName": a.source, "inputKind": rig.PLUGIN_KIND,
                                             "inputSettings": {"feed_id": a.feed}, "sceneItemEnabled": True})
            item = (await rig.req(ws, "GetSceneItemId", {"sceneName": SCENE, "sourceName": a.source}))["sceneItemId"]
            await rig.req(ws, "SetSceneItemTransform", {
                "sceneName": SCENE, "sceneItemId": item,
                "sceneItemTransform": {"positionX": 0, "positionY": 0, "alignment": 5,
                                       "boundsType": "OBS_BOUNDS_SCALE_INNER", "boundsAlignment": 0,
                                       "boundsWidth": rig.WIDTH, "boundsHeight": rig.HEIGHT}})
            await rig.req(ws, "SetInputAudioMonitorType", {"inputName": a.source, "monitorType": rig.MONITOR_NONE})
            rig.say(f"ok: source '{a.source}' with feed {a.feed} in scene '{SCENE}'")
        elif a.cmd == "feed":
            s = (await rig.req(ws, "GetInputSettings", {"inputName": a.source}))["inputSettings"]
            print(s.get("feed_id", ""))
        elif a.cmd == "items":
            t0 = time.monotonic()
            while True:
                items = await items_of(ws, a.source)
                ok = all(any(w in i for i in items) for w in a.want) and not any(n in i for n in a.nots for i in items)
                if ok or time.monotonic() - t0 > a.timeout:
                    break
                await asyncio.sleep(2)
            for i in items:
                print(i)
            if not ok:
                raise rig.Failure(f"feed list of '{a.source}': want {a.want}, not {a.nots}, within {a.timeout:.0f} s")
        elif a.cmd == "refresh":
            await rig.req(ws, "PressInputPropertiesButton", {"inputName": a.source, "propertyName": "feed_refresh"})
            rig.say(f"ok: refresh pressed on '{a.source}'")
        elif a.cmd == "collection":
            await rig.req(ws, "SetCurrentSceneCollection", {"sceneCollectionName": a.source})
            await asyncio.sleep(2)  # the switch is queued on the UI thread
            cur = (await rig.req(ws, "GetSceneCollectionList")).get("currentSceneCollectionName")
            rig.check(cur == a.source, f"current scene collection is '{a.source}' (got '{cur}')")
    finally:
        await ws.close()


def main(argv):
    p = argparse.ArgumentParser(prog="feed_check", description=__doc__.splitlines()[0])
    p.add_argument("cmd", choices=("add", "feed", "items", "refresh", "wait-live", "collection"))
    p.add_argument("source", help="source name (collection: the collection's name)")
    p.add_argument("--feed")
    p.add_argument("--want", action="append", default=[])
    p.add_argument("--not", dest="nots", action="append", default=[])
    p.add_argument("--timeout", type=float, default=60)
    a = p.parse_args(argv)
    try:
        if a.cmd == "wait-live":
            exchange_check.SCENE, exchange_check.SOURCE = SCENE, a.source
            asyncio.run(exchange_check.cmd_wait_live(a))
        else:
            asyncio.run(run(a))
    except rig.Failure as e:
        rig.say(f"FAIL: {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
