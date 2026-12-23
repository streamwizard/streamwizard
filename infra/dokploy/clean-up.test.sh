#!/usr/bin/env bash
# Tests clean-up.sh with a stand-in for docker, so nothing on this computer is
# touched.
#
# Usage: infra/dokploy/clean-up.test.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

days_ago() { date -u -d "$1 days ago" +%Y-%m-%dT%H:%M:%S.123456789Z; }
now="$(days_ago 0)" old="$(days_ago 5)"
export now old CALLS="$tmp/calls"

# The server: an app that runs, a container of its last version that stopped
# today and one that stopped five days ago, a tool somebody stopped by hand, and
# an unnamed image for each of them, plus one of today and one nobody uses.
mkdir "$tmp/bin"
cat >"$tmp/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
case "$*" in
  "ps -aq --no-trunc --filter status=exited"*"--filter label=com.docker.swarm.service.id") printf '%s\n' stopped-today stopped-long-ago ;;
  "ps -aq --no-trunc --filter status=exited"*) printf '%s\n' stopped-today stopped-long-ago tool ;;
  "ps -aq --no-trunc") printf '%s\n' running stopped-today stopped-long-ago tool ;;
  "inspect --format {{.State.FinishedAt}} {{.Name}} stopped-today") echo "$now /app.1.b" ;;
  "inspect --format {{.State.FinishedAt}} {{.Name}} stopped-long-ago") echo "$old /app.1.a" ;;
  "inspect --format {{.State.FinishedAt}} {{.Name}} tool") echo "$old /tool" ;;
  "inspect --format {{.Image}} "*) echo "sha256:image-of-${*: -1}" ;;
  "images -q --no-trunc --filter dangling=true")
    printf 'sha256:%s\n' image-of-running image-of-stopped-today image-of-stopped-long-ago image-of-tool image-made-today image-nobody-uses ;;
  "image inspect --format {{.Created}} sha256:image-made-today") echo "$now" ;;
  "image inspect --format {{.Created}} "*) echo "$old" ;;
  version | "system df") echo "(about Docker)" ;;
  "rm "* | "image rm "* | "builder prune "*) echo "$*" >>"$CALLS" ;;
  *) echo "unexpected: docker $*" >&2 && exit 64 ;;
esac
DOCKER
chmod +x "$tmp/bin/docker"
export PATH="$tmp/bin:$PATH"

check() { # <case> <wanted> <got>
  if [ "$2" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1. Wanted:"$'\n'"$2"$'\n'"Got:"$'\n'"$3"
    failures=$((failures + 1))
  fi
}

: >"$CALLS"
out="$("$here/clean-up.sh")"
check "without --yes nothing is removed" "" "$(cat "$CALLS")"
check "it shows what it would remove" "1 container(s) and 2 image(s), and the build cache that wasn't used for 48 hours." "$(grep 'container(s)' <<<"$out")"

"$here/clean-up.sh" --yes >/dev/null
check "--yes removes the old container, its image and the unused one" "rm stopped-long-ago
image rm sha256:image-nobody-uses
image rm sha256:image-of-stopped-long-ago
builder prune --force --filter until=48h" "$(cat "$CALLS")"

: >"$CALLS"
HOURS=200 "$here/clean-up.sh" --yes >/dev/null
check "HOURS keeps things longer" "builder prune --force --filter until=200h" "$(cat "$CALLS")"

: >"$CALLS"
for arguments in "HOURS=1 --yes" "HOURS=x --yes" "HOURS=48 --force"; do
  read -r setting argument <<<"$arguments"
  status=0
  env "$setting" "$here/clean-up.sh" "$argument" >/dev/null 2>&1 || status=$?
  check "$arguments is refused" "2, removed: " "$status, removed: $(cat "$CALLS")"
done

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
