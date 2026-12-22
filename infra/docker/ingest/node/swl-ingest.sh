#!/usr/bin/env bash
# Update and roll back the Rust ingest on a stream box (SWIRL-150). Run it in
# the node's install dir, next to docker-compose.yml and .env, as the user
# that runs compose there:
#
#   ./swl-ingest.sh update <version> [--wait SECONDS]
#   ./swl-ingest.sh rollback [--wait SECONDS]
#   ./swl-ingest.sh status
#
# <version>: an image tag of the node's current image repository
# (ghcr.io/streamwizard/swl-ingest:sha-<commit> from CI: `sha-<commit>`) or
# a full image reference. Never :latest.
#
# update  1. checks the version against the compose file (nothing changes
#            when a setting is missing),
#         2. pulls the image (a failed pull changes nothing; an image already
#            on the node is used when the registry does not answer),
#         3. waits up to --wait seconds (default 600) for the node's running
#            streams to end, as the Rust ingest counts them (`ingest health
#            --json` in its container: sessions_running), then drains the rest:
#            recreating the ingest sends it SIGTERM, which ends every session
#            at rest-api; senders reconnect to the new one. When the ingest
#            does not answer, it stops (nothing changed) unless --wait 0 says
#            to drain whatever runs,
#         4. writes SWL_INGEST_IMAGE (the old one goes to
#            SWL_INGEST_PREVIOUS_IMAGE) and runs `docker compose up -d
#            --remove-orphans` (drops the srtla-receiver of a compose file
#            from before SWIRL-473, which held UDP 5000),
#         5. puts the old image back when the new container does not stay up
#            for 10 s.
# rollback  the same to SWL_INGEST_PREVIOUS_IMAGE (a second rollback goes
#           forward again).
# status  configured, previous and running image, running streams.
#
# One update or rollback at a time (flock on .swl-ingest.lock). .env is
# rewritten through .env.tmp and a rename, so it is never half written.
#
# The install dir: docker-compose.yml and .env.example next to this file
# (SWL_INGEST_IMAGE and SWL_ROLLOUT_CHECKLIST set). Needs flock and timeout.
# Every version the ingest runs is reported to the panel
# (ingest_nodes.ingest_version) by the ingest itself, at start-up through
# rest-api (SWIRL-425).
set -euo pipefail
cd "$(dirname "$0")"

DEFAULT_WAIT=600
HEALTHY_AFTER=10

usage() { sed -n '2,/^set /{/^set /!p}' "$0" >&2; exit 2; }
die() { echo "[swl-ingest] error: $*" >&2; exit 1; }
log() { echo "[swl-ingest] $*"; }
compose() { docker compose "$@"; }
# .env decides these, not the caller's shell (compose prefers the shell's).
unset SWL_INGEST_IMAGE SWL_INGEST_PREVIOUS_IMAGE COMPOSE_FILE COMPOSE_PROJECT_NAME

[ -f .env ] || die "no .env here; run this in the node's install dir"
# A value as compose reads it: `export`, blanks around =, quotes, and a
# ` # comment` after an unquoted value are allowed.
envget() {
  sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=[[:space:]]*//p" .env | tail -1 | tr -d '\r' |
    sed -E -e "s/^\"(.*)\"[[:space:]]*(#.*)?$/\\1/;t" -e "s/^'(.*)'[[:space:]]*(#.*)?$/\\1/;t" \
      -e 's/[[:space:]]+#.*$//' -e 's/[[:space:]]*$//'
}
# envset KEY value [KEY value]: all in one write, through a copy (same owner
# and mode) and a rename, so .env is never half written.
envset() {
  local keys="" i
  for ((i = 1; i < $#; i += 2)); do keys="$keys|${!i}"; done
  cp -p .env .env.tmp
  { grep -Ev "^[[:space:]]*(export[[:space:]]+)?(${keys#|})[[:space:]]*=" .env || true
    while [ $# -ge 2 ]; do printf '%s=%s\n' "$1" "$2"; shift 2; done; } >.env.tmp
  mv .env.tmp .env
}

# An image's repository: the reference without its tag or digest.
repo_of() {
  local r="${1%@*}"
  case "${r##*/}" in *:*) r="${r%:*}" ;; esac
  echo "$r"
}

SVC=ingest # the Rust ingest's service in docker-compose.yml

# Running streams on this node: the Rust ingest's sessions_running (phone
# sessions until they end, a phone silent in a tunnel too; SRT and SRTLA
# senders from their accept), or "?" when it does not answer (stopped,
# paused, hung, or an image older than SWIRL-427).
active() {
  local n
  n="$(timeout 15 docker compose exec -T "$SVC" ingest health --json 2>/dev/null |
    sed -n 's/.*"sessions_running": *\([0-9][0-9]*\).*/\1/p')" || true
  echo "${n:-?}"
}

wait_for_streams() { # <seconds>
  local deadline=$((SECONDS + $1)) n last=""
  while :; do
    n="$(active)"
    case "$n" in
      "?")
        [ "$1" = 0 ] || die "running streams unknown: the ingest does not answer 'ingest health --json' (down, hung, or older than SWIRL-427). Nothing changed. --wait 0 drains whatever runs."
        log "running streams unknown (the ingest does not answer); --wait 0: draining whatever runs"
        return
        ;;
      0) log "no running streams"; return ;;
    esac
    if [ "$SECONDS" -ge "$deadline" ]; then
      log "draining $n running stream(s): the ingest ends them at rest-api, senders reconnect"
      return
    fi
    [ "$n" = "$last" ] || log "waiting for $n running stream(s) to end (up to $((deadline - SECONDS)) s)"
    last="$n"
    sleep 5
  done
}

running_ok() { # <image>: the ingest runs it and has not restarted
  local id
  id="$(compose ps -q "$SVC")"
  [ -n "$id" ] && [ "$(docker inspect -f '{{.Config.Image}} {{.State.Running}} {{.RestartCount}}' "$id")" = "$1 true 0" ]
}

# switch <image> <seconds to wait>: steps 1-5 above.
switch() {
  local target="$1" wait="$2" current previous bad help
  [[ "$target" =~ ^[A-Za-z0-9./:@_-]+$ ]] || die "not an image reference: $target"
  current="$(envget SWL_INGEST_IMAGE)"
  previous="$(envget SWL_INGEST_PREVIOUS_IMAGE)"
  [ -n "$current" ] || die "no SWL_INGEST_IMAGE in .env: set up the node first (.env.example)"
  [[ "$current" =~ ^[A-Za-z0-9./:@_-]+$ ]] || die "SWL_INGEST_IMAGE in .env is not an image reference: $current"
  [[ "$previous" =~ ^[A-Za-z0-9./:@_-]*$ ]] || die "SWL_INGEST_PREVIOUS_IMAGE in .env is not an image reference: $previous"
  case "${target##*/}" in
    *@*) ;;
    *:latest | *:) die "$target: pin a version, not :latest" ;;
    *:*) ;;
    *) die "$target: no tag" ;;
  esac
  if [ "$target" = "$current" ] && running_ok "$target"; then
    log "already running $target"
    return
  fi
  SWL_INGEST_IMAGE="$target" compose config --images 2>/dev/null | grep -qxF "$target" ||
    die "compose would not run $target: are SWL_ROLLOUT_CHECKLIST and the other settings in .env set? ($(SWL_INGEST_IMAGE="$target" compose config 2>&1 >/dev/null | tail -1))"
  # Every image pinned: no :latest, no missing tag.
  bad="$(SWL_INGEST_IMAGE="$target" compose config --images | awk -F/ '$NF !~ /[:@]/ || $NF ~ /:latest$/' | tr '\n' ' ')"
  [ -z "$bad" ] || die "pin every image in .env, not :latest: $bad"
  log "pulling $target"
  if ! docker pull -q "$target" >/dev/null; then
    docker image inspect "$target" >/dev/null 2>&1 || die "cannot pull $target, and it is not on this node"
    log "pull failed; using the copy of $target already on this node"
  fi
  # This compose file has no srtla_rec: an image without the built-in SRTLA
  # front (before SWIRL-469) would start and answer /health with SRTLA off.
  help="$(docker run --rm --entrypoint ingest "$target" --help 2>&1 || true)"
  grep -qF SWL_SRTLA_LISTEN <<<"$help" ||
    die "$target has no built-in SRTLA front (SWL_SRTLA_LISTEN, SWIRL-469): SRTLA would be off. Nothing changed"
  wait_for_streams "$wait"
  log "switching $SVC from $current to $target"
  # Re-running a crashed current version keeps the real previous one.
  if [ "$current" = "$target" ]; then envset SWL_INGEST_IMAGE "$target"
  else envset SWL_INGEST_IMAGE "$target" SWL_INGEST_PREVIOUS_IMAGE "$current"; fi
  # A failed `up` falls through to the check and the revert below.
  compose up -d --remove-orphans || log "docker compose up failed"
  sleep "$HEALTHY_AFTER"
  # Up, not restarted, and its /health answers (a hung dispatcher does not).
  if running_ok "$target" && [ "$(active)" != "?" ]; then
    log "running $target; previous: $current (./swl-ingest.sh rollback)"
    return
  fi
  compose logs --tail 20 "$SVC" >&2 || true
  log "$target did not stay up ($(docker inspect -f 'running={{.State.Running}} restarts={{.RestartCount}}' "$(compose ps -q "$SVC")" 2>/dev/null), health: $(active) streams); back to $current"
  envset SWL_INGEST_IMAGE "$current" SWL_INGEST_PREVIOUS_IMAGE "$previous"
  compose up -d --remove-orphans || log "docker compose up failed"
  sleep "$HEALTHY_AFTER"
  running_ok "$current" ||
    die "update to $target failed, and $current did not come back either: the ingest is DOWN. .env is back on $current; see 'docker compose ps' and 'docker compose logs $SVC'"
  die "update to $target failed; the node runs $current again"
}

cmd="${1:-}"
[ $# -gt 0 ] && shift
target=""
if [ "$cmd" = update ]; then
  [ $# -gt 0 ] || usage
  target="$1"
  shift
fi
wait="$DEFAULT_WAIT"
while [ $# -gt 0 ]; do
  case "$1" in
    --wait) [ $# -ge 2 ] && [[ "$2" =~ ^(0|[1-9][0-9]{0,5})$ ]] || usage; wait="$2"; shift 2 ;;
    *) usage ;;
  esac
done

if [ "$cmd" = update ] || [ "$cmd" = rollback ]; then
  exec 9>.swl-ingest.lock
  flock -n 9 || die "another swl-ingest run is active"
  # A dropped SSH session must not stop it between the .env write and the
  # check and revert. Still better run in tmux or `systemd-run`.
  trap '' HUP
fi

case "$cmd" in
  update)
    [[ "$target" =~ ^[A-Za-z0-9./:@_-]+$ ]] || die "not an image tag or reference: $target"
    # A bare tag is one of the current image's repository.
    case "$target" in */* | *:* | *@*) ;; *) target="$(repo_of "$(envget SWL_INGEST_IMAGE)"):$target" ;; esac
    switch "$target" "$wait"
    ;;
  rollback)
    target="$(envget SWL_INGEST_PREVIOUS_IMAGE)"
    [ -n "$target" ] || die "no SWL_INGEST_PREVIOUS_IMAGE in .env: nothing to roll back to"
    switch "$target" "$wait"
    ;;
  status)
    log "configured: $(envget SWL_INGEST_IMAGE)"
    log "previous:   $(envget SWL_INGEST_PREVIOUS_IMAGE)"
    id="$(compose ps -q "$SVC")"
    if [ -n "$id" ]; then
      log "running:    $(docker inspect -f '{{.Config.Image}}, started {{.State.StartedAt}}, restarts {{.RestartCount}}, restart policy {{.HostConfig.RestartPolicy.Name}}' "$id")"
    else
      log "running:    nothing ($SVC is not up)"
    fi
    log "running streams: $(active)"
    ;;
  *) usage ;;
esac
