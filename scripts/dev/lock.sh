#!/usr/bin/env bash
# Advisory locks for the things parallel test runs on one machine share.
#
# Every worktree of this repository sees the same locks: they live in the
# git common dir (.git/swl-locks), not in a worktree. A lock is a note that
# says who holds a resource, for what, and until when. Nothing enforces it:
# check `status` before touching a shared resource and take the lock first.
#
# Resources:
#   obs      the test OBS (%USERPROFILE%\swl, websocket 4466), its
#            config and the plugin installed in it
#   stack    the Docker ingest / plugin test stacks and the fixed host ports
#            7000, 7001, 8888, 9000 (start, stop, restart, rebuild)
#   restapi  the local rest-api / Supabase stack: restarts, migrations,
#            resets, seed changes (normal API calls need no lock)
#   s24      the S24 (adb, app installs, phone tests)
#   main     merging into main and testing main in the main checkout
#   user-a   local test user swirl46-a@local.test (its stream key): fake-phone
#   user-b   and session runs against the local rest-api; swirl46-b@local.test
#
# No lock any more: `heavy` (timing runs). The rule was dropped on
# 2026-11-26; take/wait/give/steal on it print a note and exit 0.
#
# No lock: a test rig (scripts/dev/rig.sh). It has its own ingest, its own
# ephemeral host ports and its own test user, so fake-phone and session runs
# in a rig need none of `stack`, `user-a`, `user-b`. `status` lists the rigs
# that are up.
#
# Usage:
#   scripts/dev/lock.sh status
#   scripts/dev/lock.sh take <resource> --by <ticket> --for "<what>" [--minutes N]
#   scripts/dev/lock.sh wait <resource> --by <ticket> --for "<what>" [--minutes N] [--timeout MIN]
#   scripts/dev/lock.sh give <resource> --by <ticket>
#   scripts/dev/lock.sh steal <resource> --by <ticket> --for "<what>" [--minutes N]
#
# take   fails (exit 1) and prints the holder when someone else holds it.
#        The same --by refreshes its own lock.
# wait   polls every 30 s until the resource is free, then takes it
#        (default timeout 180 min, exit 2 on timeout).
# give   releases; refuses another holder's lock.
# steal  takes over a lock only when it is STALE: more than 60 min past
#        its own end time. Tell the old holder.
# --minutes is how long you expect to need it (default 60). Take it again
# with the same --by to extend.
set -u

RESOURCES="obs stack restapi s24 main user-a user-b"
GRACE_MIN=60

common=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --git-common-dir 2>/dev/null) || {
  echo "lock.sh: not inside a git repository" >&2; exit 3; }
case "$common" in /*) ;; *) common="$(cd "$(dirname "${BASH_SOURCE[0]}")" && cd "$common" && pwd)";; esac
DIR="$common/swl-locks"
mkdir -p "$DIR"
MUTEX="$DIR/.mutex"

die() { echo "lock.sh: $*" >&2; exit 3; }
valid() { for r in $RESOURCES; do [ "$r" = "$1" ] && return 0; done; return 1; }
now() { date +%s; }
fmt() { date -d "@$1" '+%Y-%m-%d %H:%M'; }

field() { sed -n "s/^$2=//p" "$1" 2>/dev/null | head -1; }

describe() { # file -> one line
  local f=$1 by what since until n state
  by=$(field "$f" by); what=$(field "$f" for); since=$(field "$f" since); until=$(field "$f" until)
  n=$(now)
  if [ "$n" -gt $((until + GRACE_MIN * 60)) ]; then state="STALE"
  elif [ "$n" -gt "$until" ]; then state="overdue"
  else state="held"; fi
  echo "$state by $by since $(fmt "$since") until $(fmt "$until"): $what"
}

is_stale() { local until; until=$(field "$1" until); [ "$(now)" -gt $((until + GRACE_MIN * 60)) ]; }

cmd=${1:-status}; shift || true

if [ "$cmd" = "status" ]; then
  any=0
  for r in $RESOURCES; do
    f="$DIR/$r.lock"
    if [ -f "$f" ]; then printf '%-8s %s\n' "$r" "$(describe "$f")"; any=1
    else printf '%-8s free\n' "$r"; fi
  done
  # The running test rigs (scripts/dev/rig.sh): they need no lock, this line
  # only shows what is up. Skipped when docker does not answer in 3 s.
  if rigs=$(timeout 3 docker ps --filter label=com.docker.compose.project \
      --format '{{.Label "com.docker.compose.project"}}' 2>/dev/null); then
    rigs=$(printf '%s\n' "$rigs" | grep '^swl-rig-' | sort -u | tr '\n' ' ')
    echo "Rigs running (scripts/dev/rig.sh, no lock needed): ${rigs:-none}"
  fi
  exit 0
fi

res=${1:-}; shift || true
# `heavy` (timing and long measurement runs) was a lock until 2026-11-26.
# A caller that still names it gets a note and
# exit 0, not an error.
if [ "$res" = heavy ]; then
  case "$cmd" in
    take|wait|give|steal)
      echo "heavy: no longer a lock (rule dropped on 2026-11-26); nothing to $cmd"; exit 0;;
  esac
fi
valid "$res" || die "unknown resource '$res' (one of: $RESOURCES)"
by=""; what=""; minutes=60; timeout=180
while [ $# -gt 0 ]; do
  case "$1" in
    --by) by=$2; shift 2;;
    --for) what=$2; shift 2;;
    --minutes) minutes=$2; shift 2;;
    --timeout) timeout=$2; shift 2;;
    *) die "unknown option $1";;
  esac
done
[ -n "$by" ] || die "--by <ticket> is required (e.g. --by SWIRL-145)"
case "$minutes$timeout" in *[!0-9]*) die "--minutes and --timeout take whole minutes";; esac
f="$DIR/$res.lock"

write_lock() {
  local tmp="$f.tmp.$$" n; n=$(now)
  { echo "by=$by"; echo "for=${what:-unspecified}"; echo "since=$n"; echo "until=$((n + minutes * 60))"
    echo "cwd=$PWD"; } > "$tmp" && mv -f "$tmp" "$f"
}

try_take() { # 0 taken, 1 held by someone else
  exec 9>"$MUTEX"; flock 9
  if [ -f "$f" ] && [ "$(field "$f" by)" != "$by" ]; then
    flock -u 9; return 1
  fi
  write_lock; flock -u 9; return 0
}

case "$cmd" in
  take)
    if try_take; then echo "$res: taken by $by for $minutes min"; exit 0; fi
    echo "$res: $(describe "$f")"
    is_stale "$f" && echo "(stale: 'steal' is allowed; tell the old holder)"
    exit 1;;
  wait)
    deadline=$(( $(now) + timeout * 60 ))
    until try_take; do
      [ "$(now)" -ge "$deadline" ] && { echo "$res: still $(describe "$f") after $timeout min"; exit 2; }
      sleep 30
    done
    echo "$res: taken by $by for $minutes min"; exit 0;;
  give)
    exec 9>"$MUTEX"; flock 9
    if [ ! -f "$f" ]; then echo "$res: already free"; exit 0; fi
    holder=$(field "$f" by)
    if [ "$holder" != "$by" ]; then flock -u 9; echo "$res: held by $holder, not $by; not released"; exit 1; fi
    rm -f "$f"; flock -u 9; echo "$res: released by $by"; exit 0;;
  steal)
    exec 9>"$MUTEX"; flock 9
    if [ -f "$f" ] && [ "$(field "$f" by)" != "$by" ] && ! is_stale "$f"; then
      flock -u 9; echo "$res: $(describe "$f") (not stale, not stolen)"; exit 1
    fi
    old=$( [ -f "$f" ] && field "$f" by )
    write_lock; flock -u 9
    echo "$res: taken by $by${old:+ (was held by $old, stale)}"; exit 0;;
  *) die "unknown command '$cmd' (status, take, wait, give, steal)";;
esac
