#!/usr/bin/env python3
"""Local stand-in for rest-api's ingest-node routes and the old ingest-control
(SWIRL-165, SWIRL-421).

The Rust ingest opens, ends and reports every session at rest-api with its
node key (crates/ingest/src/control.rs). This stand-in answers those calls
so the plugin test stack can take an SRT sender without the real control
plane:

  POST /api/ingest-nodes/sessions   {"protocol", "stream_key", "remote_ip"}
        -> 201 {"session_id": <fresh uuid>, "user_id": <fixed local uuid>,
                "output_keys": [...]} when the stream key matches, else 403
  POST /api/ingest-nodes/sessions/<id>/end  -> 200 {} (404 unknown id)
  POST /api/ingest-nodes/session-stats      -> 202 {} (the 30 s batches)
  POST /api/ingest-nodes/me/ws-token        -> 404 (no ws-server here; the
        ingest backs off and drops its 1 s stats frames)
  GET  /api/ingest-nodes/live-sessions/<id> -> 404 {"revoked": true} (no phone
        sessions; the ingest takes only this 404 as rest-api's answer)
  GET  /internal/active-sessions -> 200 {"active": <sessions opened and not
        ended>} (ingest-control's; swl-ingest.sh asks the Rust ingest's
        `ingest health --json` instead since SWIRL-427)

The old stack's ingest-media still talks to ingest-control (the stream-server
test runs it next to the Rust ingest), so these stay too, as before:

  POST /internal/authorize      {"protocol", "stream_key", "remote_ip"}
        -> 200 {"session_id", "user_id", "output_keys"}, else 403
  POST /internal/session-stats  -> 200 {}
  POST /internal/session-end    {"session_id"} -> 200 {}

Every call needs the one key from the secrets file, as the node key
(`Authorization: Bearer <key>`) or as ingest-control's shared secret
(`x-ingest-secret: <key>`); 401 otherwise. One log line per call, never a
key or request body.

Usage (stdlib only; run with python3 -I):
  control-standin.py --secrets-file FILE --keys-file FILE
        [--bind 127.0.0.1] [--port 8787] [--ready-file FILE]
  control-standin.py --self-test

  --secrets-file  0600 file, two lines: the node key (also the shared
                  secret), then the stream key
  --keys-file     0600 file, the output keys to hand out, one per line
  --bind          address to listen on (default 127.0.0.1; the plugin test
                  container reaches the host as host.docker.internal)
  --ready-file    written (0600, empty) once listening
"""

import argparse
import hmac
import json
import os
import re
import stat
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

USER_ID = "00000000-0000-4000-8000-0000000051f1"
MAX_BODY = 64 * 1024
PREFIX = "/api/ingest-nodes/"
END_RE = re.compile(r"sessions/([0-9a-f-]{36})/end")


def read_private(path, want_lines=None):
    """Lines of a file that only its owner can read."""
    st = os.stat(path)
    if st.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        sys.exit(f"error: {path} must not be readable by others (chmod 600)")
    lines = [l.strip() for l in open(path, encoding="utf-8") if l.strip()]
    if want_lines is not None and len(lines) < want_lines:
        sys.exit(f"error: {path} needs {want_lines} non-empty line(s)")
    return lines


def make_server(bind, port, node_key, stream_key, output_keys, log=print):
    sessions = {}  # session id -> rows received
    open_ids = set()
    lock = threading.Lock()
    bearer = ("Bearer " + node_key).encode()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_):  # the default logs the client; we log ourselves
            pass

        def reply(self, code, body=None):
            data = json.dumps(body if body is not None else {}).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def authorized(self, call):
            given = self.headers.get("Authorization", "").encode()
            secret = self.headers.get("x-ingest-secret", "").encode()
            if hmac.compare_digest(given, bearer) or hmac.compare_digest(secret, node_key.encode()):
                return True
            log(f"[control-standin] {call}: 401 bad node key")
            self.reply(401)
            return False

        def do_POST(self):
            if self.path.startswith(PREFIX):
                call = self.path[len(PREFIX):].rstrip("/")
            elif self.path.startswith("/internal/"):
                call = "internal/" + self.path[len("/internal/"):].rstrip("/")
            else:
                call = ""
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = -1
            if not 0 <= n <= MAX_BODY:
                log(f"[control-standin] {call or 'unknown'}: 400 bad length")
                return self.reply(400)
            raw = self.rfile.read(n)
            if not self.authorized(call or "unknown"):
                return None
            try:
                body = json.loads(raw or b"{}")
                if not isinstance(body, dict):
                    raise ValueError
            except ValueError:
                log(f"[control-standin] {call}: 400 bad json")
                return self.reply(400)
            if call in ("sessions", "internal/authorize"):
                name, ok = ("open", 201) if call == "sessions" else ("authorize", 200)
                key = body.get("stream_key")
                if isinstance(key, str) and hmac.compare_digest(key.encode(), stream_key.encode()):
                    sid = str(uuid.uuid4())
                    with lock:
                        sessions[sid] = 0
                        open_ids.add(sid)
                    log(f"[control-standin] {name}: {ok} session {sid} protocol={body.get('protocol')} "
                        f"output_keys={len(output_keys)}")
                    return self.reply(ok, {"session_id": sid, "user_id": USER_ID, "output_keys": output_keys})
                log(f"[control-standin] {name}: 403 protocol={body.get('protocol')} "
                    f"({'no stream key' if key is None else 'stream key does not match'})")
                return self.reply(403)
            if call == "internal/session-stats":
                return self.reply(200)
            if call == "internal/session-end":
                sid = body.get("session_id")
                with lock:
                    open_ids.discard(sid)
                log(f"[control-standin] session-end: 200 session {sid}")
                return self.reply(200)
            if call == "session-stats":
                rows = body.get("rows") if isinstance(body.get("rows"), list) else []
                with lock:
                    for r in rows:
                        sid = r.get("session_id") if isinstance(r, dict) else None
                        if sid in sessions:
                            sessions[sid] += 1
                log(f"[control-standin] session-stats: 202 {len(rows)} row(s)")
                return self.reply(202)
            m = END_RE.fullmatch(call)
            if m:
                sid = m.group(1)
                with lock:
                    known = sid in sessions
                    open_ids.discard(sid)
                log(f"[control-standin] session-end: {200 if known else 404} session {sid}")
                return self.reply(200 if known else 404)
            if call == "me/ws-token":
                log("[control-standin] ws-token: 404 (no ws-server)")
                return self.reply(404, {"error": "No ws-server in this environment"})
            log("[control-standin] unknown call: 404")
            return self.reply(404)

        def do_GET(self):
            if self.path.startswith(PREFIX + "live-sessions/"):
                if self.authorized("live-session"):
                    self.reply(404, {"error": "Session not found", "revoked": True})
                return
            if self.path != "/internal/active-sessions":
                return self.reply(404)
            if not self.authorized("active-sessions"):
                return
            with lock:
                n = len(open_ids)
            self.reply(200, {"active": n})

    srv = ThreadingHTTPServer((bind, port), Handler)
    srv.daemon_threads = True
    return srv


def self_test():
    import http.client

    keys = ["out-key-AAAA-1111", "out-key-BBBB-2222"]
    logs = []
    srv = make_server("127.0.0.1", 0, "s3cret-value", "stream-key-XYZ", keys, log=logs.append)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    def call(path, body, key="s3cret-value"):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        h = {"Content-Type": "application/json"}
        if key is not None:
            h["Authorization"] = "Bearer " + key
        if body is None:
            c.request("GET", path, headers=h)
        else:
            c.request("POST", path, json.dumps(body), h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, json.loads(data or b"{}")

    ok = True

    def check(name, cond):
        nonlocal ok
        print(f"  {'ok  ' if cond else 'FAIL'} {name}")
        ok &= bool(cond)

    open_path = PREFIX + "sessions"
    st, a = call(open_path, {"protocol": "srt", "stream_key": "stream-key-XYZ"})
    check("open with the right key: 201", st == 201)
    check("session id is a uuid", st == 201 and str(uuid.UUID(a["session_id"])) == a["session_id"])
    check("user id is fixed", a.get("user_id") == USER_ID)
    check("output keys returned", a.get("output_keys") == keys)
    st2, a2 = call(open_path, {"protocol": "srt", "stream_key": "stream-key-XYZ"})
    check("a second open gets a fresh session id", st2 == 201 and a2["session_id"] != a["session_id"])
    check("wrong stream key: 403", call(open_path, {"protocol": "srt", "stream_key": "nope"})[0] == 403)
    check("no stream key: 403", call(open_path, {"protocol": "srt"})[0] == 403)
    check("wrong node key: 401", call(open_path, {"stream_key": "stream-key-XYZ"}, "bad")[0] == 401)
    check("no node key: 401", call(open_path, {"stream_key": "stream-key-XYZ"}, None)[0] == 401)
    check("two open", call("/internal/active-sessions", None) == (200, {"active": 2}))
    rows = {"rows": [{"session_id": a["session_id"], "protocol": "srt"}]}
    check("stats batch: 202", call(PREFIX + "session-stats", rows)[0] == 202)
    check("end: 200", call(f"{PREFIX}sessions/{a['session_id']}/end", {"last_bitrate_kbps": 1})[0] == 200)
    check("after an end: 1 open", call("/internal/active-sessions", None) == (200, {"active": 1}))
    check("unknown end: 404", call(f"{PREFIX}sessions/{uuid.uuid4()}/end", {})[0] == 404)
    check("active-sessions without key: 401", call("/internal/active-sessions", None, None)[0] == 401)
    check("ws-token: 404", call(PREFIX + "me/ws-token", {})[0] == 404)
    check("live session lookup: 404", call(PREFIX + "live-sessions/0123456789abcdef", None)[0] == 404)
    check("unknown path: 404", call(PREFIX + "other", {})[0] == 404)

    # ingest-media's calls, with the shared secret.
    def legacy(path, body, secret="s3cret-value"):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        h = {"Content-Type": "application/json", "x-ingest-secret": secret}
        c.request("POST", path, json.dumps(body), h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, json.loads(data or b"{}")

    st, la = legacy("/internal/authorize", {"protocol": "srt", "stream_key": "stream-key-XYZ"})
    check("legacy authorize: 200", st == 200 and la.get("output_keys") == keys)
    check("legacy bad secret: 401", legacy("/internal/authorize", {"stream_key": "stream-key-XYZ"}, "bad")[0] == 401)
    check("legacy stats: 200", legacy("/internal/session-stats", {"session_id": la["session_id"]})[0] == 200)
    check("legacy session counts as open", call("/internal/active-sessions", None) == (200, {"active": 2}))
    check("legacy end: 200", legacy("/internal/session-end", {"session_id": la["session_id"]})[0] == 200)
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    c.request("GET", "/internal/active-sessions", headers={"x-ingest-secret": "s3cret-value"})
    r = c.getresponse()
    check("active-sessions with the shared secret", (r.status, json.loads(r.read())) == (200, {"active": 1}))
    c.close()
    srv.shutdown()
    text = "\n".join(logs)
    check("a log line per call", len(logs) >= 9)
    check("log has no key", not any(s in text for s in ["stream-key-XYZ", "s3cret-value", *keys]))
    print("self-test " + ("passed" if ok else "FAILED"))
    return 0 if ok else 1


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--secrets-file")
    ap.add_argument("--keys-file")
    ap.add_argument("--bind", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--ready-file")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        sys.exit(self_test())
    if not args.secrets_file or not args.keys_file:
        ap.error("--secrets-file and --keys-file are required")
    node_key, stream_key = read_private(args.secrets_file, 2)[:2]
    output_keys = read_private(args.keys_file)
    srv = make_server(args.bind, args.port, node_key, stream_key, output_keys,
                      log=lambda s: print(s, flush=True))
    print(f"[control-standin] listening on {args.bind}:{srv.server_address[1]}, "
          f"{len(output_keys)} output key(s)", flush=True)
    if args.ready_file:
        fd = os.open(args.ready_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        os.close(fd)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
