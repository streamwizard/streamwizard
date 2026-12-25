#!/usr/bin/env bash
# Waits until every service of the stack answers or gave up, and says which is which.
# up.sh ends with it; run it by hand to look again. Fails when one doesn't work.
# STATUS_SKIP=<service> leaves one out, STATUS_WAIT is the most seconds to wait.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
wait_s="${STATUS_WAIT:-300}"
port() { grep -s "^$1=" "$here/.env" | cut -d= -f2 | grep . || echo "$2"; }
services() { "$here/up.sh" --profile '*' ps -a --format json | jq -rs 'flatten | .[] | select(.Service != "deps" and .Service != env.STATUS_SKIP) | [.Service, .State, .Health] | @tsv' | sort; }

end=$((SECONDS + wait_s))
while grep -qE $'\tstarting$|\tcreated\t|\trestarting\t' <<<"$(services)" && [ "$SECONDS" -lt "$end" ]; do sleep 2; done

failed=0
echo
while IFS=$'\t' read -r name state health; do
  if [ "$state" = running ] && { [ -z "$health" ] || [ "$health" = healthy ]; }; then
    echo "  ok    $name"
  else
    echo "  FAIL  $name (${health:-$state})   infra/dev-stack/up.sh logs --tail 50 $name"
    failed=1
  fi
done < <(services)
cat <<T

  Website   http://localhost:$(port WEB_PORT 3000)
  Overlays  http://localhost:$(port OVERLAY_PORT 3001)
  Admin     http://localhost:$(port ADMIN_PORT 3003)
  Database  http://localhost:54323
T
exit "$failed"
