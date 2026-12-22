#!/usr/bin/env bash
# SWIRL-26 plugin connection test on Windows. Idle part (default): an OBS with three idle
# StreamWizard sources produces only heartbeats. Live part (--live): a phone
# stream for the key makes the sources live within a fraction of a second
# and frames are counted.
#
# Usage: scripts/obs-plugin/windows-plugin-test.sh [--no-build] [--keep-stack] [--live]
#   --no-build     use the existing BUILD_DIR/dist (default: cross-build first)
#   --keep-stack   leave the plugin test stack running at the end
#   --live         start a phone/emulator stream for the account's output key
#                  to <this PC>:7100 while the sources wait (see
#                  plugins/obs/README.md); checks live state and frames
#   SWL_PLUGIN_TEST_WAIT_S=<s>   how long the sources stay (default 35, live 180)
#   SWL_WIN_DIR, BUILD_DIR, OBS_DIR, SWL_INGEST_ENV_FILE, SWL_PLUGIN_TEST_USER
#                                see the other scripts
#
# Steps: build; portable OBS setup + fresh config + plugin; the plugin test
# stack up (project swl-plugin-test only) and a fresh dev session (the
# account's real output key); start the portable OBS (own PID); over
# obs-websocket create swl-real-a and swl-real-b (real key, two slots) and
# swl-bogus (unknown key); wait; close that OBS; check
#   - the OBS log: offline, offline, unknown key for the three sources, the
#     shim's client stats line;
#   - the ingest's `plugin stats` lines for this session: no DATA, and every
#     10 s interval after the last subscription change about 2 in and 4
#     out (a heartbeat every 5 s: PROBE in, reply + FEED_STATE out; one
#     heartbeat may fall on either side of an interval's end);
#   - the ingest's totals equal the client's;
# then bring the stack down. Never prints a secret or key; touches no other
# OBS and no other container.
set -euo pipefail

SWL_LOG_TAG=plugin-test
# shellcheck source=scripts/obs-plugin/windows-common.sh
. "$(dirname "${BASH_SOURCE[0]}")/windows-common.sh"

build=1
keep_stack=0
live=0
for arg in "$@"; do
  case "$arg" in
    --no-build) build=0 ;;
    --keep-stack) keep_stack=1 ;;
    --live) live=1 ;;
    -h | --help) sed -n '2,29p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done
if [ "$live" = 1 ]; then
  WAIT_S="${SWL_PLUGIN_TEST_WAIT_S:-180}"
else
  WAIT_S="${SWL_PLUGIN_TEST_WAIT_S:-35}"
fi
PORTABLE="$REPO_ROOT/scripts/obs-plugin/windows-portable-obs.sh"
STACK="$REPO_ROOT/scripts/obs-plugin/plugin-test-stack.sh"
SECRETS="$REPO_ROOT/infra/docker/plugin-test/.secrets"
LOG_COPY="$BUILD_DIR/plugin-test-obs.log"
INGEST_LOG_COPY="$BUILD_DIR/plugin-test-ingest.log"
KEYS_WIN="$WIN_TEST_DIR/swl-output-keys.txt"
EXE_WIN=""

obs_pid=""
stop_result=""
stop_obs() {
  [ -n "$obs_pid" ] || return 0
  local out
  out="$(swl_ps obs_process.ps1 -Action stop -Exe "$EXE_WIN" -ObsPid "$obs_pid" -GraceS 20)" || {
    echo "$out"
    swl_log "WARNING: stopping PID $obs_pid failed"
  }
  grep -v '^stop=' <<<"$out" || true
  stop_result="$(sed -n 's/^stop=//p' <<<"$out")"
  swl_log "OBS PID $obs_pid stopped: ${stop_result:-unknown}"
  obs_pid=""
}
cleanup() {
  stop_obs
  rm -f "$KEYS_WIN" "$SECRETS/output-keys.txt"
  if [ "$keep_stack" = 0 ]; then
    "$STACK" down >/dev/null 2>&1 || swl_log "WARNING: stack down failed"
  fi
}
trap cleanup EXIT

obs_log() {
  local f
  f="$(ls -t "$PORTABLE_CONFIG"/logs/*.txt 2>/dev/null | head -n1 || true)"
  [ -n "$f" ] && tr -d '\r' <"$f"
}

fail() {
  swl_log "FAIL: $*"
  stop_obs
  if [ -n "$(obs_log)" ]; then
    swl_log "--- last 60 lines of the OBS log ---"
    obs_log | tail -n 60
  fi
  exit 1
}

# --- 1. build, portable OBS, plugin, stack, session -------------------------
if [ "$build" = 1 ]; then
  "$REPO_ROOT/scripts/obs-plugin/windows-cross-build.sh"
fi
"$PORTABLE" setup
EXE_WIN="$(swl_winpath "$PORTABLE_EXE")"
"$PORTABLE" reset-config
"$PORTABLE" install
"$STACK" up
# After reset-config: the dev connection goes into the fresh config.
"$STACK" session
session_id="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))[0]["session_id"])' \
  "$SECRETS/plugin-sessions.json")"
ingest_id="$("$STACK" id)"
[ -n "$ingest_id" ] || fail "no ingest container"
mkdir -p "$WIN_TEST_DIR"
install -m 0600 "$SECRETS/output-keys.txt" "$KEYS_WIN"

# --- 2. OBS with three sources ----------------------------------------------
swl_ps obs_process.ps1 -Action preflight -Exe "$EXE_WIN" -Port "$SWL_WS_PORT" ||
  swl_die "preflight failed: the portable OBS runs already or port $SWL_WS_PORT is taken"
start_out="$(swl_ps obs_process.ps1 -Action start -Exe "$EXE_WIN")" || swl_die "start failed: $start_out"
obs_pid="$(sed -n 's/^pid=\([0-9][0-9]*\)$/\1/p' <<<"$start_out")"
[ -n "$obs_pid" ] || swl_die "no PID from start: $start_out"
swl_log "started the portable OBS: PID $obs_pid"
if [ "$live" = 1 ]; then
  swl_log ">>> start the phone/emulator stream now (ingest UDP 7100, the account's stream key); the sources wait $WAIT_S s"
fi
if ! swl_ps plugin_test.ps1 -Port "$SWL_WS_PORT" -ObsPid "$obs_pid" -KeysFile "$(swl_winpath "$KEYS_WIN")" -WaitS "$WAIT_S"; then
  fail "websocket steps failed"
fi
stop_obs
[ "$stop_result" = graceful ] || swl_log "WARNING: OBS did not exit gracefully ($stop_result)"
# One more ingest stats interval, so the totals include the last datagrams.
sleep 11

# --- 3. checks ----------------------------------------------------------------
all_log="$(obs_log)"
[ -n "$all_log" ] || fail "no OBS log"
printf '%s\n' "$all_log" >"$LOG_COPY"
docker logs "$ingest_id" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' >"$INGEST_LOG_COPY"
swl_log "logs: $LOG_COPY, $INGEST_LOG_COPY"

grep -F "[$MODULE]" <<<"$all_log" | grep -vE "loaded: plugin" | sed 's/^/[plugin-test] obs log: /'
if grep -qiE "[a-f0-9]{64}|secret" <<<"$(grep -F "[$MODULE]" <<<"$all_log")"; then
  fail "the OBS log shows something like a key or a secret"
fi
if [ "$live" = 1 ]; then
  utc_offset_s="$(powershell.exe -NoProfile -NonInteractive -Command '[int][TimeZoneInfo]::Local.GetUtcOffset((Get-Date)).TotalSeconds' | tr -d '\r')"
  python3 -I - "$LOG_COPY" "$INGEST_LOG_COPY" "$utc_offset_s" <<'PY' || fail "live checks failed"
import re, sys
from datetime import datetime, timedelta, timezone

obs_path, ingest_path, offset_s = sys.argv[1:4]
obs = open(obs_path).read().splitlines()
ingest = open(ingest_path).read().splitlines()
ok = True
def check(cond, msg):
    global ok
    print(f"[plugin-test] {'ok' if cond else 'FAIL'}: {msg}")
    ok = ok and cond
live_lines = [l for l in ingest if "plugin feed live" in l]
check(bool(live_lines), "the ingest saw the phone feed go live")
for name in ("swl-real-a", "swl-real-b"):
    lines = [l for l in obs if f"[streamwizard-live] source '{name}': live" in l]
    check(bool(lines), f"{name}: live")
    counts = [l for l in lines if "frames," in l]
    check(bool(counts), f"{name}: frames counted ({counts[-1].split(': ', 2)[-1] if counts else 'none'})")
    if live_lines and lines:
        t0 = datetime.fromisoformat(live_lines[0].split()[0].replace("Z", "+00:00"))
        hms = lines[0].split(": ")[0]
        local = datetime.strptime(hms, "%H:%M:%S.%f").time()
        tz = timezone(timedelta(seconds=int(offset_s)))
        t1 = datetime.combine(t0.astimezone(tz).date(), local, tz)
        delay = (t1 - t0).total_seconds()
        check(-0.5 < delay < 1.0, f"{name}: live in OBS {delay * 1000:.0f} ms after the ingest's first frame")
check(not any("source 'swl-bogus': live" in l for l in obs), "swl-bogus never live")
sys.exit(0 if ok else 1)
PY
  swl_log "PASS (live)"
  exit 0
fi
for want in "source 'swl-real-a': offline" "source 'swl-real-b': offline" "source 'swl-bogus': unknown key"; do
  grep -qF "[$MODULE] $want" <<<"$all_log" || fail "OBS log lacks '$want'"
done
stats_line="$(grep -F "[$MODULE] client stats:" <<<"$all_log" | tail -n1)"
[ -n "$stats_line" ] || fail "no client stats line in the OBS log"

python3 -I - "$INGEST_LOG_COPY" "$session_id" "$stats_line" <<'PY' || fail "ingest checks failed"
import re, sys
from datetime import datetime

log_path, sid, client_line = sys.argv[1:4]
lines = open(log_path).read().splitlines()

def ts(line):
    return datetime.fromisoformat(line.split()[0].replace("Z", "+00:00"))

def fields(line):
    return {k: v for k, v in re.findall(r"(\w+)=(\S+)", line)}

mine = [l for l in lines if f"plugin={sid}" in l]
applied = [(ts(l), int(fields(l).get("slots", "0"))) for l in mine if "plugin subscriptions applied" in l]
stats = [(ts(l), fields(l)) for l in mine if "plugin stats" in l]
full = [t for t, n in applied if n == 3]
if not full or not stats:
    sys.exit(f"no 3-slot set applied ({len(full)}) or no plugin stats ({len(stats)}) for {sid}")
# The steady window: from the 3-slot set until the next change (the
# sources being destroyed at OBS shutdown).
last_set = max(full)
later = [t for t, _ in applied if t > last_set]
next_change = min(later) if later else None
tot_in = sum(int(f["d_datagrams_in"]) for _, f in stats)
tot_out = sum(int(f["d_datagrams_out"]) for _, f in stats)
frames = sum(int(f["d_frames_out"]) for _, f in stats)
steady = [f for t, f in stats
          if (t - last_set).total_seconds() >= 10 and (next_change is None or t <= next_change)]
for t, f in stats:
    print(f"[plugin-test] ingest plugin stats {t.time()}: in {f['d_datagrams_in']} out {f['d_datagrams_out']} "
          f"frames {f['d_frames_out']} retransmits {f['d_retransmits']} slots {f['slots']}")
m = re.search(r"datagrams in (\d+) out (\d+).*heartbeats (\d+), feed states (\d+), subscribe parts (\d+), frames (\d+)", client_line)
if not m:
    sys.exit("cannot parse the client stats line")
c_in, c_out, c_hb, c_fs, c_parts, c_frames = map(int, m.groups())
print(f"[plugin-test] client: in {c_in} out {c_out}, heartbeats {c_hb}, feed states {c_fs}, "
      f"subscribe parts {c_parts}, frames {c_frames}")
print(f"[plugin-test] ingest totals: in {tot_in} out {tot_out}, frames {frames}; steady intervals {len(steady)}")
ok = True
def check(cond, msg):
    global ok
    print(f"[plugin-test] {'ok' if cond else 'FAIL'}: {msg}")
    ok = ok and cond
check(frames == 0 and c_frames == 0, "no media (0 frames)")
check(len(steady) >= 2, f"at least 2 steady 10 s intervals ({len(steady)})")
# A heartbeat every 5 s: PROBE in, reply + FEED_STATE out, so 2 in and 4 out
# per 10 s interval. The heartbeat timer and the ingest's stats timer start
# together, so a heartbeat can land just before or just after an interval's
# end (SWIRL-211: OBS 33.0.3 gave 1 in, then 2; 32.1.1 gives 2, 2): allow
# one heartbeat of shift per interval and over the whole steady window.
s_in = [int(f["d_datagrams_in"]) for f in steady]
s_out = [int(f["d_datagrams_out"]) for f in steady]
check(all(1 <= i <= 3 and o == 2 * i for i, o in zip(s_in, s_out)) and abs(sum(s_in) - 2 * len(steady)) <= 1,
      f"steady 10 s intervals: about 2 in, 4 out each (in {s_in}, out {s_out}; heartbeat every 5 s)")
check(all(int(f["d_retransmits"]) == 0 for _, f in stats), "no retransmits")
check(c_out == c_hb + c_parts, f"client sent only heartbeats and subscribe parts ({c_out} = {c_hb} + {c_parts})")
check(tot_in == c_out, f"ingest in {tot_in} == client out {c_out}")
# Answers to the sets of the shutdown can arrive after the client stopped.
check(0 <= tot_out - c_in <= 6, f"ingest out {tot_out} ~ client in {c_in}")
sys.exit(0 if ok else 1)
PY

swl_log "PASS"
