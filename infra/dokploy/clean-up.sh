#!/usr/bin/env bash
# Removes what builds and deploys leave behind on the Dokploy server. Without
# --yes it only shows what it would remove.
#
#   - containers of an earlier version of an app, stopped more than HOURS ago.
#     The monitoring reads the exit code of a stopped container for a day.
#   - images without a name that no container uses, older than HOURS: every new
#     build takes the name from the one before
#   - what builds kept to be faster, and didn't use for HOURS
#
# It leaves alone: anything that runs, images with a name (an app that is scaled
# to zero needs its own to start again), containers that aren't of an app in
# Dokploy, volumes and networks.
#
# Usage: clean-up.sh [--yes]
# Env: HOURS (default 48, at least 24)
set -euo pipefail

remove=no
case "${1:-}" in
  "") ;;
  --yes) remove=yes ;;
  *) echo "Usage: clean-up.sh [--yes]" >&2 && exit 2 ;;
esac
hours="${HOURS:-48}"
if ! [[ "$hours" =~ ^[0-9]+$ ]] || [ "$hours" -lt 24 ]; then
  echo "HOURS has to be a number, 24 or more." >&2
  exit 2
fi
docker version >/dev/null
# Docker writes its times in UTC, in this order, so they compare as text.
before="$(date -u -d "$hours hours ago" +%Y-%m-%dT%H:%M:%S)"

mapfile -t stopped < <(docker ps -aq --no-trunc --filter status=exited --filter status=dead --filter label=com.docker.swarm.service.id)
containers=()
for id in "${stopped[@]}"; do
  read -r finished name < <(docker inspect --format '{{.State.FinishedAt}} {{.Name}}' "$id" 2>/dev/null) || continue
  if [[ "$finished" < "$before" ]]; then
    containers+=("$id")
    echo "container ${name#/}, stopped ${finished%%.*}"
  fi
done

# An image is in use as long as a container that stays was made from it.
used=" "
while read -r id; do
  if [[ " ${containers[*]} " != *" $id "* ]]; then used+="$(docker inspect --format '{{.Image}}' "$id" 2>/dev/null || true) "; fi
done < <(docker ps -aq --no-trunc)
images=()
while read -r id; do
  created="$(docker image inspect --format '{{.Created}}' "$id")"
  if [[ "$used" != *" $id "* && "$created" < "$before" ]]; then
    images+=("$id")
    echo "image ${id:7:12}, made ${created%%.*}"
  fi
done < <(docker images -q --no-trunc --filter dangling=true | sort -u)

echo
echo "${#containers[@]} container(s) and ${#images[@]} image(s), and the build cache that wasn't used for $hours hours."
if [ "$remove" = no ]; then
  docker system df
  echo "Nothing was removed. To remove it: clean-up.sh --yes"
  exit 0
fi

if [ "${#containers[@]}" -gt 0 ]; then docker rm "${containers[@]}" >/dev/null; fi
# One by one: an image another one is built on stays, and that is fine.
for id in "${images[@]}"; do
  docker image rm "$id" >/dev/null 2>&1 || echo "image ${id:7:12} is still needed, left alone"
done
docker builder prune --force --filter "until=${hours}h" | tail -1
docker system df
