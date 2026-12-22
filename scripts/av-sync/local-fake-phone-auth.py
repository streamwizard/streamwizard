#!/usr/bin/env python3
"""Fake-phone credentials from the LOCAL Supabase (SWIRL-27, local only).

  eval "$(python3 -I scripts/av-sync/local-fake-phone-auth.py --export-fd 3 3>&1 >/dev/null)"
  python3 -I scripts/av-sync/local-fake-phone-auth.py        (check only)

With --export-fd N it writes shell export lines for these to file
descriptor N only (the line above captures fd 3 and evals it, so they are
set in the calling shell); without it, it only checks that it works:

  SWL_ACCESS_TOKEN   a fresh access token of the local user (Supabase Auth)
  SWL_STREAM_KEY     that user's stream key: the one whose active output key
                     is the user's first (by created_at), i.e. the key the
                     plugin test stack's session uses (plugin-test-stack.sh
                     `session` takes output keys in the same order)
  SWL_REST_API_URL   http://localhost:8080 unless already set (must be local)

What the fake phone (`cargo run -p ingest --example fake-phone`) needs.

How (no password needed):
  1. `supabase status -o env` in the StreamWizard checkout (SWL_SUPABASE_DIR,
     default: ../streamwizard next to this repo's main worktree) gives the
     local API URL, the anon key and the service-role key. The API URL must
     be on localhost / 127.0.0.1, otherwise the helper stops.
  2. Read-only select on the local DB container (SWL_SUPABASE_DB, default
     supabase_db_streamwizard): the user's e-mail and stream key, by
     public.users.name (--user, default SWL_PLUGIN_TEST_USER or
     swirl46-a@local.test).
  3. Auth admin API generate_link (magiclink, nothing is sent) and
     /auth/v1/verify with its token hash: a normal sign-in, so the token is
     a real session that the rest-api's getUser accepts. Side effect: one
     new auth session (and refresh token) for the user in the local DB,
     like any sign-in.

Nothing secret is printed or written to disk: stdout and stderr carry only
the log (at most a 4-character key prefix); the export lines go only to
the descriptor named by --export-fd, which must not be a terminal. Never
use this against anything but the local stack.
"""

import argparse
import json
import os
import shlex
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def log(msg):
    print(f"[local-auth] {msg}", file=sys.stderr)


def die(msg):
    log(f"FAIL: {msg}")
    sys.exit(1)


def require_local(url, what):
    host = urllib.parse.urlsplit(url).hostname
    if host not in LOCAL_HOSTS:
        die(f"{what} is not local ({host!r}); this helper only talks to the local stack")


def default_supabase_dir():
    here = os.path.dirname(os.path.abspath(__file__))
    repo = os.path.dirname(os.path.dirname(here))
    candidates = [os.path.join(os.path.dirname(repo), "streamwizard")]
    try:
        out = subprocess.run(["git", "-C", repo, "worktree", "list", "--porcelain"], capture_output=True,
                             text=True, check=True).stdout
        main = out.splitlines()[0].removeprefix("worktree ").strip()
        candidates.append(os.path.join(os.path.dirname(main), "streamwizard"))
    except (subprocess.CalledProcessError, IndexError, FileNotFoundError):
        pass
    for c in candidates:
        if os.path.isfile(os.path.join(c, "supabase", "config.toml")):
            return c
    die("no StreamWizard checkout with supabase/config.toml found; set SWL_SUPABASE_DIR")


def supabase_status(project_dir):
    try:
        p = subprocess.run(["supabase", "status", "-o", "env"], cwd=project_dir, capture_output=True, text=True,
                           timeout=120)
    except FileNotFoundError:
        die("supabase CLI not found")
    except subprocess.TimeoutExpired:
        die("supabase status timed out")
    if p.returncode != 0:
        # stderr of the CLI carries no keys; keep only its last line.
        die(f"supabase status failed in {project_dir}: {(p.stderr.strip().splitlines() or ['?'])[-1]}")
    env = {}
    for line in p.stdout.splitlines():
        k, sep, v = line.partition("=")
        if sep:
            env[k.strip()] = v.strip().strip('"')
    for k in ("API_URL", "ANON_KEY", "SERVICE_ROLE_KEY"):
        if not env.get(k):
            die(f"supabase status has no {k} (is the local stack running?)")
    return env


SQL = r"""
begin read only;
select json_build_object(
  'email', a.email,
  'stream_key', (
    select s.stream_key
      from public.ingest_output_keys o
      join public.ingest_stream_keys s on s.id = o.key_id
     where o.user_id = u.id and o.is_active and s.is_active
     order by o.created_at
     limit 1))
  from public.users u
  join auth.users a on a.id = u.id
 where u.name = :'user';
commit;
"""


def user_row(db, user):
    p = subprocess.run(["docker", "exec", "-i", db, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-At",
                        "-v", "ON_ERROR_STOP=1", "-v", f"user={user}", "-f", "-"],
                       input=SQL, capture_output=True, text=True)
    if p.returncode != 0:
        die(f"read-only query on {db} failed (is the local Supabase running?)")
    rows = [l for l in p.stdout.splitlines() if l.strip()]
    if not rows:
        die(f"no local user named {user!r} (public.users.name)")
    if len(rows) > 1:
        die(f"{len(rows)} local users named {user!r}")
    row = json.loads(rows[0])
    if not row.get("email"):
        die(f"local user {user!r} has no e-mail in auth.users")
    if not row.get("stream_key"):
        die(f"local user {user!r} has no active stream key with an active output key")
    return row


def post_json(url, body, headers):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        # The error body of GoTrue has a code and a message, no secrets.
        try:
            err = json.loads(e.read() or b"{}")
            detail = err.get("error_code") or err.get("code") or ""
            msg = err.get("msg") or err.get("message") or err.get("error_description") or ""
        except ValueError:
            detail, msg = "", ""
        die(f"{urllib.parse.urlsplit(url).path}: HTTP {e.code} {detail} {msg}".rstrip())
    except urllib.error.URLError as e:
        die(f"{urllib.parse.urlsplit(url).path}: {e.reason}")


def sign_in(api, anon, service, email):
    link = post_json(f"{api}/auth/v1/admin/generate_link", {"type": "magiclink", "email": email},
                     {"apikey": service, "Authorization": f"Bearer {service}"})
    token_hash = link.get("hashed_token") or (link.get("properties") or {}).get("hashed_token")
    if not token_hash:
        die("generate_link returned no hashed_token")
    session = post_json(f"{api}/auth/v1/verify", {"type": "magiclink", "token_hash": token_hash},
                        {"apikey": anon})
    token = session.get("access_token")
    if not token:
        die("verify returned no access token")
    return token, session.get("expires_in")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--user", default=os.environ.get("SWL_PLUGIN_TEST_USER", "swirl46-a@local.test"),
                    help="local user (public.users.name); default SWL_PLUGIN_TEST_USER or swirl46-a@local.test")
    ap.add_argument("--export-fd", type=int, metavar="N",
                    help="write the export lines to this file descriptor (not 0-2, not a terminal); "
                         "without it nothing is exported")
    args = ap.parse_args()
    out = None
    if args.export_fd is not None:
        if args.export_fd <= 2:
            die("--export-fd must be 3 or higher (stdout and stderr are for the log)")
        try:
            if os.isatty(args.export_fd):
                die(f"fd {args.export_fd} is a terminal; capture it (3>&1 inside $(...))")
            out = os.fdopen(args.export_fd, "w")
        except OSError:
            die(f"fd {args.export_fd} is not open")

    rest = os.environ.get("SWL_REST_API_URL") or "http://localhost:8080"
    require_local(rest, "SWL_REST_API_URL")
    project = os.environ.get("SWL_SUPABASE_DIR") or default_supabase_dir()
    st = supabase_status(project)
    api = st["API_URL"].rstrip("/")
    require_local(api, "the Supabase API_URL")
    row = user_row(os.environ.get("SWL_SUPABASE_DB", "supabase_db_streamwizard"), args.user)
    token, expires_in = sign_in(api, st["ANON_KEY"], st["SERVICE_ROLE_KEY"], row["email"])
    log(f"local token for {args.user!r} (expires in {expires_in} s), stream key {row['stream_key'][:4]}…, "
        f"rest-api {rest}")
    if out is None:
        log("ok (no --export-fd: nothing exported)")
        return
    with out:
        out.write(f"export SWL_ACCESS_TOKEN={shlex.quote(token)}\n")
        out.write(f"export SWL_STREAM_KEY={shlex.quote(row['stream_key'])}\n")
        out.write(f"export SWL_REST_API_URL={shlex.quote(rest)}\n")
    log(f"exported SWL_ACCESS_TOKEN, SWL_STREAM_KEY, SWL_REST_API_URL to fd {args.export_fd}")


if __name__ == "__main__":
    main()
