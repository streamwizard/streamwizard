#!/usr/bin/env python3
# Stale (SWIRL-410): ingest_output_keys.label was removed; feeds take the ingest key's label. Rigs are unused, not fixed.
"""SWIRL-230: the rig user's feeds (ingest_output_keys rows) in the LOCAL
Supabase, for scripts/obs-plugin/rig-feed-picker-test.sh. Uses
scripts/dev/rig-user.py's PostgREST client (service role, local only) and
touches only rows of --user (which must be rig-<id>@local.test).

  rig-feed-db.py --user U prepare          feed A active with its label, one
                                           feed B (made if missing) active
  rig-feed-db.py --user U set <id> label=<text> | active=true|false
  rig-feed-db.py --user U secrets <file>   append every output key and stream
                                           key of U to <file> (0600)
  rig-feed-db.py --user U cleanup          delete feed B, restore feed A

Never prints a key; ids are row ids (not secrets).
"""

import importlib.util
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
B_LABEL = "swl-feed-test B"


def rig_user():
    path = os.path.join(os.path.dirname(HERE), "dev", "rig-user.py")
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("rig_user", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main(argv):
    if len(argv) < 3 or argv[0] != "--user" or not re.fullmatch(r"rig-[a-z0-9-]+@local\.test", argv[1]):
        sys.exit(__doc__)
    user, cmd, args = argv[1], argv[2], argv[3:]
    ru = rig_user()
    auth = ru.load_auth_helper()
    st = auth.supabase_status(os.environ.get("SWL_SUPABASE_DIR") or auth.default_supabase_dir())
    base = st["API_URL"].rstrip("/")
    auth.require_local(base, "the Supabase API_URL")
    api = ru.Api(base, st["SERVICE_ROLE_KEY"])
    uid = ru.user_id(api, user)
    if not uid:
        sys.exit(f"no user {user}")
    rows = api.ok("GET", f"/rest/v1/ingest_output_keys?select=id,key_id,label,is_active&user_id=eq.{uid}"
                         "&order=created_at.asc&order=id.asc")
    a_rows = [r for r in rows if r["label"] != B_LABEL]
    b_rows = [r for r in rows if r["label"] == B_LABEL]
    if not a_rows:
        sys.exit("the rig user has no output key (rig.sh user)")
    a = ([r for r in a_rows if r["is_active"]] or a_rows)[0]
    A_LABEL = ru.OUTPUT_KEY_LABEL
    if cmd == "prepare":
        api.ok("PATCH", f"/rest/v1/ingest_output_keys?id=eq.{a['id']}", {"is_active": True, "label": A_LABEL},
               prefer="return=minimal")
        if b_rows:
            api.ok("PATCH", f"/rest/v1/ingest_output_keys?id=eq.{b_rows[0]['id']}", {"is_active": True},
                   prefer="return=minimal")
        else:
            api.ok("POST", "/rest/v1/ingest_output_keys",
                   {"user_id": uid, "key_id": a["key_id"], "output_key": os.urandom(32).hex(), "label": B_LABEL},
                   prefer="return=minimal")
        print(f"ok: feed A {a['id']} ({A_LABEL}), feed B ({B_LABEL}) active")
    elif cmd == "set" and len(args) == 2 and re.fullmatch(r"[0-9a-f-]{36}", args[0]):
        field, _, value = args[1].partition("=")
        if field == "label":
            body = {"label": value}
        elif field == "active" and value in ("true", "false"):
            body = {"is_active": value == "true"}
        else:
            sys.exit(f"bad change {args[1]!r}")
        if args[0] not in {r["id"] for r in rows}:
            sys.exit(f"{args[0]} is not a feed of {user}")
        api.ok("PATCH", f"/rest/v1/ingest_output_keys?id=eq.{args[0]}", body, prefer="return=minimal")
        print(f"ok: feed {args[0]}: {args[1]}")
    elif cmd == "secrets" and len(args) == 1:
        outs = api.ok("GET", f"/rest/v1/ingest_output_keys?select=output_key&user_id=eq.{uid}")
        keys = api.ok("GET", f"/rest/v1/ingest_stream_keys?select=stream_key&user_id=eq.{uid}")
        fd = os.open(args[0], os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a") as f:
            for v in [o["output_key"] for o in outs] + [k["stream_key"] for k in keys]:
                f.write(v + "\n")
        print(f"ok: {len(outs)} output key(s) and {len(keys)} stream key(s) of {user} written (not shown)")
    elif cmd == "cleanup":
        for b in b_rows:
            api.ok("DELETE", f"/rest/v1/ingest_output_keys?id=eq.{b['id']}", prefer="return=minimal")
        api.ok("PATCH", f"/rest/v1/ingest_output_keys?id=eq.{a['id']}", {"is_active": True, "label": A_LABEL},
               prefer="return=minimal")
        print(f"ok: {len(b_rows)} feed B row(s) deleted, feed A restored")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
