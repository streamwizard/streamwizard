#!/usr/bin/env python3
"""Rig OBS check of the plugin session exchange (SWIRL-223 part 2), for
scripts/obs-plugin/rig-exchange-test.sh.

Two kinds of commands. In the rig OBS container (copied to /opt/swirl-rig/
with the driver, rig.py, whose obs-websocket helpers it reuses):

  docker exec <obs container> python3 /opt/swirl-rig/exchange_check.py <command>

  setup        scene 'swl-exchange' with one StreamWizard source
               'swl-exchange-source' (output key from SWIRL_RIG_OUTPUT_KEY),
               monitoring off
  wait-live [--timeout S]
               until the source has a size and its picture changes within
               0.7 s; prints the time it took
  hygiene [--skip-config]
               secret hygiene (plan §8): no `swlp_`, not the token itself
               (read from SWL_PLUGIN_TOKEN_FILE), no literal secret given on
               stdin (one per line: the harness's session secrets) and
               nothing shaped like a 32-byte base64url secret in the OBS log
               files, the OBS config directory (with the scene collection),
               OBS's stdout file and /proc/<OBS pid>/environ; the environment
               must not hold SWL_PLUGIN_TOKEN. Prints where it looked and,
               for a hit, the place and the kind of hit, never the hit.
               --skip-config: not the config directory (the dev mode, whose
               dev-connection.json holds a secret by design)

On the host (no obs-websocket, no rig.py needed):

  analyse KIND --log FILE [--from-line N] [--session ID] [--source NAME] [--n N]
               reads an OBS log (`rig.sh obs logs`, redacted) and checks:
                 first     a `plugin session received` and a `plugin client
                           started` with the same session id (--dev: only
                           `started`); prints session=<id>
                 restart   after line N: the connection lost, a NEW session
                           received (not --session), `restarted with new
                           credentials`, the new client started; prints
                           session=<new id>
                 unique    no session id in two `plugin client started` lines
                 latency   the mean end-to-end latency of --source over the
                           last --n stats lines while the client of --session
                           ran (from its start to the next loss; the first
                           line skipped: a part interval); prints
                           latency_ms=<mean>
                 revoked   after line N: the connection lost, exactly one
                           `plugin token refused (401)`, no session received
                           and no session request after it
               Exit 0 when the check holds, 1 when not (the reason on stdout).
  lookup-secret --session ID --env-file F --api URL --out FILE
               the session's secret from the ingest route of the local
               rest-api (GET /api/ingest-nodes/plugin-sessions/:id, the
               node key from F, as the ingest does), appended to FILE
               (0600) for `hygiene`; never printed
  scan [--secrets FILE] [--label L]
               stdin scanned as `hygiene` scans a file (the container's own
               log and environment, from the host)
  self-test    the log parsing on canned lines (also in test_rig.py)

Exit status 0 on success, 1 on a failed check, 2 on bad usage.
"""

import argparse
import base64
import glob
import json
import os
import re
import sys
import time

SCENE = "swl-exchange"
SOURCE = "swl-exchange-source"
SHOT_W = 320
PREFIX = "[streamwizard-live] "

# --- log parsing (pure) ----------------------------------------------------------

_TIME = re.compile(r"^(\d\d):(\d\d):(\d\d)\.(\d{3}): ")
_SID = r"([0-9a-f]{16})"
_RULES = (
    ("received", re.compile(r"plugin session received: session " + _SID)),
    ("started", re.compile(r"plugin client started: session " + _SID)),
    ("restarted", re.compile(r"plugin connection restarted with new credentials")),
    ("lost", re.compile(r"plugin connection (lost|failed)")),
    # The core's line only (one per answered 401). The source status line
    # `source '<name>': plugin token refused (401)` is not a request.
    ("refused", re.compile(r"^plugin token refused \(401\)")),
    # The core's `plugin session requested`: one per HTTP request.
    ("request", re.compile(r"^plugin session requested")),
    ("no_dev", re.compile(r"no dev connection configured")),
)
_STATS = re.compile(r"source '([^']*)': [^,]*, latency ([0-9.]+) ms \(min ([0-9.]+) max ([0-9.]+)")


def parse_events(lines, from_line=0):
    """[(line_no, seconds, kind, value)] of the plugin's lines, from line
    index from_line on (0-based). seconds: the log's time of day, kept
    increasing over midnight; None without a time. value: the session id,
    (source, latency ms) for `stats`, else None."""
    out = []
    day = 0.0
    last = None
    for i, line in enumerate(lines):
        if i < from_line or PREFIX not in line:
            continue
        m = _TIME.match(line)
        t = None
        if m:
            h, mi, s, ms = (int(g) for g in m.groups())
            t = h * 3600 + mi * 60 + s + ms / 1000.0 + day
            if last is not None and t < last - 12 * 3600:
                day += 86400.0
                t += 86400.0
            last = t
        text = line.split(PREFIX, 1)[1]
        st = _STATS.search(text)
        if st:
            out.append((i, t, "stats", (st.group(1), float(st.group(2)))))
            continue
        for kind, rx in _RULES:
            mm = rx.search(text)
            if mm:
                value = mm.group(1) if kind in ("received", "started") else None
                out.append((i, t, kind, value))
                break
    return out


def first_of(events, kind, value=None, after=-1):
    for e in events:
        if e[0] > after and e[2] == kind and (value is None or e[3] == value):
            return e
    return None


def check_first(events, dev=False):
    """(ok, message, session)."""
    started = first_of(events, "started")
    if dev:
        if not started:
            return False, "no `plugin client started` line", None
        return True, f"plugin client started: session {started[3]} (dev session)", started[3]
    received = first_of(events, "received")
    if not received:
        why = " (the plugin logged `no dev connection configured`: it does not ask the exchange)" \
            if first_of(events, "no_dev") else ""
        return False, "no `plugin session received` line" + why, None
    if not started:
        return False, f"session {received[3]} received, but no `plugin client started` line", None
    if started[3] != received[3]:
        return False, f"session {received[3]} received, but the client started with {started[3]}", None
    return True, f"plugin session received and client started: session {received[3]}", received[3]


def check_restart(events, old, dev=False):
    """After the events given (already cut at the restart mark): lost, a new
    session, restarted, the new client started. (ok, message, new session)."""
    lost = first_of(events, "lost")
    if not lost:
        return False, "no `plugin connection lost` line after the ingest restart", None
    after = lost[0]
    if not dev:
        rec = next((e for e in events if e[0] > after and e[2] == "received" and e[3] != old), None)
        if not rec:
            return False, "connection lost, but no new `plugin session received` (a session other than " \
                f"{old}) after it", None
        after = rec[0]
        new = rec[3]
    else:
        new = None
    started = next((e for e in events if e[0] > after and e[2] == "started" and e[3] != old
                    and (new is None or e[3] == new)), None)
    if not started:
        return False, "no `plugin client started` with the new session after the loss", None
    new = started[3]
    restarted = first_of(events, "restarted", after=started[0] - 1)
    if not restarted:
        return False, f"client started with {new}, but no `plugin connection restarted with new credentials`", None
    return True, f"connection lost, new session {new} (was {old}), client restarted with new credentials", new


def check_unique(events):
    seen = {}
    for e in events:
        if e[2] == "started":
            seen[e[3]] = seen.get(e[3], 0) + 1
    twice = sorted(s for s, n in seen.items() if n > 1)
    if twice:
        return False, "session id(s) in more than one `plugin client started` line: " + ", ".join(twice)
    return True, f"{len(seen)} client start(s), every one with its own session id ({', '.join(seen) or '-'})"


def latency_values(events, source, session):
    """The stats latencies of source while the client of session ran (from
    its start to the next lost connection or client start), the first one
    skipped (its interval began before the start)."""
    st = first_of(events, "started", session)
    if not st:
        return []
    vals = []
    for e in events:
        if e[0] <= st[0]:
            continue
        if e[2] in ("lost", "started"):
            break
        if e[2] == "stats" and e[3][0] == source:
            vals.append(e[3][1])
    return vals[1:]


def check_revoked(events):
    """Events after the revoke mark. (ok, message)."""
    lost = first_of(events, "lost")
    refused = [e for e in events if e[2] == "refused"]
    if not refused:
        return False, "no `plugin token refused (401)` line after the revoke" + ("" if lost else " (and no loss)")
    if not lost:
        return False, "token refused, but no `plugin connection lost` line"
    first = refused[0][0]
    rec = [e for e in events if e[0] > first and e[2] == "received"]
    req = [e for e in events if e[0] > first and e[2] == "request"]
    if len(refused) > 1:
        return False, f"{len(refused)} `plugin token refused (401)` lines: it asked again after the first 401"
    if rec:
        return False, f"a session was received after the 401 ({rec[0][3]})"
    if req:
        return False, f"{len(req)} session request line(s) after the 401"
    return True, "connection lost, one `plugin token refused (401)`, no session request or session after it"


def analyse(kind, lines, from_line=0, session=None, source=SOURCE, n=3, dev=False):
    """(ok, message, extra key=value or '')."""
    ev = parse_events(lines, from_line)
    if kind == "first":
        ok, msg, sid = check_first(ev, dev)
        return ok, msg, f"session={sid}" if sid else ""
    if kind == "restart":
        ok, msg, sid = check_restart(ev, session, dev)
        return ok, msg, f"session={sid}" if sid else ""
    if kind == "unique":
        ok, msg = check_unique(ev)
        return ok, msg, ""
    if kind == "latency":
        vals = latency_values(ev, source, session)
        if len(vals) < n:
            return False, f"{len(vals)} full stats line(s) of '{source}' after session {session} started, want {n}", ""
        use = vals[-n:]
        mean = sum(use) / len(use)
        return True, (f"latency of '{source}' with session {session}: {mean:.1f} ms "
                      f"(mean of {n} stats lines: {', '.join(f'{v:.1f}' for v in use)})"), f"latency_ms={mean:.1f}"
    if kind == "revoked":
        ok, msg = check_revoked(ev)
        return ok, msg, ""
    raise ValueError(f"unknown check {kind}")


# --- secret hygiene (pure parts) ---------------------------------------------------

_TOKEN_SHAPE = re.compile(r"swlp_")
_SECRET_SHAPE = re.compile(r"(?<![A-Za-z0-9_+/=-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_+/=-])")


def secret_variants(secret):
    """The literal secret and the other spellings of its bytes we look for."""
    out = {secret}
    try:
        raw = base64.urlsafe_b64decode(secret + "=" * (-len(secret) % 4))
        if len(raw) >= 16:
            out.add(base64.b64encode(raw).decode())
            out.add(base64.b64encode(raw).decode().rstrip("="))
            out.add(raw.hex())
    except (ValueError, TypeError):
        pass
    return [s for s in out if len(s) >= 16]


def scan_text(text, literals, shapes=True):
    """The kinds of hits in text (never the hits themselves)."""
    kinds = []
    if _TOKEN_SHAPE.search(text):
        kinds.append("`swlp_`")
    if any(lit and lit in text for lit in literals):
        kinds.append("a literal secret")
    if shapes and _SECRET_SHAPE.search(text):
        kinds.append("a 43-character base64url string (secret-shaped)")
    return kinds


# --- container commands ------------------------------------------------------------


def _rig():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import rig  # noqa: E402  (open_obs, req, say, check, Failure, ...)

    return rig


async def _item_id(rig, ws):
    return (await rig.req(ws, "GetSceneItemId", {"sceneName": SCENE, "sourceName": SOURCE}))["sceneItemId"]


async def _size(rig, ws):
    t = (await rig.req(ws, "GetSceneItemTransform", {"sceneName": SCENE, "sceneItemId": await _item_id(rig, ws)}))[
        "sceneItemTransform"
    ]
    return int(t.get("sourceWidth") or 0), int(t.get("sourceHeight") or 0)


async def _shot(rig, ws):
    import hashlib

    r = await rig.try_req(ws, "GetSourceScreenshot", {"sourceName": SOURCE, "imageFormat": "bmp", "imageWidth": SHOT_W})
    if not r or "imageData" not in r:
        return None
    return hashlib.md5(base64.b64decode(r["imageData"].split(",", 1)[1])).hexdigest()


async def cmd_setup(_a):
    rig = _rig()
    key = os.environ.get("SWIRL_RIG_OUTPUT_KEY", "").strip()
    if not key:
        raise rig.Failure("SWIRL_RIG_OUTPUT_KEY is not set")
    ws = await rig.open_obs()
    try:
        kinds = (await rig.req(ws, "GetInputKindList", {"unversioned": True})).get("inputKinds", [])
        rig.check(rig.PLUGIN_KIND in kinds, f"input kind {rig.PLUGIN_KIND} is registered")
        scenes = [s.get("sceneName") for s in (await rig.req(ws, "GetSceneList")).get("scenes", [])]
        if SCENE in scenes:
            raise rig.Failure(f"scene '{SCENE}' exists already (restart the container for a fresh config)")
        await rig.req(ws, "CreateScene", {"sceneName": SCENE})
        await rig.req(ws, "SetCurrentProgramScene", {"sceneName": SCENE})
        await rig.req(ws, "CreateInput", {"sceneName": SCENE, "inputName": SOURCE, "inputKind": rig.PLUGIN_KIND,
                                         "inputSettings": {"output_key": key}, "sceneItemEnabled": True})
        key = None
        await rig.req(ws, "SetSceneItemTransform", {
            "sceneName": SCENE, "sceneItemId": await _item_id(rig, ws),
            "sceneItemTransform": {"positionX": 0, "positionY": 0, "alignment": 5,
                                   "boundsType": "OBS_BOUNDS_SCALE_INNER", "boundsAlignment": 0,
                                   "boundsWidth": rig.WIDTH, "boundsHeight": rig.HEIGHT}})
        await rig.req(ws, "SetInputAudioMonitorType", {"inputName": SOURCE, "monitorType": rig.MONITOR_NONE})
        await rig.assert_monitoring_off(ws)
        rig.say(f"ok: scene '{SCENE}' with the StreamWizard source '{SOURCE}' (output key from env)")
    finally:
        await ws.close()


async def cmd_wait_live(a):
    import asyncio

    rig = _rig()
    ws = await rig.open_obs()
    try:
        t0 = time.monotonic()
        while True:
            first = await _shot(rig, ws)
            await asyncio.sleep(0.7)
            second = await _shot(rig, ws)
            w, h = await _size(rig, ws)
            if w > 0 and first and second and first != second:
                break
            if time.monotonic() - t0 > a.timeout:
                raise rig.Failure(f"'{SOURCE}' not live within {a.timeout:.0f} s: {w}x{h}, "
                                  f"{'a moving' if first and second and first != second else 'no moving'} picture")
        rig.say(f"ok: '{SOURCE}' live ({w}x{h}, moving picture) after {time.monotonic() - t0:.1f} s")
    finally:
        await ws.close()


def _read(path):
    try:
        with open(path, "rb") as f:
            return f.read().decode("utf-8", "replace")
    except OSError:
        return None


def cmd_hygiene(a):
    rig = _rig()
    literals = [v for line in sys.stdin.read().splitlines() if line.strip() for v in secret_variants(line.strip())]
    token_file = os.environ.get("SWL_PLUGIN_TOKEN_FILE", "")
    if token_file:
        tok = (_read(token_file) or "").strip()
        if tok:
            literals.append(tok)
        tok = None
    places = []  # (label, text, shapes)
    for f in sorted(glob.glob(os.path.join(rig.CFG, "logs", "*.txt"))):
        places.append((f"OBS log {os.path.basename(f)}", _read(f) or "", True))
    out = os.path.join(rig.RUN, "obs-stdout.txt")
    if os.path.exists(out):
        places.append(("OBS stdout", _read(out) or "", True))
    scenes = []
    if not a.skip_config:
        for root, _dirs, files in os.walk(rig.CFG):
            if os.path.join(rig.CFG, "logs") in root:
                continue
            for name in files:
                p = os.path.join(root, name)
                rel = os.path.relpath(p, rig.CFG)
                if rel.startswith(os.path.join("basic", "scenes")):
                    scenes.append(rel)
                # obs-websocket's own password is hex, not base64url.
                places.append((f"config {rel}", _read(p) or "", True))
    pid = rig.obs_pid()
    env_text = None
    if pid:
        raw = None
        try:
            with open(f"/proc/{pid}/environ", "rb") as f:
                raw = f.read()
        except OSError:
            pass
        if raw is not None:
            env_text = raw.replace(b"\0", b"\n").decode("utf-8", "replace")
            places.append((f"/proc/{pid}/environ (OBS)", env_text, True))
    hits = []
    for label, text, shapes in places:
        for kind in scan_text(text, literals, shapes):
            hits.append(f"{label}: {kind}")
    literals = None
    fails = []
    if env_text is None:
        fails.append("could not read the OBS process's environment")
    else:
        names = {ln.split("=", 1)[0] for ln in env_text.splitlines() if "=" in ln}
        if "SWL_PLUGIN_TOKEN" in names:
            fails.append("the OBS process's environment has SWL_PLUGIN_TOKEN")
        rig.say(f"OBS environment: SWL_PLUGIN_TOKEN_FILE {'set (a path)' if 'SWL_PLUGIN_TOKEN_FILE' in names else 'not set'}, "
                f"SWL_API_URL {'set' if 'SWL_API_URL' in names else 'not set'}, SWL_PLUGIN_TOKEN not set"
                if "SWL_PLUGIN_TOKEN" not in names else "OBS environment: SWL_PLUGIN_TOKEN is set")
    rig.say(f"looked in {len(places)} place(s): the OBS log(s), OBS stdout, "
            + ("the config dir (scene collection: " + (", ".join(scenes) or "none saved yet") + "), " if not a.skip_config else "")
            + "the OBS environment")
    for h in hits:
        rig.say(f"HIT: {h}")
    if hits or fails:
        raise rig.Failure("; ".join(fails + [f"{len(hits)} secret hit(s)"] if hits else fails))
    rig.say("ok: no `swlp_`, no token, no session secret and nothing secret-shaped found")


# --- host commands -----------------------------------------------------------------


def cmd_analyse(a):
    with open(a.log, errors="replace") as f:
        lines = f.read().splitlines()
    ok, msg, extra = analyse(a.kind, lines, a.from_line, a.session, a.source, a.n, a.dev)
    print(("ok: " if ok else "FAIL: ") + msg)
    if extra:
        print(extra)
    return 0 if ok else 1


def cmd_scan(a):
    """stdin scanned like `hygiene` does (for the container's log and env)."""
    literals = []
    if a.secrets and os.path.exists(a.secrets):
        with open(a.secrets) as f:
            literals = [v for line in f.read().splitlines() if line.strip() for v in secret_variants(line.strip())]
    text = sys.stdin.read()
    kinds = scan_text(text, literals)
    literals = text = None
    if kinds:
        print(f"FAIL: {a.label}: " + ", ".join(kinds))
        return 1
    print(f"ok: {a.label}: no `swlp_`, no session secret, nothing secret-shaped")
    return 0


def cmd_lookup_secret(a):
    import urllib.error
    import urllib.request

    if not re.fullmatch(r"[0-9a-f]{16}", a.session or ""):
        print("FAIL: --session must be 16 hex digits")
        return 2
    key = None
    with open(a.env_file) as f:
        for line in f:
            if line.startswith("SWL_NODE_API_KEY="):
                key = line.split("=", 1)[1].strip().strip('"').strip("'")
    if not key:
        print(f"FAIL: no SWL_NODE_API_KEY in {a.env_file}")
        return 1
    req = urllib.request.Request(f"{a.api.rstrip('/')}/api/ingest-nodes/plugin-sessions/{a.session}",
                                 headers={"Authorization": f"Bearer {key}"})
    key = None
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            body = json.loads(r.read(65536))
    except urllib.error.HTTPError as e:
        print(f"FAIL: lookup of session {a.session}: HTTP {e.code}")
        return 1
    except (urllib.error.URLError, OSError, ValueError) as e:
        print(f"FAIL: lookup of session {a.session}: {type(e).__name__}")
        return 1
    req = None
    secret = body.get("session_secret") if isinstance(body, dict) else None
    body = None
    if not isinstance(secret, str) or len(secret) < 16:
        print(f"FAIL: lookup of session {a.session}: no session_secret in the answer")
        return 1
    fd = os.open(a.out, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with os.fdopen(fd, "a") as f:
        f.write(secret + "\n")
    os.chmod(a.out, 0o600)
    print(f"ok: session {a.session}: its secret looked up at the ingest route ({len(secret)} characters, not shown)")
    return 0


SELF_TEST_LOG = """\
00:01:00.000: [streamwizard-live] no dev connection configured (/x/dev-connection.json is missing)
00:01:01.000: [streamwizard-live] plugin session received: session 00000000000000aa
00:01:01.100: [streamwizard-live] plugin client started: session 00000000000000aa, ingest 127.0.0.1:7001, latency 300 ms (from the credentials)
00:01:10.000: [streamwizard-live] source 'swl-exchange-source': live, latency 900.0 ms (min 850.0 max 950.0), 300 video / 470 audio frames
00:01:20.000: [streamwizard-live] source 'swl-exchange-source': live, latency 410.0 ms (min 400.0 max 420.0), 300 video / 470 audio frames
00:01:30.000: [streamwizard-live] source 'swl-exchange-source': live, latency 420.0 ms (min 400.0 max 440.0), 300 video / 470 audio frames
00:01:40.000: [streamwizard-live] source 'swl-exchange-source': live, latency 430.0 ms (min 400.0 max 460.0), 300 video / 470 audio frames
00:01:45.000: some other plugin line without the prefix: plugin connection lost
00:01:50.000: [streamwizard-live] plugin connection lost: the ingest is silent; looking for new credentials
00:01:55.000: [streamwizard-live] plugin session received: session 00000000000000bb
00:01:55.100: [streamwizard-live] plugin connection lost: client stopped, starting one with new credentials
00:01:55.200: [streamwizard-live] plugin client started: session 00000000000000bb, ingest 127.0.0.1:7001, latency 300 ms (from the credentials)
00:01:55.300: [streamwizard-live] plugin connection restarted with new credentials
00:02:05.000: [streamwizard-live] source 'swl-exchange-source': live, latency 700.0 ms (min 600.0 max 800.0), 300 video / 470 audio frames
00:02:15.000: [streamwizard-live] source 'swl-exchange-source': live, latency 425.0 ms (min 400.0 max 450.0), 300 video / 470 audio frames
00:02:25.000: [streamwizard-live] source 'swl-exchange-source': live, latency 435.0 ms (min 400.0 max 470.0), 300 video / 470 audio frames
00:02:35.000: [streamwizard-live] source 'swl-exchange-source': live, latency 445.0 ms (min 400.0 max 490.0), 300 video / 470 audio frames
00:03:00.000: [streamwizard-live] plugin connection lost: the ingest is silent; looking for new credentials
00:03:01.000: [streamwizard-live] plugin token refused (401)
"""


def self_test():
    """Checks of the parsing on SELF_TEST_LOG; [(name, passed)]."""
    lines = SELF_TEST_LOG.splitlines()
    mark_restart = next(i for i, ln in enumerate(lines) if "00:01:45" in ln)
    mark_revoke = next(i for i, ln in enumerate(lines) if "00:03:00" in ln)
    res = []

    def t(name, cond):
        res.append((name, bool(cond)))

    ok, _, extra = analyse("first", lines)
    t("first: session aa received and started", ok and extra == "session=00000000000000aa")
    ok, msg, _ = analyse("first", lines[:1])
    t("first: no session -> FAIL naming the missing dev connection", not ok and "no dev connection" in msg)
    ok, _, _ = analyse("first", [lines[1], lines[2].replace("aa,", "cc,")])
    t("first: started with another session -> FAIL", not ok)
    ok, _, extra = analyse("restart", lines, mark_restart, "00000000000000aa")
    t("restart: lost, new session bb, restarted", ok and extra == "session=00000000000000bb")
    ok, _, _ = analyse("restart", lines[:mark_restart + 3], mark_restart, "00000000000000aa")
    t("restart: no new session yet -> FAIL", not ok)
    ok, _, _ = analyse("restart", [ln.replace("bb", "aa") for ln in lines], mark_restart, "00000000000000aa")
    t("restart: the same session again -> FAIL", not ok)
    ok, _, _ = analyse("restart", [ln for ln in lines if "restarted with new" not in ln], mark_restart,
                       "00000000000000aa")
    t("restart: no `restarted with new credentials` -> FAIL", not ok)
    ok, _, _ = analyse("unique", lines)
    t("unique: aa and bb", ok)
    ok, _, _ = analyse("unique", lines + [lines[2]])
    t("unique: aa twice -> FAIL", not ok)
    ok, _, extra = analyse("latency", lines, session="00000000000000aa", n=3)
    t("latency before: 410/420/430 (the first, 900, skipped) -> 420.0", ok and extra == "latency_ms=420.0")
    ok, _, extra = analyse("latency", lines, session="00000000000000bb", n=3)
    t("latency after: 425/435/445 (700 skipped) -> 435.0", ok and extra == "latency_ms=435.0")
    ok, _, _ = analyse("latency", lines, session="00000000000000bb", n=4)
    t("latency: too few lines -> FAIL", not ok)
    ok, _, _ = analyse("revoked", lines, mark_revoke)
    t("revoked: lost, one 401", ok)
    ok, _, _ = analyse("revoked", lines + [lines[-1]], mark_revoke)
    t("revoked: a second 401 -> FAIL", not ok)
    ok, _, _ = analyse("revoked", lines + ["00:03:05.000: [streamwizard-live] plugin session received: session 00000000000000dd"],
                       mark_revoke)
    t("revoked: a session after the 401 -> FAIL", not ok)
    ok, _, _ = analyse("revoked", lines + ["00:03:05.000: [streamwizard-live] plugin session requested"],
                       mark_revoke)
    t("revoked: a session request after the 401 -> FAIL", not ok)
    ok, _, _ = analyse("revoked", lines[:mark_revoke + 1], mark_revoke)
    t("revoked: no 401 yet -> FAIL", not ok)
    ok, _, _ = analyse("revoked", lines + [
        "00:03:01.100: [streamwizard-live] source 'swl-exchange-source': plugin token refused (401)"], mark_revoke)
    t("revoked: the source's status line is not a second 401", ok)
    ev = parse_events(["23:59:59.000: [streamwizard-live] plugin connection lost",
                       "00:00:01.000: [streamwizard-live] plugin token refused (401)"])
    t("time of day keeps increasing over midnight", ev[1][1] - ev[0][1] == 2.0)
    secret = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
    t("scan: swlp_", scan_text("token swlp_abc", []) == ["`swlp_`"])
    t("scan: literal secret (as base64 and hex too)",
      all("a literal secret" in scan_text(f"x {v} y", secret_variants(secret), shapes=False)
          for v in secret_variants(secret)))
    t("scan: a secret-shaped string", scan_text(f"secret {secret}", [], True) == [
        "a 43-character base64url string (secret-shaped)"])
    t("scan: a uuid, a 64-hex hash and plain text are clean",
      scan_text("id 0f5c2c1e-1111-4222-8333-944445555666 sha " + "ab" * 32 + " plugin session received", []) == [])
    return res


def cmd_self_test(_a):
    res = self_test()
    for name, passed in res:
        print(f"{'ok' if passed else 'FAIL'}: {name}")
    bad = sum(1 for _, p in res if not p)
    print(f"self-test: {len(res) - bad}/{len(res)} passed")
    return 1 if bad else 0


def main(argv):
    p = argparse.ArgumentParser(prog="exchange_check", description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("setup")
    s = sub.add_parser("wait-live")
    s.add_argument("--timeout", type=float, default=60)
    s = sub.add_parser("hygiene")
    s.add_argument("--skip-config", action="store_true")
    s = sub.add_parser("analyse")
    s.add_argument("kind", choices=("first", "restart", "unique", "latency", "revoked"))
    s.add_argument("--log", required=True)
    s.add_argument("--from-line", type=int, default=0)
    s.add_argument("--session")
    s.add_argument("--source", default=SOURCE)
    s.add_argument("--n", type=int, default=3)
    s.add_argument("--dev", action="store_true", help="dev sessions: no `plugin session received` lines")
    s = sub.add_parser("lookup-secret")
    s.add_argument("--session", required=True)
    s.add_argument("--env-file", required=True)
    s.add_argument("--api", required=True)
    s.add_argument("--out", required=True)
    s = sub.add_parser("scan")
    s.add_argument("--secrets", help="file with literal secrets, one per line")
    s.add_argument("--label", default="stdin")
    sub.add_parser("self-test")
    a = p.parse_args(argv)
    if a.cmd == "analyse":
        return cmd_analyse(a)
    if a.cmd == "scan":
        return cmd_scan(a)
    if a.cmd == "lookup-secret":
        return cmd_lookup_secret(a)
    if a.cmd == "self-test":
        return cmd_self_test(a)
    rig = _rig()
    try:
        if a.cmd == "hygiene":
            cmd_hygiene(a)
        else:
            import asyncio

            asyncio.run({"setup": cmd_setup, "wait-live": cmd_wait_live}[a.cmd](a))
    except rig.Failure as e:
        print(rig.redact(f"[rig] FAIL: {e}"), file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
