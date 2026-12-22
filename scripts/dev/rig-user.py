#!/usr/bin/env python3
# Stale (SWIRL-410): ingest_output_keys.label was removed; feeds take the ingest key's label. Rigs are unused, not fixed.
"""The test user of one rig, in the LOCAL Supabase only (SWIRL-214).

  python3 -I scripts/dev/rig-user.py --name rig-<id>@local.test
  python3 -I scripts/dev/rig-user.py --name rig-<id>@local.test --export-fd 3 3>&1 >/dev/null

Makes sure the user exists and can stream, then prints only its name on
stdout. Idempotent: a second run changes nothing but the plan grant's
updated_at. Each step is what the real code does, through the same APIs:

  1. auth user: Supabase Auth admin API `POST /auth/v1/admin/users` (e-mail
     confirmed, no password). The `on_auth_user_created` trigger
     (handle_new_user) then writes public.users with name = the e-mail,
     which is what `local-fake-phone-auth.py --user` looks up.
  2. plan: upsert into public.user_subscriptions (plan cloud_obs_1080p_30,
     status active, on conflict user_id,plan_id), as web-admin's grant does
     (upsertSubscriptionGrant). The rest-api opens live sessions only for a
     stream key whose owner holds a cloud_obs plan.
  3. stream key: insert into public.ingest_stream_keys if the user has no
     active one, and
  4. output key: insert into public.ingest_output_keys for that stream key
     if it has no active one, as the dashboard's createIngestKey does
     (32 random bytes as hex, here from os.urandom).

Steps 2 to 4 go through PostgREST with the service-role key, the client the
dashboard's admin actions use (createAdminClient); the rest-api has no
endpoint that makes keys. Nothing is deleted or changed for other users:
--name must look like rig-<id>@local.test.

The API URL and service-role key come from `supabase status -o env` in the
StreamWizard checkout (as local-fake-phone-auth.py finds it); a non-local
API URL stops the helper. With --export-fd N it writes
`export SWL_OUTPUT_KEY=...` (the user's first active output key whose
stream key is active, by created_at: the pair local-fake-phone-auth.py
picks) to fd N only, which must not be a terminal. No key value is ever
printed: stdout carries the name, stderr the log (at most a 4-character
prefix).

With --login-token-fd N (SWIRL-299, the rig emulator's debug sign-in) it
also writes a fresh magic-link token hash for the user to fd N: Auth admin
API `generate_link` (type magiclink, nothing is sent), as
local-fake-phone-auth.py signs in. One use; the app redeems it with
verifyEmailOtp(MAGIC_LINK, tokenHash). Never printed.
"""

import argparse
import datetime
import importlib.util
import json
import os
import re
import shlex
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PLAN_ID = "cloud_obs_1080p_30"
NAME_RE = re.compile(r"^rig-[a-z0-9][a-z0-9-]{0,39}@local\.test$")
STREAM_KEY_LABEL = "SWIRL-214 rig"
OUTPUT_KEY_LABEL = "OBS output"
GRANT_NOTE = "SWIRL-214 test rig (local)"


def log(msg):
    print(f"[rig-user] {msg}", file=sys.stderr)


def die(msg):
    log(f"FAIL: {msg}")
    sys.exit(1)


def load_auth_helper():
    """local-fake-phone-auth.py: its local-stack lookup and checks."""
    path = os.path.join(os.path.dirname(HERE), "av-sync", "local-fake-phone-auth.py")
    # No __pycache__ next to it in the repo.
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("local_fake_phone_auth", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class Api:
    def __init__(self, base, service_key):
        self.base = base
        self.key = service_key

    def call(self, method, path, body=None, prefer=None):
        """(status, parsed JSON). Error bodies are never logged whole: a
        PostgREST error detail can echo the row's values."""
        headers = {"apikey": self.key, "Authorization": f"Bearer {self.key}", "Content-Type": "application/json"}
        if prefer:
            headers["Prefer"] = prefer
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            try:
                err = json.loads(e.read() or b"{}")
            except ValueError:
                err = {}
            return e.code, err
        except urllib.error.URLError as e:
            die(f"{method} {urllib.parse.urlsplit(self.base + path).path}: {e.reason}")

    def ok(self, method, path, body=None, prefer=None):
        status, out = self.call(method, path, body, prefer)
        if status >= 300:
            code = (out or {}).get("code") or (out or {}).get("error_code") or ""
            die(f"{method} {urllib.parse.urlsplit(path).path}: HTTP {status} {code}".rstrip())
        return out


def q(v):
    return urllib.parse.quote(v, safe="")


def user_id(api, name):
    rows = api.ok("GET", f"/rest/v1/users?select=id&name=eq.{q(name)}")
    if len(rows) > 1:
        die(f"{len(rows)} local users named {name!r}")
    return rows[0]["id"] if rows else None


def ensure_user(api, name):
    uid = user_id(api, name)
    if uid:
        return uid, False
    status, out = api.call("POST", "/auth/v1/admin/users", {"email": name, "email_confirm": True})
    if status >= 300:
        code = (out or {}).get("error_code") or (out or {}).get("code") or ""
        if code == "email_exists":
            die(f"an auth user {name!r} exists without a public.users row named so; fix it by hand")
        die(f"auth admin create user: HTTP {status} {code}".rstrip())
    # The trigger runs in the same transaction; this is only a guard.
    for _ in range(20):
        uid = user_id(api, name)
        if uid:
            return uid, True
        time.sleep(0.2)
    die(f"auth user {name!r} made, but no public.users row appeared (handle_new_user trigger?)")


def ensure_plan(api, uid):
    now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")
    api.ok("POST", "/rest/v1/user_subscriptions?on_conflict=user_id,plan_id",
           {"user_id": uid, "plan_id": PLAN_ID, "status": "active", "grant_note": GRANT_NOTE,
            "current_period_end": None, "updated_at": now},
           prefer="resolution=merge-duplicates,return=minimal")


def ensure_keys(api, uid):
    made = []
    keys = api.ok("GET", f"/rest/v1/ingest_stream_keys?select=id&user_id=eq.{uid}&is_active=eq.true"
                         "&order=created_at.asc")
    if keys:
        key_id = keys[0]["id"]
    else:
        rows = api.ok("POST", "/rest/v1/ingest_stream_keys?select=id",
                      {"user_id": uid, "stream_key": os.urandom(32).hex(), "label": STREAM_KEY_LABEL},
                      prefer="return=representation")
        key_id = rows[0]["id"]
        made.append("stream key")
    outs = api.ok("GET", f"/rest/v1/ingest_output_keys?select=id&key_id=eq.{key_id}&is_active=eq.true")
    if not outs:
        api.ok("POST", "/rest/v1/ingest_output_keys",
               {"user_id": uid, "key_id": key_id, "output_key": os.urandom(32).hex(), "label": OUTPUT_KEY_LABEL},
               prefer="return=minimal")
        made.append("output key")
    return made


def first_output_key(api, uid):
    rows = api.ok("GET", "/rest/v1/ingest_output_keys?select=output_key,ingest_stream_keys!inner(is_active)"
                         f"&user_id=eq.{uid}&is_active=eq.true&ingest_stream_keys.is_active=eq.true"
                         "&order=created_at.asc&limit=1")
    if not rows:
        die("the user has no active output key on an active stream key")
    return rows[0]["output_key"]


def open_fd(fd, flag):
    """A writable file for fd (None stays None): 3 or higher, open, not a terminal."""
    if fd is None:
        return None
    if fd <= 2:
        die(f"{flag} must be 3 or higher (stdout and stderr are for the name and the log)")
    try:
        if os.isatty(fd):
            die(f"fd {fd} is a terminal; capture it (3>&1 inside $(...))")
        return os.fdopen(fd, "w")
    except OSError:
        die(f"fd {fd} is not open")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name", required=True, help="rig-<id>@local.test (public.users.name and e-mail)")
    ap.add_argument("--export-fd", type=int, metavar="N",
                    help="write `export SWL_OUTPUT_KEY=...` to this file descriptor (not 0-2, not a terminal)")
    ap.add_argument("--login-token-fd", type=int, metavar="N",
                    help="write a fresh magic-link token hash to this file descriptor (not 0-2, not a terminal)")
    args = ap.parse_args()
    if not NAME_RE.match(args.name):
        die(f"--name must look like rig-<id>@local.test, got {args.name!r}")
    out = open_fd(args.export_fd, "--export-fd")
    token_out = open_fd(args.login_token_fd, "--login-token-fd")

    auth = load_auth_helper()
    project = os.environ.get("SWL_SUPABASE_DIR") or auth.default_supabase_dir()
    st = auth.supabase_status(project)
    base = st["API_URL"].rstrip("/")
    auth.require_local(base, "the Supabase API_URL")
    api = Api(base, st["SERVICE_ROLE_KEY"])

    uid, created = ensure_user(api, args.name)
    ensure_plan(api, uid)
    made = ensure_keys(api, uid)
    what = ("new user" if created else "existing user") + (", made " + " and ".join(made) if made else "")
    log(f"{args.name}: {what}; plan {PLAN_ID} active")
    if out is not None:
        key = first_output_key(api, uid)
        with out:
            out.write(f"export SWL_OUTPUT_KEY={shlex.quote(key)}\n")
        log(f"exported SWL_OUTPUT_KEY ({key[:4]}…) to fd {args.export_fd}")
    if token_out is not None:
        link = api.ok("POST", "/auth/v1/admin/generate_link", {"type": "magiclink", "email": args.name})
        token_hash = (link or {}).get("hashed_token") or ((link or {}).get("properties") or {}).get("hashed_token")
        if not token_hash:
            die("generate_link returned no hashed_token")
        with token_out:
            token_out.write(token_hash + "\n")
        log(f"wrote a login token hash to fd {args.login_token_fd}")
    print(args.name)


if __name__ == "__main__":
    main()
