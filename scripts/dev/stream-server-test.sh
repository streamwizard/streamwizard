#!/usr/bin/env bash
# SWIRL-91 / SWIRL-155: the Rust ingest in ingest-server's stream-server
# compose (docker/stream-server/), run on this PC without fixed host ports.
#
#   scripts/dev/stream-server-test.sh <ingest-server checkout> drop-in|side-by-side
#
#   drop-in       docker-compose.yml + .local.yml + .rust.yml: the service
#                 ingest-media is the Rust ingest, srtla_rec in front of it
#   side-by-side  docker-compose.yml + .local.yml + .side-by-side.yml:
#                 ingest-media and the Rust ingest (ingest-rust) at once
#
# A test overlay (written here) puts every host port on an ephemeral
# 127.0.0.1 port, gives the project its own network (the base file names it
# `stream-server`), and runs scripts/obs-plugin/control-standin.py as the
# service `rest-api` (the Rust ingest's, SWIRL-421; no claim) with the
# network alias `ingest-control` (the old ingest-media's, side by side and
# after the drop-in's rollback). The base file's ingest-control is disabled
# (a profile that is never on), so the Rust ingest runs without it
# (SWIRL-427); only the old ingest-media gets the INGEST_CONTROL_* env.
# ffmpeg.exe on Windows (where OBS runs) pushes one test stream into every
# SRT input and pulls every OBS output. PASS when each pull has H.264 and AAC with >= 100 video packets,
# and for drop-in also: srtla_rec is restarted when the ingest is recreated,
# `docker stop` of the ingest mid-stream still delivers the session's
# session-end to the stand-in, and a rollback (no overlay) brings
# ingest-media back and restarts srtla_rec again.
#
# Images, none built here: SWL_INGEST_IMAGE (default swl-ingest:local; build
# with `docker build -f infra/docker/ingest/Dockerfile --build-arg CARGO_JOBS=4
# -t swl-ingest:local .`), SWL_MEDIA_IMAGE and SWL_SRTLA_IMAGE (default
# ingest-media:local, srtla-receiver:local: `scripts/local/up.sh build` in
# the ingest-server checkout),
# python:3.12-alpine. Needs jq. Exit 0 on PASS, 1 on FAIL. Removes its containers.
set -euo pipefail

usage() { sed -n '2,/^set /{/^set /!p}' "$0"; exit 2; }
[ $# -eq 2 ] || usage
IS="$(cd "$1" && pwd)"
MODE="$2"
case "$MODE" in drop-in|side-by-side) ;; *) usage ;; esac
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
FFMPEG="${FFMPEG:-ffmpeg.exe}"
ID="$(git -C "$HERE" branch --show-current | tr -c 'a-z0-9\n' '-')"
PROJECT="sstest-${ID:-x}-$MODE"
SD="$IS/docker/stream-server"

T="$(mktemp -d)"
SENDER=""
created=()
cleanup() {
  [ -n "$SENDER" ] && kill "$SENDER" 2>/dev/null || true
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$T"
  for f in "${created[@]}"; do rm -f "$f"; done
}
trap cleanup EXIT

rand() { head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
SECRET="$(rand)"; STREAM_KEY="$(rand)"; OUTPUT_KEY="$(rand)"
mkdir "$T/secrets"
printf '%s\n%s\n' "$SECRET" "$STREAM_KEY" > "$T/secrets/secrets"
printf '%s\n' "$OUTPUT_KEY" > "$T/secrets/keys"
chmod 600 "$T/secrets/secrets" "$T/secrets/keys"

# Interpolation env and the old ingest-media's env_file (the node .env,
# minus Influx).
cat > "$T/test.env" <<EOF
TAILSCALE_IP=127.0.0.1
INGEST_CONTROL_URL=http://ingest-control:8090
INGEST_CONTROL_SECRET=$SECRET
INGEST_CONTROL_TIMEOUT=5
REST_API_URL=http://rest-api:8090
NODE_API_KEY=$SECRET
INGEST_LOG_LEVEL=INFO
SWL_INGEST_IMAGE=${SWL_INGEST_IMAGE:-swl-ingest:local}
SWL_ROLLOUT_CHECKLIST=stream-server-test
EOF

cat > "$T/test.yml" <<EOF
services:
  ingest-control:
    profiles: [never]
  rest-api:
    image: python:3.12-alpine
    command: ["python3", "-I", "/standin/control-standin.py", "--secrets-file", "/secrets/secrets",
              "--keys-file", "/secrets/keys", "--bind", "0.0.0.0", "--port", "8090"]
    volumes:
      - $HERE/scripts/obs-plugin/control-standin.py:/standin/control-standin.py:ro
      - $T/secrets:/secrets:ro
    networks:
      stream-server:
        aliases: [ingest-control]
  ingest-media:
    ports: !override ["127.0.0.1::8888/udp", "127.0.0.1::9000/udp"]
  srtla-receiver:
    ports: !override ["127.0.0.1::5000/udp"]
EOF
inputs=(ingest-media)
if [ "$MODE" = side-by-side ]; then
  inputs+=(ingest-rust)
  cat >> "$T/test.yml" <<EOF
  ingest-rust:
    ports: !override ["127.0.0.1::8888/udp", "127.0.0.1::9000/udp"]
  srtla-receiver-rust:
    image: ${SWL_SRTLA_IMAGE:-srtla-receiver:local}
    ports: !override ["127.0.0.1::5000/udp"]
EOF
fi
cat >> "$T/test.yml" <<EOF
networks:
  stream-server:
    name: $PROJECT
EOF
# The old stack's images, and the old ingest-media's env and start order
# (the stand-in for ingest-control); the Rust overlay, later on the command
# line, replaces all three for the ingest-media service.
cat > "$T/old.yml" <<EOF
services:
  ingest-media:
    image: ${SWL_MEDIA_IMAGE:-ingest-media:local}
    env_file: !override [$T/test.env]
    depends_on: !override [rest-api]
  srtla-receiver:
    image: ${SWL_SRTLA_IMAGE:-srtla-receiver:local}
EOF
overlay=docker-compose.rust.yml
[ "$MODE" = side-by-side ] && overlay=docker-compose.side-by-side.yml

# The base and local files read the node .env at the checkout root; the test
# gives every service its env explicitly, so empty files do.
for f in "$IS/.env" "$IS/.env.local"; do
  [ -e "$f" ] || { : > "$f"; created+=("$f"); }
done

base=(-f "$SD/docker-compose.yml" -f "$SD/docker-compose.local.yml" -f "$T/old.yml")
files=("${base[@]}" -f "$SD/$overlay" -f "$T/test.yml")
compose() {
  docker compose --progress quiet -p "$PROJECT" --env-file "$T/test.env" "${files[@]}" "$@"
}

fail=0
check() { if "${@:2}"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
hostport() { compose port --protocol udp "$1" "$2" | tail -1; }
started() { docker inspect -f '{{.State.StartedAt}}' "$(compose ps -q "$1")"; }
standin() { compose logs --no-log-prefix rest-api 2>/dev/null | grep -c "$1" || true; }

# The committed host ports (no test overlay), each used once.
plan="$(docker compose -p "$PROJECT" --env-file "$T/test.env" -f "$SD/docker-compose.yml" -f "$SD/$overlay" \
  config --format json | jq -r '.services[] | .ports[]? | "\(.published)/\(.protocol)"' | sort)"
echo "     planned host ports: $(echo $plan)"
check "planned host ports do not clash" test -z "$(uniq -d <<<"$plan")"

compose up -d --no-build --quiet-pull >/dev/null
sleep 3
check "all services running" test "$(compose ps --status running -q | wc -l)" -eq "$(compose config --services | wc -l)"
check "no ingest-control container" test -z "$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
  --filter label=com.docker.compose.service=ingest-control)"

# One encode, one SRT sender per input (tee).
urls=()
for s in "${inputs[@]}"; do
  urls+=("[f=mpegts]srt://$(hostport "$s" 8888)?streamid=$STREAM_KEY&latency=200000")
done
tee_arg="$(IFS='|'; echo "${urls[*]}")"
"$FFMPEG" -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=640x360:rate=30 \
  -f lavfi -i sine=frequency=440:sample_rate=48000 -t 45 -map 0:v -map 1:a \
  -c:v libx264 -preset ultrafast -tune zerolatency -g 30 -pix_fmt yuv420p -b:v 1500k \
  -c:a aac -b:a 128k -f tee "$tee_arg" </dev/null >"$T/sender.log" 2>&1 &
SENDER=$!
sleep 6

pulls=()
for s in "${inputs[@]}"; do
  timeout 30 "$FFMPEG" -hide_banner -loglevel error \
    -i "srt://$(hostport "$s" 9000)?streamid=$OUTPUT_KEY&latency=300000" \
    -t 8 -c copy -f mpegts - </dev/null >"$T/$s.ts" 2>"$T/$s.pull.log" &
  pulls+=($!)
done
wait "${pulls[@]}" || true

for s in "${inputs[@]}"; do
  probe="$(ffprobe -v error -count_packets -show_entries stream=codec_name,nb_read_packets \
    -of csv=p=0 "$T/$s.ts" 2>/dev/null | sort -u | tr '\n' ' ')"
  echo "     $s output pull: $(stat -c %s "$T/$s.ts") bytes, streams (codec,packets): $probe"
  vpk="$(sed -n 's/.*h264,\([0-9]*\).*/\1/p' <<<"$probe")"
  check "$s: OBS output pull has H.264 (>= 100 packets) and AAC" \
    bash -c "[ '${vpk:-0}' -ge 100 ] && grep -q aac <<<'$probe'"
done
# ingest-media authorizes at ingest-control, the Rust ingest opens at rest-api.
check "every input authorized at the stand-in" test "$(( $(standin 'authorize: 200') + $(standin 'open: 201') ))" -eq "${#inputs[@]}"

if [ "$MODE" = drop-in ]; then
  check "the ingest-media service runs the Rust ingest" \
    bash -c "docker inspect -f '{{.Config.Image}}' $(compose ps -q ingest-media) | grep -qx '${SWL_INGEST_IMAGE:-swl-ingest:local}'"
  before="$(started srtla-receiver)"
  # A changed ingest-media config (as a new SWL_INGEST_IMAGE tag would be):
  # a plain `up -d` recreates only the ingest, stopping it mid-stream.
  SWL_ROLLOUT_CHECKLIST=stream-server-test-2 compose up -d --no-build
  sleep 2
  check "docker stop of the ingest mid-stream delivered session-end" test "$(standin 'session-end: 200')" -ge 1
  check "srtla_rec restarted with the recreated ingest" test "$(started srtla-receiver)" != "$before"

  # Rollback: the same project without the overlay brings ingest-media back.
  before="$(started srtla-receiver)"
  files=("${base[@]}" -f "$T/test.yml")
  compose up -d --no-build
  sleep 2
  check "rollback: the ingest-media service runs ingest-media again" \
    bash -c "docker inspect -f '{{.Config.Image}}' $(compose ps -q ingest-media) | grep -qx '${SWL_MEDIA_IMAGE:-ingest-media:local}'"
  check "rollback: srtla_rec restarted with it" test "$(started srtla-receiver)" != "$before"
fi

for s in srtla-receiver srtla-receiver-rust; do
  [ -n "$(compose ps -q "$s" 2>/dev/null)" ] || continue
  echo "--- $s log (last lines)"; compose logs --no-log-prefix "$s" 2>&1 | tail -2
done
if [ "$fail" = 0 ]; then echo "PASS $MODE"; else
  echo "--- sender"; tail -5 "$T/sender.log"
  for s in "${inputs[@]}"; do echo "--- $s"; compose logs --no-log-prefix "$s" 2>&1 | tail -15; done
  echo "FAIL $MODE"; exit 1
fi
