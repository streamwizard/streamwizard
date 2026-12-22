#!/usr/bin/env bash
# SWIRL-150: update and rollback of the Rust ingest on a local stand-in node.
#
#   scripts/dev/node-update-test.sh
#
# Builds a node install dir in a temp dir from infra/docker/ingest/node
# (docker-compose.yml, swl-ingest.sh, a .env like .env.example) plus a test
# overlay: every host port ephemeral on 127.0.0.1, its own network,
# scripts/obs-plugin/control-standin.py as the service `rest-api` (the Rust
# ingest's rest-api since SWIRL-421) and, for the first update, a sleeping
# srtla-receiver container left over from a compose file before SWIRL-473
# (must be removed). swl-ingest.sh counts running streams with
# `ingest health --json` in the ingest's container. Then, each through one
# swl-ingest.sh command:
#
#   - refusals (.env unchanged): :latest, a version that cannot be pulled,
#     an image without the built-in SRTLA front (SWIRL-473),
#     shell characters, a second run while one holds the lock, the ingest
#     not answering its health check (paused) without --wait 0;
#   - update A -> B with a stream running and --wait 5: drained (session-end
#     at the stand-in), the sender (an ffmpeg loop, like an encoder's
#     auto-reconnect) is back on B and the OBS output has H.264 and AAC;
#   - rollback B -> A with --wait 0: the same;
#   - update A -> B while a short stream ends by itself: waited, not drained;
#   - update to an image that exits at once: the restart policy restarts
#     it, the script puts B back.
# The version report went with ingest-control (SWIRL-421; back as a
# rest-api call in SWIRL-425), so the versions are no longer checked here.
#
# Images, none built here: SWL_INGEST_IMAGE_A, SWL_INGEST_IMAGE_B (default
# swl-ingest:test-a, :test-b), each built with its own version:
#   docker build -f infra/docker/ingest/Dockerfile --build-arg CARGO_JOBS=4 \
#     --build-arg SWL_INGEST_VERSION=test-a -t swl-ingest:test-a .
# and python:3.12-alpine. ffmpeg.exe (FFMPEG) sends and pulls, ffprobe
# checks. Exit 0 on PASS. Removes its containers and its swl-ingest:*-bad and *-nofront tags.
set -euo pipefail

usage() { sed -n '2,/^set /{/^set /!p}' "$0"; exit 2; }
[ $# -eq 0 ] || usage
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
SD="$HERE/infra/docker/ingest/node"
FFMPEG="${FFMPEG:-ffmpeg.exe}"
A="${SWL_INGEST_IMAGE_A:-swl-ingest:test-a}"
B="${SWL_INGEST_IMAGE_B:-swl-ingest:test-b}"
BAD="${B%:*}:$(git -C "$HERE" rev-parse --short HEAD)-bad"
NOFRONT="${B%:*}:$(git -C "$HERE" rev-parse --short HEAD)-nofront"
ID="$(git -C "$HERE" branch --show-current | tr -c 'a-z0-9\n' '-')"
PROJECT="nutest-${ID:-x}"

T="$(mktemp -d)"
N="$T/node"
LOOP=""
cleanup() {
  touch "$T/stop"
  [ -n "$LOOP" ] && { pkill -P "$LOOP" 2>/dev/null || true; kill "$LOOP" 2>/dev/null || true; }
  [ -d "$N" ] && (cd "$N" && docker compose down -v --remove-orphans >/dev/null 2>&1) || true
  docker image rm "$BAD" "$NOFRONT" >/dev/null 2>&1 || true
  rm -rf "$T"
}
trap cleanup EXIT

version_of() { docker run --rm --entrypoint ingest "$1" | awk '{print $2}'; }
VA="$(version_of "$A")"
VB="$(version_of "$B")"
[ "$VA" != "$VB" ] || { echo "$A and $B report the same version ($VA); build them with different SWL_INGEST_VERSION"; exit 2; }
echo "     A = $A ($VA), B = $B ($VB)"

rand() { head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
SECRET="$(rand)"; STREAM_KEY="$(rand)"; OUTPUT_KEY="$(rand)"
mkdir -p "$T/secrets" "$N"
printf '%s\n%s\n' "$SECRET" "$STREAM_KEY" >"$T/secrets/secrets"
printf '%s\n' "$OUTPUT_KEY" >"$T/secrets/keys"
chmod 600 "$T/secrets/secrets" "$T/secrets/keys"

# The node install dir.
cp "$SD/docker-compose.yml" "$SD/swl-ingest.sh" "$N/"
cat >"$N/.env" <<EOF
COMPOSE_PROJECT_NAME=$PROJECT
COMPOSE_FILE=docker-compose.yml:test.yml
TAILSCALE_IP=127.0.0.1
REST_API_URL=http://rest-api:8090
NODE_API_KEY=$SECRET
SWL_ROLLOUT_CHECKLIST=node-update-test
SWL_INGEST_IMAGE=$A
EOF
chmod 600 "$N/.env"
cat >"$N/test.yml" <<EOF
services:
  rest-api:
    image: python:3.12-alpine
    command: ["python3", "-I", "/standin/control-standin.py", "--secrets-file", "/secrets/secrets",
              "--keys-file", "/secrets/keys", "--bind", "0.0.0.0", "--port", "8090"]
    volumes:
      - $HERE/scripts/obs-plugin/control-standin.py:/standin/control-standin.py:ro
      - $T/secrets:/secrets:ro
    networks: [stream-server]
  ingest:
    ports: !override ["127.0.0.1::8888/udp", "127.0.0.1::5000/udp", "127.0.0.1::9000/udp"]
networks:
  stream-server:
    name: $PROJECT
EOF

compose() { (cd "$N" && docker compose --progress quiet "$@"); }
swl() { (cd "$N" && ./swl-ingest.sh "$@") 2>&1 | tee -a "$T/swl.log" | tee "$T/last.log"; return "${PIPESTATUS[0]}"; }
fail=0
check() { if "${@:2}"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
hostport() { compose port --protocol udp ingest "$1" 2>/dev/null | tail -1; }
standin() { compose logs --no-log-prefix rest-api 2>/dev/null | grep -c "$1" || true; }
more() { test "$(standin "$1")" -gt "$2"; } # <log text> <count before>
# ms from the last session-end to the next session open at the stand-in: the
# gap in the stream a drain leaves.
reconnect_gap() {
  compose logs -t --no-log-prefix rest-api 2>/dev/null | awk '
    /session-end: 200/ { e = $1; a = "" }
    /open: 201/ && e != "" && a == "" { a = $1 }
    END { print e, a }' | {
    read -r e a
    [ -n "$a" ] && echo "$(( ($(date -d "$a" +%s%N) - $(date -d "$e" +%s%N)) / 1000000 )) ms" || echo "?"
  }
}
running() { docker inspect -f '{{.Config.Image}}' "$(compose ps -q ingest)" 2>/dev/null; }
envget() { sed -n "s/^$1=//p" "$N/.env" | tail -1; }
active() { (cd "$N" && ./swl-ingest.sh status) | sed -n 's/.*running streams: //p'; }
until_ok() { # <seconds> <cmd...>
  local end=$((SECONDS + $1)); shift
  until "$@"; do [ "$SECONDS" -lt "$end" ] || return 1; sleep 1; done
}
is() { [ "$("${@:2}")" = "$1" ]; }

sender() { # <seconds>: one SRT sender into the SRT input
  "$FFMPEG" -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=640x360:rate=30 \
    -f lavfi -i sine=frequency=440:sample_rate=48000 -t "$1" -map 0:v -map 1:a \
    -c:v libx264 -preset ultrafast -tune zerolatency -g 30 -pix_fmt yuv420p -b:v 1500k \
    -c:a aac -b:a 128k -f mpegts "srt://$(hostport 8888)?streamid=$STREAM_KEY&latency=200000" \
    </dev/null >>"$T/sender.log" 2>&1
}
# An encoder's auto-reconnect: a new sender whenever the last one ends.
sender_loop() { while [ ! -e "$T/stop" ]; do sender 120 || true; sleep 1; done; }
pull_ok() { # the OBS output has H.264 (>= 100 packets) and AAC
  local probe vpk
  timeout 30 "$FFMPEG" -hide_banner -loglevel error \
    -i "srt://$(hostport 9000)?streamid=$OUTPUT_KEY&latency=300000" \
    -t 8 -c copy -f mpegts - </dev/null >"$T/pull.ts" 2>"$T/pull.log" || true
  probe="$(ffprobe -v error -count_packets -show_entries stream=codec_name,nb_read_packets \
    -of csv=p=0 "$T/pull.ts" 2>/dev/null | sort -u | tr '\n' ' ')"
  echo "     output pull: $probe"
  vpk="$(sed -n 's/.*h264,\([0-9]*\).*/\1/p' <<<"$probe")"
  [ "${vpk:-0}" -ge 100 ] && grep -q aac <<<"$probe"
}
# A switch with the loop sender on: drained, sender back.
after_switch() { # <image> <session-ends before> <opens before>
  check "runs $1" is "$1" running
  check "the running stream was ended at the stand-in (session-end)" more 'session-end: 200' "$2"
  check "the sender reconnected to the new ingest" until_ok 30 more 'open: 201' "$3"
  echo "     sender back $(reconnect_gap) after its session ended"
  check "the OBS output plays again" until_ok 20 pull_ok
}

compose up -d >/dev/null
check "node up on $A" until_ok 20 is "$A" running
check "restart policy unless-stopped" \
  is unless-stopped docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$(compose ps -q ingest)"

check "the node file publishes the SRTLA port 5000" bash -c \
  "cd '$N' && docker compose -f docker-compose.yml config --format json | jq -e '.services.ingest.ports[] | select(.target == 5000 and .published == \"5000\" and .protocol == \"udp\")' >/dev/null"
check "the ingest runs the built-in SRTLA receiver on 5000" bash -c \
  "docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $(compose ps -q ingest) | grep -qx 'SWL_SRTLA_LISTEN=0.0.0.0:5000'"
check "the SRTLA front is listening" until_ok 10 bash -c \
  "cd '$N' && docker compose logs --no-log-prefix ingest 2>/dev/null | grep -q 'SRTLA front listening'"
cp -p "$N/.env" "$T/env.ok"
sed -i 's/^SWL_ROLLOUT_CHECKLIST=.*/SWL_ROLLOUT_CHECKLIST=/' "$N/.env"
before="$(md5sum <"$N/.env")"
check "without the rollout checklist update stops, .env unchanged" bash -c \
  "(cd '$N' && ./swl-ingest.sh update ${B##*:} --wait 0) 2>&1 | grep -q 'compose would not run' && [ \"\$(md5sum <'$N/.env')\" = '$before' ]"
mv "$T/env.ok" "$N/.env"
before="$(md5sum <"$N/.env")"
check "update to :latest refused" bash -c "(cd '$N' && ./swl-ingest.sh update latest) 2>&1 | grep -q 'pin a version, not :latest'"
check "update to an unknown version refused" \
  bash -c "! (cd '$N' && ./swl-ingest.sh update no-such-version-150 --wait 0) >/dev/null 2>&1"
docker tag python:3.12-alpine "$NOFRONT"
check "an image without the built-in SRTLA front refused" bash -c \
  "(cd '$N' && ./swl-ingest.sh update '${NOFRONT##*:}' --wait 0) 2>&1 | grep -q 'no built-in SRTLA front'"
check "a tag with shell characters refused" bash -c "(cd '$N' && ./swl-ingest.sh update 'v1;id' --wait 0) 2>&1 | grep -q 'not an image'"
check "a second run while one holds the lock refused" bash -c \
  "flock '$N/.swl-ingest.lock' bash -c \"cd '$N' && ./swl-ingest.sh update ${B##*:} --wait 0\" 2>&1 | grep -q 'another swl-ingest run is active'"
compose pause ingest >/dev/null
check "the ingest does not answer its health check: update stops without --wait 0" bash -c \
  "(cd '$N' && ./swl-ingest.sh update ${B##*:} --wait 5) 2>&1 | grep -q 'running streams unknown.*Nothing changed'"
compose unpause ingest >/dev/null
check ".env unchanged and $A still running" bash -c "[ '$(md5sum <"$N/.env")' = '$before' ] && [ \"\$(docker inspect -f '{{.Config.Image}}' $(compose ps -q ingest))\" = '$A' ]"

sender_loop &
LOOP=$!
check "a stream runs (the ingest counts 1)" until_ok 30 is 1 active

ends="$(standin 'session-end: 200')"; auths="$(standin 'open: 201')"
# A node updated from a compose file before SWIRL-473 still runs srtla_rec
# (a stand-in, started through compose as the old file did).
cat >"$T/old.yml" <<EOF
services:
  srtla-receiver:
    image: python:3.12-alpine
    command: ["python3", "-c", "import time; time.sleep(1e9)"]
    stop_signal: SIGKILL
    networks: [stream-server]
EOF
old() { compose -f docker-compose.yml -f test.yml -f "$T/old.yml" "$@"; }
old up -d --no-deps srtla-receiver >/dev/null
check "an old srtla-receiver runs before the update" test -n "$(old ps -q srtla-receiver)"
echo "--- ./swl-ingest.sh update ${B##*:} --wait 5"
t0=$SECONDS
check "update exits 0" swl update "${B##*:}" --wait 5
echo "     update took $((SECONDS - t0)) s"
check "it waited, then drained" grep -q "draining 1 running stream" "$T/last.log"
check ".env: previous is $A" is "$A" envget SWL_INGEST_PREVIOUS_IMAGE
check ".env still mode 600" is 600 stat -c %a "$N/.env"
check "the old srtla-receiver container is gone" \
  test -z "$(docker ps -aq --filter label=com.docker.compose.project="$PROJECT" --filter label=com.docker.compose.service=srtla-receiver)"
after_switch "$B" "$ends" "$auths"

ends="$(standin 'session-end: 200')"; auths="$(standin 'open: 201')"
echo "--- ./swl-ingest.sh rollback --wait 0"
t0=$SECONDS
check "rollback exits 0" swl rollback --wait 0
echo "     rollback took $((SECONDS - t0)) s"
check ".env: previous is $B" is "$B" envget SWL_INGEST_PREVIOUS_IMAGE
after_switch "$A" "$ends" "$auths"

# Waiting: a stream that ends by itself during the wait is not drained.
touch "$T/stop"; pkill -P "$LOOP" 2>/dev/null || true; wait "$LOOP" 2>/dev/null || true; LOOP=""
check "no stream after the sender stopped" until_ok 30 is 0 active
sender 15 &
check "a short stream runs" until_ok 20 is 1 active
echo "--- ./swl-ingest.sh update ${B##*:} --wait 60 (the stream ends by itself)"
check "update exits 0" swl update "${B##*:}" --wait 60
check "it waited for the stream to end and did not drain" \
  bash -c "grep -q 'waiting for 1 running stream' '$T/last.log' && grep -q 'no running streams' '$T/last.log' && ! grep -q draining '$T/last.log'"
check "runs $B" is "$B" running
wait

# A version that does not stay up: the restart policy restarts it, the
# script puts the running one back.
# Has `ingest --help` (passes the SRTLA front check), exits at once when run.
printf 'FROM %s\nENTRYPOINT ["false"]\n' "$B" | docker build -q -t "$BAD" - >/dev/null
echo "--- ./swl-ingest.sh update ${BAD##*:} --wait 0 (exits at once)"
check "update fails" bash -c "! (cd '$N' && ./swl-ingest.sh update '${BAD##*:}' --wait 0) >'$T/last.log' 2>&1"
check "the restart policy restarted it, the script saw it" grep -q "did not stay up (running=.* restarts=[1-9]" "$T/last.log"
check "back on $B, .env as before" bash -c "[ \"\$(docker inspect -f '{{.Config.Image}}' \$(cd '$N' && docker compose ps -q ingest))\" = '$B' ] && grep -qx 'SWL_INGEST_IMAGE=$B' '$N/.env' && grep -qx 'SWL_INGEST_PREVIOUS_IMAGE=$A' '$N/.env'"

echo "--- ./swl-ingest.sh status"; (cd "$N" && ./swl-ingest.sh status)
if [ "$fail" = 0 ]; then echo "PASS node-update"; else
  echo "--- swl-ingest.sh"; tail -30 "$T/swl.log"
  echo "--- sender"; tail -5 "$T/sender.log"
  echo "--- ingest"; compose logs --no-log-prefix ingest 2>&1 | tail -15
  echo "--- rest-api stand-in"; compose logs --no-log-prefix rest-api 2>&1 | tail -15
  echo "FAIL node-update"; exit 1
fi
