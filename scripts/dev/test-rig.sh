#!/usr/bin/env bash
# SWIRL-214: tests of scripts/dev/rig.sh without Docker, Supabase or a
# network: docker is a stub (SWL_RIG_DOCKER) that logs every call, lock.sh
# is a stub (SWL_RIG_LOCK_SH), the secrets dir is a temp dir
# (SWL_RIG_SECRETS_ROOT). Checks: rig id from the branch and from --id /
# SWL_RIG_ID, sanitising, refusing an empty id; the project name; that every
# compose call names only this rig's project and file, that no call
# publishes a fixed host port and the compose file publishes only ephemeral
# 127.0.0.1 ports; up (secrets dir modes, build jobs,
# --no-build); down and --purge (only this rig's dir and image); list (only
# swl-rig-* projects); phone (credentials only through the environment,
# defaults); argument errors. The rig OBS (SWIRL-215): CPU block picking
# (free, taken, own rig, lists, none left, overrides, two rigs at once under
# the flock), obs.env / dev-connection.json / sessions file contents and
# modes, no output key or password in any argv or output, the compose
# calls of obs up / exec / logs / down, no published port in the obs
# service, purge scope (images, recordings), dev-plugin-session.py.
#
# Usage: scripts/dev/test-rig.sh [--keep]
# Runs in a temp dir (kept with --keep). Exit 0 when every test passed.
# Starts no container and talks to nothing.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
RIG="$HERE/rig.sh"
COMPOSE_FILE="$REPO_ROOT/infra/docker/rig/docker-compose.yml"
keep=0
for a in "$@"; do
  case "$a" in
    --keep) keep=1 ;;
    -h | --help) awk 'NR > 1 && /^#/ { print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    *) echo "unknown argument $a" >&2; exit 2 ;;
  esac
done
T="$(mktemp -d "${TMPDIR:-/tmp}/rig-test.XXXXXX")"
[ "$keep" = 1 ] || trap 'rm -rf "$T"' EXIT
pass=0
failn=0
ok() { echo "  ok   $*"; pass=$((pass + 1)); }
bad() { echo "  FAIL $*"; failn=$((failn + 1)); }
check() { # check <label> <command...>
  local label="$1"
  shift
  if "$@" >"$T/last.out" 2>&1; then ok "$label"; else bad "$label"; sed 's/^/       | /' "$T/last.out" | tail -n 15; fi
}

# The docker stub: one line per call (its argv), answers like docker would
# for the calls rig.sh makes. Never sees a secret value: the test checks that.
# Running OBS containers (SWIRL-215) are lines "<cid> <project> <cpuset>" in
# $STUB_OBS (a file shared by parallel runs); `compose ... up ... obs` adds
# one (after a short pause, so two unlocked picks would collide).
cat >"$T/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_LOG"
args=" $* "
proj="$(sed -n 's/.* compose -p \([^ ]*\) .*/\1/p' <<<"$args")"
case "$args" in
  *" compose "*" build obs "*) echo "OBS_BUILD" >>"$STUB_LOG" ;;
  *" compose "*" build "*) echo "JOBS=${SWL_RIG_CARGO_JOBS-unset}" >>"$STUB_LOG" ;;
  *" compose "*" run "*" phone "*)
    echo "PHONE_ENV token=${SWL_ACCESS_TOKEN:+set} key=${SWL_STREAM_KEY:+set}" >>"$STUB_LOG" ;;
  *" compose "*" up "*" obs "*)
    echo "CPUSET=${SWL_RIG_OBS_CPUSET-unset}" >>"$STUB_LOG"
    sleep "${STUB_UP_SLEEP:-0}"
    [ -z "${STUB_OBS:-}" ] || { grep -v " $proj " "$STUB_OBS" 2>/dev/null >"$STUB_OBS.tmp" || true
      echo "cid-$proj $proj ${SWL_RIG_OBS_CPUSET:-}" >>"$STUB_OBS.tmp"; mv "$STUB_OBS.tmp" "$STUB_OBS"; } ;;
  *" compose "*" ps -q --status running obs "*)
    [ -n "${STUB_OBS:-}" ] && grep -q " $proj " "$STUB_OBS" 2>/dev/null && echo "cid-$proj" ;;
  *" compose "*" ps -q obs "*) [ -n "${STUB_OBS:-}" ] && grep -q " $proj " "$STUB_OBS" 2>/dev/null && echo "cid-$proj" ;;
  *" compose "*" exec -T obs rig "*) [ "${STUB_EXEC_RC:-0}" = 0 ] || exit "$STUB_EXEC_RC" ;;
  *" compose "*" ps -q --status running ingest "*) [ "${STUB_RUNNING:-1}" = 1 ] && echo cid0 ;;
  *" compose "*" ps -q ingest "*) echo cid0 ;;
  *" compose "*" logs "*) echo "ingest-1 | INFO plugin connections listening (UDP)" ;;
  *" compose "*" port --protocol udp ingest 7100 "*) echo 127.0.0.1:49152 ;;
  *" compose "*" port --protocol udp ingest 9100 "*) echo 127.0.0.1:49153 ;;
  *" compose "*" port --protocol udp ingest 7001 "*) echo 127.0.0.1:49154 ;;
  " image inspect "*) exit "${STUB_IMAGE_RC:-0}" ;;
  " ps -q --filter label=com.docker.compose.service=obs "*)
    [ -z "${STUB_OBS:-}" ] || awk '{ print $1 }' "$STUB_OBS" 2>/dev/null ;;
  " inspect --format "*)
    cid="${*: -1}"
    line="$(awk -v c="$cid" '$1 == c { print $2 "|" $3 }' "${STUB_OBS:-/dev/null}" 2>/dev/null)"
    case "$cid" in cidb-obs) line="swl-rig-b|14-19" ;; esac
    [ -n "$line" ] || exit 1
    case "$args" in
      *"com.docker.compose.project"*) echo "$line" ;;
      *) echo "${line#*|}" ;;
    esac ;;
  " ps --filter "*)
    printf 'swl-rig-b|swl-rig-b-ingest-1|Up 1 minute|127.0.0.1:49200->7100/udp|ingest|cidb\n'
    printf 'swl-rig-b|swl-rig-b-obs-1|Up 1 minute||obs|cidb-obs\n'
    printf 'swl-plugin-test|swl-plugin-test-ingest-1|Up 2 hours|127.0.0.1:7001->7001/udp|ingest|cidp\n'
    printf 'swl-rig-a|swl-rig-a-ingest-1|Up 3 minutes|127.0.0.1:49100->7100/udp|ingest|cida\n'
    printf 'swl-ingest-local|swl-ingest-local-ingest-1|Up 1 hour|0.0.0.0:7000->7000/udp|ingest|cidl\n'
    ;;
esac
exit 0
EOF
chmod +x "$T/docker"
# rig-user.py stand-in: the name on stdout; with --export-fd N a fake output
# key (SECRET-3: must never reach a docker argv) on that fd.
cat >"$T/rig-user.py" <<'EOF'
import os, sys
args = sys.argv[1:]
name = args[args.index("--name") + 1]
if "--export-fd" in args:
    fd = int(args[args.index("--export-fd") + 1])
    with os.fdopen(fd, "w") as f:
        f.write("export SWL_OUTPUT_KEY=outkey-SECRET-3-0123456789abcdef\n")
print(name)
EOF
cat >"$T/lock-free" <<'EOF'
#!/usr/bin/env bash
printf 'obs      free\nheavy    free\n'
EOF
cat >"$T/lock-heavy" <<'EOF'
#!/usr/bin/env bash
printf 'obs      free\nheavy    held by SWIRL-1 since 2026-11-26 20:00 until 2026-11-26 21:00: run\n'
EOF
chmod +x "$T/lock-free" "$T/lock-heavy"
touch "$T/env.local"
mkdir -p "$T/fixture"

export SWL_RIG_DOCKER="$T/docker" SWL_RIG_LOCK_SH="$T/lock-free" SWL_RIG_SECRETS_ROOT="$T/secrets"
export SWL_INGEST_ENV_FILE="$T/env.local" SWL_RIG_USER_PY="$T/rig-user.py" SWL_RIG_CPU_LOCK_DIR="$T" SWL_RIG_NPROC=32
unset SWL_RIG_ID SWL_ACCESS_TOKEN SWL_STREAM_KEY CARGO_BUILD_JOBS SWL_RIG_REST_API_URL SWL_RIG_FIXTURE_DIR STUB_OBS
unset SWL_RIG_OBS_CPUS SWL_RIG_OBS_RESERVED_CPUS SWL_RIG_PHONE_NAME SWL_PLUGIN_SESSION_LATENCY_MS SWL_SRT_EGRESS_LATENCY_MS

# rig <log name> <rig.sh args...>: run rig.sh with a fresh stub log.
rig() {
  export STUB_LOG="$T/$1.log"
  shift
  : >"$STUB_LOG"
  "$RIG" "$@"
}
# project_of <log>: the project names in compose calls, one per line.
project_of() { sed -n 's/^compose -p \([^ ]*\) .*/\1/p' "$1" | sort -u; }

echo "== syntax"
check "bash -n rig.sh" bash -n "$RIG"
check "bash -n test-rig.sh" bash -n "$HERE/test-rig.sh"
check "sh -n rig-srt-pull" sh -n "$REPO_ROOT/infra/docker/rig/rig-srt-pull"
check "rig-user.py parses" python3 -I -c 'import ast, sys; ast.parse(open(sys.argv[1]).read())' "$HERE/rig-user.py"
if command -v shellcheck >/dev/null 2>&1; then
  check "shellcheck" shellcheck -x "$RIG" "$HERE/test-rig.sh" "$REPO_ROOT/infra/docker/rig/rig-srt-pull"
else
  echo "  (shellcheck not installed: skipped)"
fi

echo "== rig id and project name"
id_case() { # id_case <want project> <env assignments...> -- <rig.sh args before the command>
  local want="$1"
  shift
  local envs=() a
  while [ $# -gt 0 ] && [ "$1" != -- ]; do envs+=("$1"); shift; done
  shift
  export STUB_LOG="$T/id.log"
  : >"$STUB_LOG"
  env ${envs[@]+"${envs[@]}"} "$RIG" "$@" status >/dev/null 2>&1 || return 1
  [ "$(project_of "$STUB_LOG")" = "$want" ]
}
check "branch swirl-214-test-rig -> swl-rig-swirl-214" id_case swl-rig-swirl-214 SWL_RIG_BRANCH=swirl-214-test-rig --
check "branch SWIRL-77 -> swl-rig-swirl-77" id_case swl-rig-swirl-77 SWL_RIG_BRANCH=SWIRL-77 --
check "branch swirl-2140 (no suffix) -> swl-rig-swirl-2140" id_case swl-rig-swirl-2140 SWL_RIG_BRANCH=swirl-2140 --
check "branch worktree-agent-AC_63 -> sanitised whole name" id_case swl-rig-worktree-agent-ac-63 SWL_RIG_BRANCH=worktree-agent-AC_63 --
check "branch feature/Foo__Bar -> swl-rig-feature-foo-bar" id_case swl-rig-feature-foo-bar SWL_RIG_BRANCH=feature/Foo__Bar --
check "--id T214_A -> swl-rig-t214-a" id_case swl-rig-t214-a SWL_RIG_BRANCH=x -- --id T214_A
check "--id=x.y -> swl-rig-x-y" id_case swl-rig-x-y SWL_RIG_BRANCH=x -- --id=x.y
check "SWL_RIG_ID=env1 -> swl-rig-env1" id_case swl-rig-env1 SWL_RIG_ID=env1 SWL_RIG_BRANCH=x --
check "--id wins over SWL_RIG_ID" id_case swl-rig-cli SWL_RIG_ID=env1 -- --id cli
long="abcdefghij-abcdefghij-abcdefghij-abcdefghij-abcdefghij"
check "a long id is cut to 40 characters, no trailing dash" \
  id_case "swl-rig-abcdefghij-abcdefghij-abcdefghij-abcdefg" SWL_RIG_BRANCH=x -- --id "$long"
check "an id cut at a dash loses the dash" \
  id_case "swl-rig-$(printf 'a%.0s' $(seq 39))" SWL_RIG_BRANCH=x -- --id "$(printf 'a%.0s' $(seq 39))-b"
check "refuses an id that is empty after sanitising (exit 2)" \
  bash -c "STUB_LOG='$T/e.log' '$RIG' --id '___' status; [ \$? = 2 ]"
check "refuses a detached HEAD without --id (exit 2)" \
  bash -c "STUB_LOG='$T/e.log' SWL_RIG_BRANCH= '$RIG' status; [ \$? = 2 ]"

echo "== compose calls stay in this rig"
mkdir -p "$T/secrets/other"
echo keep >"$T/secrets/other/file"
STUB_RUNNING=1
export STUB_RUNNING
rig all --id t1 up >/dev/null 2>&1
for c in status ports id "logs --tail 5"; do
  # shellcheck disable=SC2086
  STUB_LOG="$T/all.log" "$RIG" --id t1 $c >/dev/null 2>&1 || true
done
STUB_LOG="$T/all.log" SWL_ACCESS_TOKEN=tok-SECRET-1 SWL_STREAM_KEY=key-SECRET-2 SWL_RIG_FIXTURE_DIR="$T/fixture" \
  "$RIG" --id t1 phone --loop 2 >/dev/null 2>&1
STUB_LOG="$T/all.log" "$RIG" --id t1 down --purge >/dev/null 2>&1
check "every compose call is 'compose -p swl-rig-t1 -f infra/docker/rig/docker-compose.yml'" bash -c "
  grep '^compose' '$T/all.log' >'$T/compose.calls'
  [ -s '$T/compose.calls' ] && ! grep -v -F 'compose -p swl-rig-t1 -f $COMPOSE_FILE ' '$T/compose.calls'"
check "compose calls seen: build, up, ps, port, logs, run phone, down" bash -c "
  for w in ' build ingest' ' up -d --no-build ingest' ' ps -q ingest' ' port --protocol udp ingest 7100' ' logs --no-color' \
    ' run --rm -T --no-deps -e SWL_ACCESS_TOKEN -e SWL_STREAM_KEY phone' ' down --remove-orphans'; do
    grep -q -F -- \"\$w\" '$T/compose.calls' || { echo \"missing:\$w\"; exit 1; }
  done"
check "the other docker calls touch only swl-rig:t1 and swl-obs-rig:t1" bash -c "
  ! grep -v -E '^(compose -p swl-rig-t1 |image (inspect|rm) swl-(obs-)?rig:t1\$|JOBS=|PHONE_ENV )' '$T/all.log'"
check "no call publishes a port or names another project" bash -c "
  ! sed 's/^compose -p swl-rig-t1 //' '$T/all.log' | grep -E -- '(^| )(-p|--publish|--service-ports|-P|--project-name)( |=|\$)|swl-plugin-test|swl-ingest-local'"
check "no call stops, restarts or kills anything outside the rig" bash -c "
  ! grep -E '^(stop|restart|kill|rm|network|volume|system|builder) ' '$T/all.log'"
check "the compose file publishes only ephemeral ports on 127.0.0.1" bash -c "
  lines=\$(grep -E '^ *- \"[^\"]*:[0-9]+/(udp|tcp)\"' '$COMPOSE_FILE')
  [ \$(printf '%s\n' \"\$lines\" | wc -l) = 3 ] && ! printf '%s\n' \"\$lines\" | grep -v -E '^ *- \"127\\.0\\.0\\.1::(7100|9100|7001)/udp\"\$' \
  && ! grep -E 'network_mode|^ *ports: *\\[|published:|host_ip' '$COMPOSE_FILE'"
check "the compose file's project name and image come from rig.sh (required)" bash -c "
  grep -q '^name: \${SWL_RIG_PROJECT:?' '$COMPOSE_FILE' && [ \$(grep -c 'image: swl-rig:\${SWL_RIG_ID:?' '$COMPOSE_FILE') = 3 ]"

echo "== phone: credentials only through the environment"
check "no token or key value in any docker argv" bash -c "! grep -E 'SECRET-1|SECRET-2' '$T/all.log'"
check "the phone run got both from its environment" grep -q '^PHONE_ENV token=set key=set$' "$T/all.log"
check "phone defaults: --to ingest:7100, /fixture video and audio, then the caller's args" \
  grep -q -F -- 'phone --to ingest:7100 --video /fixture/sync.h264 --audio /fixture/sync.aac --loop 2' "$T/all.log"
STUB_LOG="$T/ph.log" SWL_ACCESS_TOKEN=t SWL_STREAM_KEY=k SWL_RIG_FIXTURE_DIR="$T/fixture" \
  "$RIG" --id t1 phone --to 10.0.0.1:7100 --video /x.h264 >/dev/null 2>&1 || true
check "the caller's --to / --video replace the defaults" bash -c "
  grep -q -F -- 'phone --to 10.0.0.1:7100 --video /x.h264' '$T/ph.log' && ! grep -q 'ingest:7100\|/fixture/' '$T/ph.log'"
check "phone refuses a rig that is not up" bash -c "
  STUB_LOG='$T/ph2.log' STUB_RUNNING=0 SWL_ACCESS_TOKEN=t SWL_STREAM_KEY=k '$RIG' --id t1 phone; [ \$? = 1 ] && ! grep -q ' run ' '$T/ph2.log'"

echo "== up"
rm -rf "$T/secrets/t2"
rig up --id t2 up >"$T/up.out" 2>&1 || true
check "up makes the secrets dir 0700 and a 0600 '[]' sessions file" bash -c "
  [ \$(stat -c %a '$T/secrets/t2') = 700 ] && [ \$(stat -c %a '$T/secrets/t2/ingest') = 700 ] \
  && [ \$(stat -c %a '$T/secrets/t2/ingest/plugin-sessions.json') = 600 ] && [ \"\$(cat '$T/secrets/t2/ingest/plugin-sessions.json')\" = '[]' ]"
check "up prints the ephemeral host ports" grep -q 'phone   udp 7100 -> 127.0.0.1:49152' "$T/up.out"
check "up: cargo jobs unset by default" grep -qx 'JOBS=' "$T/up.log"
SWL_RIG_LOCK_SH="$T/lock-heavy" rig upheavy --id t2 up >/dev/null 2>&1 || true
check "up: a held 'heavy' line in lock.sh status changes nothing (rule dropped)" grep -qx 'JOBS=' "$T/upheavy.log"
CARGO_BUILD_JOBS=4 rig upjobs --id t2 up >/dev/null 2>&1 || true
check "up: CARGO_BUILD_JOBS sets the cargo jobs" grep -qx 'JOBS=4' "$T/upjobs.log"
rig upnb --id t2 up --no-build >/dev/null 2>&1 || true
check "up --no-build does not build" bash -c "! grep -q ' build ' '$T/upnb.log' && grep -q ' up -d --no-build ingest' '$T/upnb.log'"
check "up --no-build without the image fails before starting" bash -c "
  STUB_LOG='$T/upnb2.log' STUB_IMAGE_RC=1 '$RIG' --id t2 up --no-build; rc=\$?; [ \$rc = 1 ] && ! grep -q ' up -d' '$T/upnb2.log'"
check "up refuses a missing env file" bash -c "
  STUB_LOG='$T/upenv.log' SWL_INGEST_ENV_FILE='$T/nope' '$RIG' --id t2 up; [ \$? = 1 ] && ! grep -q ' up -d' '$T/upenv.log'"

echo "== down and --purge"
mkdir -p "$T/secrets/t3/ingest"
rig down --id t3 down >/dev/null 2>&1
check "down keeps the secrets dir and the image" bash -c "[ -d '$T/secrets/t3' ] && ! grep -q '^image rm' '$T/down.log'"
rig purge --id t3 down --purge >/dev/null 2>&1
check "down --purge removes only this rig's dir" bash -c "[ ! -e '$T/secrets/t3' ] && [ -f '$T/secrets/other/file' ] && [ -d '$T/secrets/t2' ]"
check "down --purge removes only this rig's images (ingest and OBS)" bash -c "
  [ \"\$(grep '^image rm' '$T/purge.log' | tr '\n' ' ')\" = 'image rm swl-rig:t3 image rm swl-obs-rig:t3 ' ]"
check "down also removes the OBS container (profile obs, 40 s for a recording to finish)" \
  grep -q -F -- ' --profile obs down --remove-orphans --timeout 40' "$T/down.log"
check "down --purge of the t1 run above left 'other' alone" test -f "$T/secrets/other/file"

echo "== list"
rig list list >"$T/list.out" 2>&1
check "list shows the swl-rig-* projects only, sorted" bash -c "
  [ \"\$(cut -f1 '$T/list.out' | tail -n +2 | tr '\n' ' ')\" = 'swl-rig-a swl-rig-b swl-rig-b ' ]"
check "list reads only: ps with a label filter, inspect of the rig OBS" bash -c "
  [ \$(wc -l <'$T/list.log') = 2 ] && grep -q '^ps --filter label=com.docker.compose.project ' '$T/list.log' \
  && grep -q '^inspect --format {{.HostConfig.CpusetCpus}} cidb-obs\$' '$T/list.log'"
check "list shows the CPU block of a rig OBS, - for the others" bash -c "
  grep -q -P '^swl-rig-b\tswl-rig-b-obs-1\t.*\t14-19\$' '$T/list.out' && grep -q -P '^swl-rig-a\tswl-rig-a-ingest-1\t.*\t-\$' '$T/list.out' \
  && head -n 1 '$T/list.out' | grep -q -P 'PORTS\tCPUS\$'"

echo "== the rig OBS: CPU blocks (SWIRL-215)"
export STUB_OBS="$T/obs.state"
: >"$STUB_OBS"
# obs_up <log name> <id> [VAR=value...]: rig.sh --id <id> obs up --no-build.
obs_up() {
  local lg="$1" id="$2"
  shift 2
  : >"$T/$lg.log"
  STUB_LOG="$T/$lg.log" env "$@" "$RIG" --id "$id" obs up --no-build >"$T/$lg.out" 2>&1
}
cpuset_of() { sed -n 's/^CPUSET=//p' "$T/$1.log"; }
obs_up c1 o1 || true
check "nothing taken: the first block after the 8 reserved CPUs, 8-13" test "$(cpuset_of c1)" = 8-13
obs_up c2 o2 || true
check "8-13 held by swl-rig-o1: the next block, 14-19" test "$(cpuset_of c2)" = 14-19
obs_up c3 o1 || true
check "a rig's own running OBS does not hold a block against itself (o1 again: 8-13)" test "$(cpuset_of c3)" = 8-13
obs_up c4 o3 || true
obs_up c5 o4 || true
check "with 32 CPUs: 4 blocks, 8-13 14-19 20-25 26-31" bash -c "
  [ '$(cpuset_of c4)' = 20-25 ] && [ '$(cpuset_of c5)' = 26-31 ] && [ \$(wc -l <'$STUB_OBS') = 4 ]"
rc=0
obs_up c6 o5 || rc=$?
check "no block left: exit 1, names the rigs holding them, starts nothing" bash -c "
  [ $rc = 1 ] && grep -q 'no free block of 6 CPUs for the OBS of swl-rig-o5' '$T/c6.out' \
  && grep -q 'swl-rig-o1 (CPUs 8-13)' '$T/c6.out' && grep -q 'swl-rig-o4 (CPUs 26-31)' '$T/c6.out' \
  && ! grep -q ' up -d' '$T/c6.log'"
printf 'cid-x other-project 8-13\ncid-y swl-rig-y 14-19\n' >"$STUB_OBS"
obs_up c7 o7 || true
check "an OBS container of a non-rig project is not counted (8-13 free)" test "$(cpuset_of c7)" = 8-13
printf 'cid-y swl-rig-y 8-9,10-13\ncid-z swl-rig-z 15\n' >"$STUB_OBS"
obs_up c8 o8 || true
check "a cpuset list (8-9,10-13) and one CPU (15) overlap blocks: 20-25" test "$(cpuset_of c8)" = 20-25
printf 'cid-y swl-rig-y \n' >"$STUB_OBS"
rc=0
obs_up c9 o9 || rc=$?
check "another rig OBS without a cpuset holds every CPU: no block" bash -c "[ $rc = 1 ] && grep -q 'swl-rig-y (CPUs 0-31)' '$T/c9.out'"
printf 'cid-a swl-rig-a 0-3\n' >"$STUB_OBS"
obs_up c10 o10 SWL_RIG_OBS_CPUS=4 SWL_RIG_OBS_RESERVED_CPUS=0 SWL_RIG_NPROC=8 || true
check "SWL_RIG_OBS_CPUS=4, SWL_RIG_OBS_RESERVED_CPUS=0, 8 CPUs, 0-3 taken: 4-7" test "$(cpuset_of c10)" = 4-7
: >"$STUB_OBS"
rc=0
obs_up c11 o11 SWL_RIG_NPROC=12 || rc=$?
check "12 CPUs: no block of 6 fits after 8 reserved (exit 1)" bash -c "[ $rc = 1 ] && grep -q 'no block of 6 CPUs fits' '$T/c11.out'"
: >"$STUB_OBS"
( obs_up p1 op1 STUB_UP_SLEEP=0.6 ) &
pa=$!
( obs_up p2 op2 STUB_UP_SLEEP=0.6 ) &
pb=$!
wait "$pa" || true
wait "$pb" || true
check "two rigs starting together get different blocks (the pick runs under the flock)" bash -c "
  a='$(cpuset_of p1)'; b='$(cpuset_of p2)'; [ -n \"\$a\" ] && [ -n \"\$b\" ] && [ \"\$a\" != \"\$b\" ] \
  && printf '%s\n' \"\$a\" \"\$b\" | sort | tr '\n' ' ' | grep -qx '14-19 8-13 '"
check "the CPU lock file is in the lock dir (git common dir by default)" test -f "$T/swl-rig-obs-cpus.lock"

echo "== the rig OBS: secrets, files, compose calls"
: >"$STUB_OBS"
rm -rf "$T/secrets/o1"
obs_up s1 o1 || true
O="$T/secrets/o1/obs"
check "obs up writes obs.env 0600: password, output key, SRT URL with the rig's parameters" bash -c "
  [ \$(stat -c %a '$O/obs.env') = 600 ] && grep -qE '^SWIRL_RIG_WS_PASSWORD=[0-9a-f]{48}\$' '$O/obs.env' \
  && grep -qx 'SWIRL_RIG_OUTPUT_KEY=outkey-SECRET-3-0123456789abcdef' '$O/obs.env' \
  && grep -qx 'SWIRL_RIG_SRT_URL=srt://ingest:9100?streamid=outkey-SECRET-3-0123456789abcdef&latency=300000' '$O/obs.env'"
check "dev-connection.json 0600 points at ingest:7001 with a fresh session" bash -c "
  [ \$(stat -c %a '$O/conn/dev-connection.json') = 600 ] && python3 -I -c '
import json, re, sys
d = json.load(open(sys.argv[1])); s = json.load(open(sys.argv[2]))[0]
assert d[\"ingest\"] == \"ingest:7001\" and d[\"latency_ms\"] == 300 and re.fullmatch(\"[0-9a-f]{16}\", d[\"session_id\"])
assert s[\"session_id\"] == d[\"session_id\"] and s[\"secret\"] == d[\"secret\"] and s[\"output_keys\"] == [\"outkey-SECRET-3-0123456789abcdef\"]
assert s[\"latency_ms\"] == 300 and s[\"created_at\"].endswith(\"Z\")' '$O/conn/dev-connection.json' '$T/secrets/o1/ingest/plugin-sessions.json' \
  && [ \$(stat -c %a '$T/secrets/o1/ingest/plugin-sessions.json') = 600 ]"
check "the OBS dirs are 0700 (obs, conn, rec)" bash -c "
  [ \$(stat -c %a '$O') = 700 ] && [ \$(stat -c %a '$O/conn') = 700 ] && [ \$(stat -c %a '$O/rec') = 700 ]"
pw="$(sed -n 's/^SWIRL_RIG_WS_PASSWORD=//p' "$O/obs.env")"
check "no output key, password or SRT URL in any docker argv or rig.sh output" bash -c "
  ! grep -l -e 'SECRET-3' -e '$pw' -e 'streamid=outkey' '$T'/c*.log '$T'/c*.out '$T'/p*.log '$T'/p*.out '$T'/s1.log '$T'/s1.out"
check "rig.sh shows the key's 4-character prefix at most" grep -q 'output key outk\.\.\.,' "$T/s1.out"
check "obs up: compose up of obs only (profile obs, new container), then the driver's ready" bash -c "
  grep -q -F -- 'compose -p swl-rig-o1 -f $COMPOSE_FILE --profile obs up -d --no-build --force-recreate --no-deps obs' '$T/s1.log' \
  && grep -q -F -- ' --profile obs exec -T obs rig ready --timeout 120' '$T/s1.log'"
check "obs up: real-time scheduling for the OBS, from root inside its container" bash -c "
  grep -q -F -- ' --profile obs exec -T -u 0 obs sh -c ' '$T/s1.log' && grep -q 'chrt -a -r -p 1' '$T/s1.log' \
  && grep -q 'real-time scheduling (SCHED_RR 1)' '$T/s1.out'"
obs_up s1rt o1 SWL_RIG_OBS_RT=0 || true
check "obs up with SWL_RIG_OBS_RT=0: no chrt call" bash -c "
  ! grep -q 'chrt' '$T/s1rt.log' && grep -q 'real-time scheduling for the OBS is off' '$T/s1rt.out'"
rc=0
STUB_RUNNING=0 obs_up s2 o1 || rc=$?
check "obs up refuses a rig that is not up (nothing started)" bash -c "[ $rc = 1 ] && ! grep -q ' up -d' '$T/s2.log'"
rc=0
STUB_IMAGE_RC=1 obs_up s3 o1 || rc=$?
check "obs up --no-build without the image fails before starting" bash -c "[ $rc = 1 ] && ! grep -q ' up -d' '$T/s3.log'"
rc=0
STUB_EXEC_RC=1 obs_up s4 o1 || rc=$?
check "obs up fails when obs-websocket does not answer" bash -c "[ $rc = 1 ] && grep -q 'did not come up' '$T/s4.out'"
rig s5 --id o1 obs up >/dev/null 2>&1 || true
check "obs up (no --no-build) builds the OBS image first" bash -c "
  grep -q -F -- ' --profile obs build obs' '$T/s5.log' && [ \$(grep -n OBS_BUILD '$T/s5.log' | cut -d: -f1) -lt \$(grep -n ' up -d' '$T/s5.log' | cut -d: -f1) ]"
echo "cid-swl-rig-o1 swl-rig-o1 8-13" >"$STUB_OBS"
rig s6 --id o1 obs exec scene + wait-live --timeout 30 >/dev/null 2>&1 || true
rig s7 --id o1 obs logs --tail 5 >/dev/null 2>&1 || true
rig s8 --id o1 status >"$T/s8.out" 2>&1 || true
rig s9 --id o1 obs down >/dev/null 2>&1 || true
check "obs exec / logs run the driver in the OBS container with the caller's args" bash -c "
  grep -q -F -- ' --profile obs exec -T obs rig scene + wait-live --timeout 30' '$T/s6.log' \
  && grep -q -F -- ' --profile obs exec -T obs rig logs --tail 5' '$T/s7.log'"
check "status shows the OBS CPU block" grep -qx 'obs     cpus 8-13' "$T/s8.out"
check "obs down removes only this rig's OBS container" bash -c "
  grep -q -F -- 'compose -p swl-rig-o1 -f $COMPOSE_FILE --profile obs rm --stop --force obs' '$T/s9.log' && [ \$(wc -l <'$T/s9.log') = 1 ]"
: >"$STUB_OBS"
rc=0
rig s10 --id o1 obs exec stats >/dev/null 2>&1 || rc=$?
check "obs exec refuses an OBS that is not running" bash -c "[ $rc = 1 ] && ! grep -q ' exec ' '$T/s10.log'"
check "the compose file's obs service: profile obs, init, shm 512m, the picked cpuset, no port, no secret value" bash -c "
  awk '/^  obs:/ { on = 1; next } on && /^  [a-z]/ { on = 0 } on' '$COMPOSE_FILE' >'$T/obs.svc'
  grep -q 'profiles: \[\"obs\"\]' '$T/obs.svc' && grep -q 'init: true' '$T/obs.svc' && grep -q 'shm_size: 512m' '$T/obs.svc' \
  && grep -q 'cpuset: \"\${SWL_RIG_OBS_CPUSET:-}\"' '$T/obs.svc' && grep -q 'image: swl-obs-rig:\${SWL_RIG_ID:?' '$T/obs.svc' \
  && grep -q 'target: rig' '$T/obs.svc' && grep -q 'SWIRL_CTEST: no-realtime' '$T/obs.svc' \
  && ! grep -qE 'ports:|expose:|network_mode|SWIRL_RIG_(WS_PASSWORD|OUTPUT_KEY|SRT_URL):' '$T/obs.svc' \
  && grep -q 'obs.env' '$T/obs.svc'"
rig ph --id t1 phone >/dev/null 2>&1 <&- || true
STUB_LOG="$T/ph3.log" SWL_RIG_PHONE_NAME=swl-rig-t1-avsync SWL_ACCESS_TOKEN=t SWL_STREAM_KEY=k SWL_RIG_FIXTURE_DIR="$T/fixture" \
  "$RIG" --id t1 phone --loop 1 >/dev/null 2>&1 || true
check "phone: SWL_RIG_PHONE_NAME names the tool container" grep -q -F -- ' run --rm -T --no-deps --name swl-rig-t1-avsync -e SWL_ACCESS_TOKEN' "$T/ph3.log"
check "phone: a name outside the rig is refused" bash -c "
  : >'$T/ph4.log'; STUB_LOG='$T/ph4.log' SWL_RIG_PHONE_NAME=swl-plugin-test-x SWL_ACCESS_TOKEN=t SWL_STREAM_KEY=k \
  SWL_RIG_FIXTURE_DIR='$T/fixture' '$RIG' --id t1 phone; [ \$? = 1 ] && ! grep -q ' run ' '$T/ph4.log'"
check "name prints the rig id and calls no docker" bash -c "
  : >'$T/nm.log'; [ \"\$(STUB_LOG='$T/nm.log' SWL_RIG_BRANCH=swirl-215-rig-obs-b '$RIG' name)\" = swirl-215 ] && [ ! -s '$T/nm.log' ]"
mkdir -p "$T/helper"
printf '["k-SECRET-4-aaaaaaaa","k-SECRET-5-bbbbbbbb"]' | python3 -I "$REPO_ROOT/scripts/obs-plugin/dev-plugin-session.py" \
  --sessions-file "$T/helper/s.json" --keys-file "$T/helper/k.txt" --dev-connection "$T/helper/d.json" \
  --ingest 127.0.0.1:7001 --latency-ms 250 >"$T/helper.out" 2>&1 || true
check "dev-plugin-session.py: plugin-test-stack.sh's files and log line, no key printed" bash -c "
  grep -qE '^\[plugin-stack\] session [0-9a-f]{16}: 2 output key\(s\) of the account, plugin -> 127.0.0.1:7001, latency 250 ms, created 20[0-9-]{8}T[0-9:.]{12}Z\$' '$T/helper.out' \
  && ! grep -q SECRET '$T/helper.out' && [ \$(stat -c %a '$T/helper/s.json') = 600 ] && [ \$(stat -c %a '$T/helper/k.txt') = 600 ] \
  && [ \$(stat -c %a '$T/helper/d.json') = 600 ] && [ \"\$(cat '$T/helper/k.txt')\" = \"\$(printf 'k-SECRET-4-aaaaaaaa\nk-SECRET-5-bbbbbbbb')\" ]"

echo "== down --purge with the OBS"
mkdir -p "$T/secrets/o1/obs/rec" "$T/secrets/o2/obs/rec"
touch "$T/secrets/o1/obs/rec/swl-avsync-1.mkv" "$T/secrets/o2/obs/rec/swl-avsync-2.mkv"
rig pg --id o1 down --purge >/dev/null 2>&1 || true
check "down --purge removes this rig's recordings and images, not another rig's" bash -c "
  [ ! -e '$T/secrets/o1' ] && [ -f '$T/secrets/o2/obs/rec/swl-avsync-2.mkv' ] \
  && [ \"\$(grep '^image rm' '$T/pg.log' | tr '\n' ' ')\" = 'image rm swl-rig:o1 image rm swl-obs-rig:o1 ' ]"

echo "== argument errors"
for args in "frobnicate" "--bogus status" "--id" "up --bogus" "down --bogus" "smoke --bogus" "status extra" \
  "id extra" "ports extra" "user extra" "list extra" "name extra" "obs" "obs frob" "obs up --bogus" "obs down extra" \
  "obs build extra" "obs exec"; do
  # shellcheck disable=SC2086
  check "rig.sh $args -> exit 2" bash -c "STUB_LOG='$T/arg.log' '$RIG' --id t9 $args >/dev/null 2>&1; [ \$? = 2 ]"
done
check "rig.sh without a command -> exit 2" bash -c "STUB_LOG='$T/arg.log' '$RIG' >/dev/null 2>&1; [ \$? = 2 ]"
check "a non-local SWL_RIG_REST_API_URL is refused before any docker call" bash -c "
  : >'$T/rest.log'; STUB_LOG='$T/rest.log' SWL_RIG_REST_API_URL=https://api.example.com '$RIG' --id t9 status; \
  [ \$? = 1 ] && [ ! -s '$T/rest.log' ]"
check "host.docker.internal:8080 is accepted" bash -c "
  STUB_LOG='$T/rest2.log' SWL_RIG_REST_API_URL=http://host.docker.internal:8080 '$RIG' --id t9 status >/dev/null"
check "rig-user.py refuses a name that is not rig-<id>@local.test" bash -c "
  python3 -I '$HERE/rig-user.py' --name swirl46-a@local.test 2>&1 | grep -q 'must look like rig-'"
check "rig-user.py refuses --login-token-fd on stdout (the token never reaches stdout)" bash -c "
  python3 -I '$HERE/rig-user.py' --name rig-t1@local.test --login-token-fd 1 2>&1 | grep -q 'must be 3 or higher'"
check "--help prints the header" bash -c "'$RIG' --help | grep -q 'SWIRL-214: a test rig per session'"

echo "== the rig emulator (SWIRL-299): records, nonces, cap, RAM"
# Windows stand-ins: adb.exe logs its argv and answers from $EMU_STATE (lines
# "emulator-<port> <nonce>", nonce "-" = unmarked), plus the S24 and the
# shared emulator-5554 (unless STUB_NO_5554). Extra state: $EMU_STATE.avd
# ("emulator-<port> <avd>", default irl_pixel_36_rig), .booting and .offline
# (serials), .flaky (the next `devices` lists no rig emulator, once).
# emulator.exe adds its -port to the state unmarked; powershell.exe prints
# $STUB_FREE_KB as the free RAM.
mkdir -p "$T/sdk/platform-tools" "$T/sdk/emulator" "$T/bin"
cat >"$T/sdk/platform-tools/adb.exe" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$ADB_LOG"
touch "$EMU_STATE"
if [ "$1" = devices ]; then
  printf 'List of devices attached\nTESTPHONE01\tdevice\n'
  [ -n "${STUB_NO_5554:-}" ] || printf 'emulator-5554\tdevice\n'
  if [ -e "$EMU_STATE.flaky" ]; then rm -f "$EMU_STATE.flaky"; exit 0; fi
  awk '{ print $1 "\tdevice" }' "$EMU_STATE"
  exit 0
fi
[ "$1" = -s ] || exit 1
s="$2"
shift 2
grep -qx "$s" "$EMU_STATE.offline" 2>/dev/null && exit 1
case "$*" in
  "shell cat /data/local/tmp/swl-rig-nonce 2>/dev/null || echo NOMARK")
    awk -v s="$s" '$1 == s { print ($2 == "-" ? "NOMARK" : $2) }' "$EMU_STATE" ;;
  "shell echo "*" > /data/local/tmp/swl-rig-nonce")
    read -r _ n _ <<<"$2"
    awk -v s="$s" -v n="$n" '$1 == s { $0 = s " " n } { print }' "$EMU_STATE" >"$EMU_STATE.new"
    mv "$EMU_STATE.new" "$EMU_STATE"
    ;;
  "emu avd name")
    a="$(awk -v s="$s" '$1 == s { print $2 }' "$EMU_STATE.avd" 2>/dev/null)"
    [ "$a" = NONE ] || printf '%s\r\nOK\r\n' "${a:-irl_pixel_36_rig}" ;;
  "shell getprop sys.boot_completed") grep -q "^$s " "$EMU_STATE" && ! grep -qx "$s" "$EMU_STATE.booting" 2>/dev/null && echo 1 ;;
  "emu kill") grep -v "^$s " "$EMU_STATE" >"$EMU_STATE.new" || true; mv "$EMU_STATE.new" "$EMU_STATE" ;;
esac
exit 0
EOF
cat >"$T/sdk/emulator/emulator.exe" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$EMU_STARTS"
port=""
while [ $# -gt 0 ]; do
  [ "$1" != -port ] || port="$2"
  shift
done
# Boots unmarked; rig-emu.sh writes the nonce marker.
echo "emulator-$port -" >>"$EMU_STATE"
EOF
cat >"$T/bin/powershell.exe" <<'EOF'
#!/usr/bin/env bash
echo "${STUB_FREE_KB:-9000000}"
EOF
chmod +x "$T/sdk/platform-tools/adb.exe" "$T/sdk/emulator/emulator.exe" "$T/bin/powershell.exe"
export SWIRL_WIN_SDK="$T/sdk" ADB_LOG="$T/adb.log" EMU_STATE="$T/emu.state" EMU_STARTS="$T/emu.starts"
export SWL_RIG_EMU_ROOTS="$T/secrets:$T/wt2" SWL_RIG_EMU_LOCK_DIR="$T" PATH="$T/bin:$PATH"
N1=1111111111111111 N2=2222222222222222 N3=3333333333333333
# rec <root> <rig> <port> <nonce> [touch -d arg]: a record.
rec() {
  mkdir -p "$1/$2/emu"
  echo "$3 $4" >"$1/$2/emu/port"
  [ -z "${5:-}" ] || touch -d "$5" "$1/$2/emu/port"
}
emu_reset() { rm -rf "$T/secrets"/e* "$T/secrets/b" "$T/wt2" "$ADB_LOG" "$EMU_STATE" "$EMU_STATE".* "$EMU_STARTS"; }
# The stub cases below run with room for 2 emulators; the default (1) has its own case.
export SWL_RIG_EMU_MAX=2

emu_reset
rec "$T/wt2" a 5556 "$N1"
echo "emulator-5556 $N1" >"$EMU_STATE"
check "default cap is 1: a second rig emulator is refused and the holder named" bash -c "
  out=\$(env -u SWL_RIG_EMU_MAX STUB_LOG='$T/emu0.log' '$RIG' --id e3 emu up 2>&1); [ \$? = 1 ] &&
  grep -q 'max 1' <<<\"\$out\" && grep -q 'emulator-5556 (rig a)' <<<\"\$out\" && [ ! -e '$EMU_STARTS' ]"

emu_reset
rig emu1 --id e1 down >/dev/null 2>&1
check "down without an emulator record calls no adb" test ! -e "$ADB_LOG"

emu_reset
rec "$T/secrets" e1 5558 "$N1"
rec "$T/secrets" e2 5556 "$N2"
echo "emulator-5558 $N1" >"$EMU_STATE"
check "emu serial prints this rig's serial" bash -c "STUB_LOG='$T/emu2.log' '$RIG' --id e1 emu serial | grep -qx emulator-5558"
rig emu3 --id e1 down >/dev/null 2>&1
check "down kills only this rig's (nonce-checked) emulator and removes its record" bash -c "
  grep -qx -- '-s emulator-5558 emu kill' '$ADB_LOG' && ! grep -v -e '^devices\$' -e '^-s emulator-5558 ' '$ADB_LOG' &&
  [ ! -e '$T/secrets/e1/emu/port' ] && [ -f '$T/secrets/e2/emu/port' ] && ! grep -q 5558 '$EMU_STATE'"

emu_reset
rec "$T/secrets" e1 5554 "$N1"
echo "emulator-5554 $N1" >"$EMU_STATE"
rig emu4 --id e1 down >/dev/null 2>&1 || true
check "a record naming emulator-5554 never reaches adb -s and is removed" bash -c "
  ! grep -q 'emulator-5554' '$ADB_LOG' && [ ! -e '$T/secrets/e1/emu/port' ]"

emu_reset
rec "$T/secrets" e4 5562 "$N1"
echo "emulator-5562 $N2" >"$EMU_STATE"
rig emu5 --id e4 down >/dev/null 2>&1
check "nonce mismatch: down kills nothing and drops the record" bash -c "
  ! grep -q 'emu kill' '$ADB_LOG' && grep -q '^emulator-5562 $N2' '$EMU_STATE' && [ ! -e '$T/secrets/e4/emu/port' ]"

emu_reset
rec "$T/wt2" a 5556 "$N1"
rec "$T/secrets" b 5558 "$N2" '-20 min'
echo "emulator-5558 $N2" >"$EMU_STATE"
check "cap of 2 counts a booting record of another worktree and a listed one; names both" bash -c "
  out=\$(STUB_LOG='$T/emu6.log' '$RIG' --id e3 emu up 2>&1); [ \$? = 1 ] &&
  grep -q 'already 2 rig emulators' <<<\"\$out\" && grep -q 'emulator-5556 (rig a)' <<<\"\$out\" &&
  grep -q 'emulator-5558 (rig b)' <<<\"\$out\" && [ ! -e '$EMU_STARTS' ]"

touch -d '-11 min' "$T/wt2/a/emu/port"
check "past the 10-min window an unlisted record is dead: its port is reused, the record removed" bash -c "
  STUB_LOG='$T/emu7.log' '$RIG' --id e3 emu up >/dev/null 2>&1 &&
  read -r p n <'$T/secrets/e3/emu/port' && [ \"\$p\" = 5556 ] && [ \${#n} = 16 ] &&
  [ ! -e '$T/wt2/a/emu/port' ] && grep -q -- '-avd irl_pixel_36_rig -read-only -port 5556 ' '$EMU_STARTS' &&
  grep -qx \"emulator-5556 \$n\" '$EMU_STATE'"
check "emu up again: already up, no second start" bash -c "
  STUB_LOG='$T/emu8.log' '$RIG' --id e3 emu up 2>&1 | grep -q 'already up' && [ \$(wc -l <'$EMU_STARTS') = 1 ]"

emu_reset
rec "$T/secrets" b 5558 "$N2"
echo "emulator-5560 $N3" >"$EMU_STATE"
check "an unrecorded listed rig-range emulator counts toward the cap" bash -c "
  out=\$(STUB_LOG='$T/emu9.log' '$RIG' --id e3 emu up 2>&1); [ \$? = 1 ] && grep -q 'emulator-5560 (rig (no-rig-record))' <<<\"\$out\""

emu_reset
rec "$T/secrets" b 5558 "$N2"
check "RAM: 2 GB more per emulator still booting (5 GB free, want 6)" bash -c "
  out=\$(STUB_FREE_KB=5242880 STUB_LOG='$T/emu10.log' '$RIG' --id e3 emu up 2>&1); [ \$? = 1 ] &&
  grep -q 'want >= 6 GB' <<<\"\$out\" && [ ! -e '$EMU_STARTS' ]"

emu_reset
rec "$T/secrets" e5 5564 "$N1"
echo "emulator-5564 $N2" >"$EMU_STATE"
check "emu up over a foreign emulator on its port: drops the record, starts its own elsewhere" bash -c "
  STUB_LOG='$T/emu11.log' '$RIG' --id e5 emu up >/dev/null 2>&1 && read -r p _ <'$T/secrets/e5/emu/port' &&
  [ \"\$p\" = 5556 ] && grep -q '^emulator-5564 $N2' '$EMU_STATE' && ! grep -q 'emu kill' '$ADB_LOG'"

emu_reset
rec "$T/secrets" e6 5566 "$N1"
rig emu12 --id e6 down >"$T/emu12.out" 2>&1
check "down: a young unlisted record is 'still starting' and kept; rig down goes on (compose down)" bash -c "
  [ -f '$T/secrets/e6/emu/port' ] && grep -q 'still starting' '$T/emu12.out' &&
  grep -q 'emulator cleanup failed, continuing' '$T/emu12.out' && grep -q ' --profile obs down ' '$T/emu12.log'"
touch -d '-11 min' "$T/secrets/e6/emu/port"
rig emu13 --id e6 down >/dev/null 2>&1
check "down: an old unlisted record is dead and removed" test ! -e "$T/secrets/e6/emu/port"

emu_reset
rec "$T/secrets" e7 5568 "$N1"
echo "emulator-5568 -" >"$EMU_STATE"
echo emulator-5568 >"$EMU_STATE.booting"
mkdir -p "$T/secrets/e7/emu"
echo 'ERROR        | something broke' >"$T/secrets/e7/emu/emulator.log"
check "up: ERROR while listed and unmarked kills nothing and keeps the record" bash -c "
  out=\$(STUB_LOG='$T/emu14.log' '$RIG' --id e7 emu up 2>&1); [ \$? = 1 ] && grep -q 'record kept' <<<\"\$out\" &&
  [ -f '$T/secrets/e7/emu/port' ] && ! grep -q 'emu kill' '$ADB_LOG' && grep -q '^emulator-5568' '$EMU_STATE'"
rm -f "$EMU_STATE.booting"
: >"$EMU_STATE"
check "up: ERROR and not listed removes the record" bash -c "
  STUB_LOG='$T/emu15.log' '$RIG' --id e7 emu up >/dev/null 2>&1; [ \$? = 1 ] && [ ! -e '$T/secrets/e7/emu/port' ]"

emu_reset
EMU_SH="$REPO_ROOT/scripts/android/emu.sh"
check "emu.sh without SWIRL_DEVICE and without emulator-5554: launch refuses, no device is touched" bash -c "
  out=\$(STUB_NO_5554=1 '$EMU_SH' launch 2>&1); [ \$? = 1 ] && grep -q 'set SWIRL_DEVICE' <<<\"\$out\" &&
  ! grep -q -- '^-s ' '$ADB_LOG'"
check "emu.sh adb devices still lists unscoped (to find the serial)" bash -c "
  STUB_NO_5554=1 '$EMU_SH' adb devices | grep -q TESTPHONE01"

emu_reset
rec "$T/secrets" e8 5570 "$N1"
echo "emulator-5570 -" >"$EMU_STATE"
echo "emulator-5570 Pixel_9_API_35" >"$EMU_STATE.avd"
check "down: an unmarked emulator of another AVD on our port is not killed, record kept" bash -c "
  STUB_LOG='$T/emu16.log' '$RIG' --id e8 down >/dev/null 2>&1
  ! grep -q 'emu kill' '$ADB_LOG' && [ -f '$T/secrets/e8/emu/port' ]"
check "up: an unmarked emulator of another AVD on our port is not adopted (no marker, not killed)" bash -c "
  out=\$(STUB_LOG='$T/emu17.log' '$RIG' --id e8 emu up 2>&1); [ \$? = 1 ] && grep -q 'not this rig' <<<\"\$out\" &&
  ! grep -q -e 'swl-rig-nonce\$' -e 'emu kill' '$ADB_LOG' && grep -qx 'emulator-5570 -' '$EMU_STATE'"

emu_reset
rec "$T/secrets" e8 5570 "$N1"
echo "emulator-5570 -" >"$EMU_STATE"
echo "emulator-5570 NONE" >"$EMU_STATE.avd"
check "down: an unmarked emulator whose console gives no AVD name is not killed, record kept" bash -c "
  STUB_LOG='$T/emu17b.log' '$RIG' --id e8 down >/dev/null 2>&1
  ! grep -q 'emu kill' '$ADB_LOG' && [ -f '$T/secrets/e8/emu/port' ]"

emu_reset
rec "$T/secrets" e9 5572 "$N1"
echo "emulator-5572 -" >"$EMU_STATE"
echo 'ERROR        | port in use' >"$T/secrets/e9/emu/emulator.log"
check "down: unmarked with an ERROR in our log is not killed" bash -c "
  STUB_LOG='$T/emu18.log' '$RIG' --id e9 down >/dev/null 2>&1
  ! grep -q 'emu kill' '$ADB_LOG' && [ -f '$T/secrets/e9/emu/port' ]"
mkdir -p "$T/secrets/e9/obs" && touch "$T/secrets/e9/obs/x"
rig emu19 --id e9 down --purge >"$T/emu19.out" 2>&1
check "down --purge keeps emu/ when emu down refused, removes the rest" bash -c "
  [ -f '$T/secrets/e9/emu/port' ] && [ ! -e '$T/secrets/e9/obs' ] && grep -q 'kept .*/emu' '$T/emu19.out'"

emu_reset
rec "$T/secrets" e10 5574 "$N1" '-20 min'
echo "emulator-5574 $N1" >"$EMU_STATE"
echo emulator-5574 >"$EMU_STATE.offline"
check "up: a listed emulator that does not answer keeps the record, no second start" bash -c "
  out=\$(STUB_LOG='$T/emu20.log' '$RIG' --id e10 emu up 2>&1); [ \$? = 1 ] && grep -q 'does not answer' <<<\"\$out\" &&
  [ -f '$T/secrets/e10/emu/port' ] && [ ! -e '$EMU_STARTS' ]"

emu_reset
rec "$T/secrets" e11 5576 "$N1" '-20 min'
echo "emulator-5576 $N1" >"$EMU_STATE"
touch "$EMU_STATE.flaky"
rig emu21 --id e11 down >/dev/null 2>&1
check "a partial device list (5554 listed, ours missing once) is asked again: down still kills ours" \
  grep -qx -- '-s emulator-5576 emu kill' "$ADB_LOG"

emu_reset
( STUB_LOG="$T/emu22a.log" "$RIG" --id e12 emu up >/dev/null 2>&1 ) &
( STUB_LOG="$T/emu22b.log" "$RIG" --id e12 emu up >/dev/null 2>&1 ) &
wait
check "two concurrent emu up of one rig start one emulator" bash -c "[ \$(wc -l <'$EMU_STARTS') = 1 ]"

emu_reset
unset SWIRL_WIN_SDK ADB_LOG EMU_STATE EMU_STARTS SWL_RIG_EMU_ROOTS SWL_RIG_EMU_LOCK_DIR

echo
echo "$pass passed, $failn failed"
[ "$failn" = 0 ]
