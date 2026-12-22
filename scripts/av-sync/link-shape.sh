#!/usr/bin/env bash
# SWIRL-188: shape the phone's uplink into a Docker ingest container for a
# while, then restore it. The shaping runs in the container's own network
# namespace through a short-lived sidecar (docker run --net container:<c>
# --cap-add NET_ADMIN), so nothing on the host or in other containers changes:
# UDP datagrams to <port> arriving on the container's eth0 are redirected to
# an ifb device whose root qdisc does the shaping. Other traffic is untouched.
#
# Usage: scripts/av-sync/link-shape.sh [--container C] [--port P] [--dry-run] <command>
#   squeeze <kbit> <s>                    rate limit to <kbit> kbit/s (tbf) for <s> s
#   loss <pct> <delay_ms> <jitter_ms> <s>  netem loss <pct>% delay <delay> <jitter> for <s> s
#   outage <s>                            drop every datagram (netem loss 100%) for <s> s
#   clear                                 remove this tool's shaping now (after a killed run)
#
#   --container C   the ingest container (id or name; default SWL_SHAPE_CONTAINER)
#   --port P        UDP port inside the container (default SWL_SHAPE_PORT or 7100,
#                   the plugin test stack's phone port)
#   --dry-run       print the docker commands, run nothing
#
#   SWL_SHAPE_IMAGE   sidecar image with ip + tc (default nicolaka/netshoot)
#   SWL_SHAPE_DEV     the container's interface (default eth0)
#   SWL_SHAPE_DOCKER  docker command (default docker; tests use a stub)
#
# The shaping is applied by one sidecar and removed by another; in between
# this script sleeps. An EXIT trap (also on INT/TERM/HUP) removes it, so a
# stopped or killed run never leaves a qdisc behind; only SIGKILL skips the
# trap, and `clear` fixes that. Each change logs one line with the clock time.
# The container's network needs the stack lock (scripts/dev/lock.sh): this
# tool takes no lock itself.
set -euo pipefail

log() { echo "$(date +%H:%M:%S) [link-shape] $*"; }
die() {
  echo "[link-shape] FAIL: $*" >&2
  exit 2
}

container="${SWL_SHAPE_CONTAINER:-}"
port="${SWL_SHAPE_PORT:-7100}"
dry=0
while [ $# -gt 0 ]; do
  case "$1" in
    --container) container="${2:?--container needs a value}"; shift 2 ;;
    --port) port="${2:?--port needs a value}"; shift 2 ;;
    --dry-run) dry=1; shift ;;
    -h | --help) sed -n '2,29p' "$0"; exit 0 ;;
    --*) die "unknown option $1" ;;
    *) break ;;
  esac
done
[ $# -ge 1 ] || die "no command (squeeze | loss | outage | clear); see --help"
cmd="$1"
shift

IMAGE="${SWL_SHAPE_IMAGE:-nicolaka/netshoot}"
DEV="${SWL_SHAPE_DEV:-eth0}"
DOCKER="${SWL_SHAPE_DOCKER:-docker}"

int() { [[ "$1" =~ ^[0-9]+$ ]] || die "$2 must be a whole number, got '$1'"; }
num() { [[ "$1" =~ ^[0-9]+(\.[0-9]+)?$ ]] || die "$2 must be a number, got '$1'"; }

[[ "$container" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || die "no or bad --container '$container'"
int "$port" "--port"
[ "$port" -ge 1 ] && [ "$port" -le 65535 ] || die "--port out of range: $port"
[[ "$DEV" =~ ^[A-Za-z0-9_.-]+$ ]] || die "bad SWL_SHAPE_DEV '$DEV'"

spec=""
secs=0
what=""
case "$cmd" in
  squeeze)
    [ $# = 2 ] || die "usage: squeeze <kbit> <s>"
    int "$1" "kbit"; int "$2" "seconds"
    [ "$1" -ge 8 ] || die "kbit must be >= 8"
    # Burst and queue as in the audit (SWIRL-188 FINDINGS, block 4).
    spec="tbf rate ${1}kbit burst 4000 limit 100000"
    secs="$2"
    what="squeeze ${1} kbit/s for ${2} s"
    ;;
  loss)
    [ $# = 4 ] || die "usage: loss <pct> <delay_ms> <jitter_ms> <s>"
    num "$1" "pct"; int "$2" "delay_ms"; int "$3" "jitter_ms"; int "$4" "seconds"
    awk -v p="$1" 'BEGIN { exit !(p > 0 && p <= 100) }' || die "pct must be in (0, 100]"
    spec="netem loss ${1}% delay ${2}ms ${3}ms"
    secs="$4"
    what="loss ${1} % + delay ${2} ms jitter ${3} ms for ${4} s"
    ;;
  outage)
    [ $# = 1 ] || die "usage: outage <s>"
    int "$1" "seconds"
    spec="netem loss 100%"
    secs="$1"
    what="outage (100 % loss) for ${1} s"
    ;;
  clear)
    [ $# = 0 ] || die "usage: clear"
    ;;
  *) die "unknown command '$cmd' (squeeze | loss | outage | clear)" ;;
esac
if [ "$cmd" != clear ]; then
  [ "$secs" -ge 1 ] || die "seconds must be >= 1"
fi

# The shell scripts the sidecar runs. Removal first in apply too, so a
# leftover of a killed run does not make `tc qdisc add` fail.
REMOVE="tc qdisc del dev $DEV ingress 2>/dev/null; ip link del ifb0 2>/dev/null; true"
APPLY="$REMOVE
set -e
ip link add ifb0 type ifb
ip link set ifb0 up
tc qdisc add dev $DEV handle ffff: ingress
tc filter add dev $DEV parent ffff: protocol ip u32 match ip protocol 17 0xff match ip dport $port 0xffff action mirred egress redirect dev ifb0
tc qdisc replace dev ifb0 root $spec"

sidecar() {
  local -a c=("$DOCKER" run --rm --net "container:$container" --cap-add NET_ADMIN "$IMAGE" sh -c "$1")
  if [ "$dry" = 1 ]; then
    printf '  %q' "${c[@]}"
    echo
    return 0
  fi
  "${c[@]}"
}

applied=0
sleep_pid=""
remove() {
  [ -z "$sleep_pid" ] || kill "$sleep_pid" 2>/dev/null || true
  sleep_pid=""
  [ "$applied" = 1 ] || return 0
  applied=0
  if sidecar "$REMOVE"; then
    log "off: $what (container $container, udp dport $port)"
  else
    log "WARNING: removing the shaping failed; run: $0 --container $container clear"
  fi
}

if [ "$cmd" = clear ]; then
  [ "$dry" = 0 ] || log "dry run: would run"
  sidecar "$REMOVE"
  log "cleared (container $container)"
  exit 0
fi

trap remove EXIT
trap 'exit 130' INT TERM HUP

[ "$dry" = 0 ] || log "dry run: would run"
# Set before the sidecar starts: a signal while it runs still removes it.
applied=1
sidecar "$APPLY" || { log "FAIL: applying '$spec' failed"; exit 1; }
log "on: $what (container $container, udp dport $port: $spec)"
if [ "$dry" = 0 ]; then
  # In the background + wait, so a signal ends the sleep at once.
  sleep "$secs" &
  sleep_pid=$!
  wait "$sleep_pid" || true
  sleep_pid=""
fi
remove
