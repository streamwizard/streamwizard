#!/usr/bin/env bash
# Register the full stack's second ingest node (SWIRL-418) in local Supabase
# and write its key to $SWL_INGEST_B_ENV_FILE. Run once, then start the stack
# with COMPOSE_PROFILES=node-b infra/docker/full-stack/up.sh. Running it again
# makes a new key; rest-api caches the old one for up to 1 h.
#
# Both nodes get their plugin address (ingest:7001, ingest-b:7001 on obs-net).
# Node B's phone address is the same host as node A on port 7002 (router port
# forward and a Windows Firewall rule for UDP 7002). Needs the SWIRL-418
# migration. `up.sh down` stops it too (all profiles).
#
# Node B is a live node for every phone at once: run it only while holding
# the stack lock, and `park` it (maintenance) or `remove` it when done.
#
#   infra/docker/full-stack/node-b.sh            register / new key / unpark
#   infra/docker/full-stack/node-b.sh park       maintenance on: no new sessions
#   infra/docker/full-stack/node-b.sh remove     delete node B's row (and key)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)"
env_file="${SWL_INGEST_B_ENV_FILE:-$(dirname "$repo")/infra/docker/ingest/.env.local-b}"
db="${SUPABASE_DB_CONTAINER:-supabase_db_streamwizard}"
node_a="${NODE_A_NAME:-ingest-dev}"
sql() { docker exec -i "$db" psql -U postgres -v ON_ERROR_STOP=1 -tAq "$@"; }

if [ "${1:-}" = park ]; then
  sql -c "UPDATE ingest_nodes SET maintenance = true WHERE name = 'ingest-b'"
  echo "node-b: parked"
  exit
fi
if [ "${1:-}" = remove ]; then
  sql -c "DELETE FROM ingest_nodes WHERE name = 'ingest-b'"
  rm -f "$env_file"
  echo "node-b: removed"
  exit
fi

key="$(openssl rand -hex 32)"
hash="$(printf '%s' "$key" | sha256sum | cut -d' ' -f1)"
sql -v node_a="$node_a" -v hash="$hash" <<'SQL'
UPDATE ingest_nodes SET plugin_host = 'ingest', plugin_port = 7001 WHERE name = :'node_a';
INSERT INTO ingest_nodes (name, status, public_hostname, public_ip, live_port, region_id, plugin_host, plugin_port)
SELECT 'ingest-b', 'linked', public_hostname, public_ip, 7002, region_id, 'ingest-b', 7001
FROM ingest_nodes WHERE name = :'node_a'
ON CONFLICT (name) DO UPDATE SET public_hostname = EXCLUDED.public_hostname,
  public_ip = EXCLUDED.public_ip, region_id = EXCLUDED.region_id, maintenance = false;
DELETE FROM ingest_node_api_keys WHERE node_id = (SELECT id FROM ingest_nodes WHERE name = 'ingest-b');
INSERT INTO ingest_node_api_keys (node_id, key_hash)
SELECT id, :'hash' FROM ingest_nodes WHERE name = 'ingest-b';
SQL
[ "$(sql -c "SELECT count(*) FROM ingest_nodes WHERE name = 'ingest-b'")" = 1 ] \
  || { echo "node-b: no node row (is $node_a there?)" >&2; exit 1; }
umask 077
printf 'SWL_NODE_API_KEY=%s\n' "$key" >"$env_file"
echo "node-b: registered; key in $env_file"
