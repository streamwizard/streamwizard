#!/usr/bin/env bash
# Put the full stack (up.sh) on the internet for Wi-Fi + LTE phone tests:
# a named Cloudflare Tunnel for HTTP/WebSocket (compose profile `tunnel`,
# service cloudflared) and a DNS-only ingest name on this PC's public IP.
#
#   infra/docker/full-stack/tunnel.sh        create/route the tunnel, start both
#   infra/docker/full-stack/tunnel.sh down   stop it (tunnel and DNS stay)
#
# Once, by hand:
#   cloudflared tunnel login     (browser; pick the zone, writes ~/.cloudflared/cert.pem)
#   an `ingest<suffix>` A record -> this PC's public IP, DNS only (grey cloud),
#     in the dashboard. If the IP changes, update the record.
#   export SWL_TUNNEL_ZONE=<your domain> and SWL_TUNNEL_SUFFIX=-<random text>
#     in your shell profile: up.sh needs them too. The ingest name shows this
#     PC's public IP to anyone who knows it, so pick a suffix nobody can guess.
#
# Hostnames (<name><suffix>.<zone>, so api-x7k2.example.com):
#   api   -> rest-api :8080      ws      -> ws-server :8000
#   app   -> web :3000           overlay -> web-overlay :3001
#   obs   -> obs-instance-manager (obs_nodes.api_url, as in production)
#   ingest: the A record above, UDP 7000 via the router port forward.
# Existing DNS records are never overwritten: `route dns` fails instead.
# Local Supabase is NOT exposed: its sb_secret_ key is the CLI's public
# default. The services here verify logins through Supabase Auth, so Auth must
# run with its own JWT secret (SWIRL-406, docs/live/dev/local-development.md); the
# tunnel refuses anything else. It checks only at start: after any
# `supabase start`, run `tunnel.sh` again.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
zone="${SWL_TUNNEL_ZONE:-}"
suffix="${SWL_TUNNEL_SUFFIX:-}"
name="${SWL_TUNNEL_NAME:-swl-dev}"
dir="$here/.secrets/cloudflared"
export SWL_UID="$(id -u)" SWL_GID="$(id -g)"
die() { echo "tunnel: $*" >&2; exit 1; }

# The panel opens the node at obs_nodes.api_url from the browser: an https
# page on the tunnel can't reach http://localhost:3100, so it moves there too.
node_url() {
  local n
  n="$(docker exec supabase_db_streamwizard psql -U postgres -qAtc \
    "update obs_nodes set api_url='$1' where name='local-wsl' returning 1" | grep -c 1 || true)"
  [ "$n" = 1 ] || die "obs node local-wsl not found in the local DB"
}

if [ "${1:-}" = "down" ]; then
  "$here/up.sh" --profile tunnel stop cloudflared
  node_url "http://localhost:${OIM_PORT:-3100}"
  exit
fi

[ -n "$zone" ] || die "set SWL_TUNNEL_ZONE to your own domain"
[ -n "$suffix" ] || die "set SWL_TUNNEL_SUFFIX to a dash and some random text"
[ -f "$HOME/.cloudflared/cert.pem" ] || die "run: cloudflared tunnel login"
# Anyone could forge a login for these services with the public default secret.
# Allow-list, not deny-list: also rejects an empty value or a literal env(...).
docker exec supabase_auth_streamwizard printenv GOTRUE_JWT_SECRET 2>/dev/null \
  | grep -qxE '[0-9a-f]{64}' \
  || die "local Supabase Auth does not run with its own random JWT secret (SWIRL-406, docs/live/dev/local-development.md)"

umask 077
mkdir -p "$dir"
cloudflared tunnel info "$name" >/dev/null 2>&1 || cloudflared tunnel create "$name" >/dev/null
[ -f "$dir/creds.json" ] || cloudflared tunnel token --cred-file "$dir/creds.json" "$name" >/dev/null

declare -A routes=(
  [api$suffix]=http://net:8080 [ws$suffix]=http://net:8000
  [app$suffix]=http://net:3000 [overlay$suffix]=http://net:3001
  [obs$suffix]=http://obs-instance-manager:3000
)
{
  echo "tunnel: $name"
  echo "credentials-file: /etc/cloudflared/creds.json"
  echo "ingress:"
  for h in "${!routes[@]}"; do
    printf '  - hostname: %s.%s\n    service: %s\n' "$h" "$zone" "${routes[$h]}"
  done
  echo "  - service: http_status:404"
} > "$dir/config.yml"

for h in "${!routes[@]}"; do
  out="$(cloudflared tunnel route dns "$name" "$h.$zone" 2>&1)" \
    || grep -q "already configured to route" <<<"$out" || die "route $h.$zone: $out"
done

node_url "https://obs$suffix.$zone"

# --no-deps: never recreate `net` here (that cuts the five apps off).
"$here/up.sh" --profile tunnel up -d --no-build --no-deps cloudflared
for h in "${!routes[@]}"; do echo "https://$h.$zone"; done
echo "ingest: ingest$suffix.$zone:7000/udp (A record, DNS only)"
