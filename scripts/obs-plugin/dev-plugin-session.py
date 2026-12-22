#!/usr/bin/env python3
"""A fresh one-shot dev plugin session (SWIRL-26/133/172), shared by
scripts/obs-plugin/plugin-test-stack.sh `session` and scripts/dev/rig.sh
`obs up` (SWIRL-215).

  printf '%s' '<JSON array of output keys>' | python3 -I dev-plugin-session.py \
      --sessions-file F --dev-connection F --ingest HOST:PORT --latency-ms N \
      [--keys-file F] [--tag NAME]

The output keys come on stdin only (never on a command line). Writes, each
0600 through a temp file and a rename (a reader never sees half a file):

  --sessions-file    the ingest's SWL_PLUGIN_DEV_SESSIONS: one entry with a
                     random 64-bit session id, a random 32-byte secret, the
                     output keys, latency_ms and created_at (now, UTC; the
                     ingest takes only entries created after it started)
  --dev-connection   the plugin's dev-connection.json: ingest, session id,
                     secret, latency_ms (one budget for both ends, SWIRL-133)
  --keys-file        optional: the output keys, one per line (for a harness)

Prints one line: the session id, the number of keys, the ingest address,
the latency and created_at. Never a key or the secret.
"""

import argparse
import base64
import json
import os
import sys
from datetime import datetime, timezone


def write(path, text):
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--sessions-file", required=True)
    ap.add_argument("--dev-connection", required=True)
    ap.add_argument("--ingest", required=True, help="HOST:PORT the plugin connects to")
    ap.add_argument("--latency-ms", type=int, required=True)
    ap.add_argument("--keys-file")
    ap.add_argument("--tag", default="plugin-stack", help="log prefix")
    a = ap.parse_args()

    keys = json.loads(sys.stdin.read() or "[]")
    if not isinstance(keys, list) or not all(isinstance(k, str) for k in keys):
        sys.exit("unexpected output key query result")
    sid = 0
    while sid == 0:
        sid = int.from_bytes(os.urandom(8), "big")
    session_id = f"{sid:016x}"
    secret = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")
    # SWIRL-172: the ingest derives only entries created after it started.
    created_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    write(a.sessions_file,
          json.dumps([{"session_id": session_id, "secret": secret, "output_keys": keys,
                       "latency_ms": a.latency_ms, "created_at": created_at}]))
    if a.keys_file:
        write(a.keys_file, "".join(k + "\n" for k in keys))
    write(a.dev_connection, json.dumps({"ingest": a.ingest, "session_id": session_id, "secret": secret,
                                        "latency_ms": a.latency_ms}, indent=2) + "\n")
    print(f"[{a.tag}] session {session_id}: {len(keys)} output key(s) of the account, "
          f"plugin -> {a.ingest}, latency {a.latency_ms} ms, created {created_at}")


if __name__ == "__main__":
    main()
