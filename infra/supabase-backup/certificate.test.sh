#!/usr/bin/env bash
# Checks with a real database that both backups, this one and the one before a
# release, only connect to a server whose certificate and name are right.
#
# It builds the backup image and starts a database with a certificate of its own.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
source "$here/release/lib.sh"
tmp="$(mktemp -d)"
image="supabase-backup-test-$$" database=""
trap 'docker rm -f "$database" >/dev/null 2>&1 || true; docker rmi "$image" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
cd "$tmp"
failures=0

# A certificate for db.test, signed by a root of our own.
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Test root" -keyout ca.key -out ca.crt 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=db.test" -keyout server.key -out server.csr 2>/dev/null
openssl x509 -req -days 2 -in server.csr -CA ca.crt -CAkey ca.key -extfile <(echo "subjectAltName=DNS:db.test") -out server.crt 2>/dev/null

docker build -q -t "$image" "$here" >/dev/null
database="$(docker run -d -p 127.0.0.1::5432 -e POSTGRES_HOST_AUTH_METHOD=trust -v "$tmp:/tls:ro" "$TOOLS_IMAGE" \
  bash -c 'install -o postgres -m 600 /tls/server.key /tls/server.crt /var/lib/postgresql/ &&
    exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/var/lib/postgresql/server.crt -c ssl_key_file=/var/lib/postgresql/server.key')"
port="$(docker port "$database" 5432/tcp | cut -d: -f2)"
# Over TCP: while the image sets itself up, the server only has its socket.
for _ in $(seq 60); do docker exec "$database" pg_isready -q -h 127.0.0.1 && break; sleep 1; done
docker exec "$database" psql -q -h 127.0.0.1 -U postgres \
  -c "CREATE TABLE public.users AS SELECT md5(i::text) FROM generate_series(1, 5000) i"

# The name in the address is what the certificate has to say; hostaddr is where
# it really connects to. sslmode=disable: an address can't switch the check off.
url() { echo "postgresql://postgres@$1:$port/postgres?hostaddr=127.0.0.1&sslmode=disable"; }

nightly() { # <name in the address> <root certificate, empty for the usual one>
  rm -rf backups && mkdir backups
  docker run --rm --network host -v "$tmp:/tls:ro" -v "$tmp/backups:/backups" ${2:+-e "PGSSLROOTCERT=/tls/$2"} \
    -e SUPABASE_URL="$(url "$1")" -e PGPASSWORD=unused -e BACKUP_PASSPHRASE=test -e DISCORD_WEBHOOK=http://127.0.0.1:9 \
    "$image" python -c "from backup import run_backup; run_backup()"
  ls backups/streamwizard-*.gpg
}
release() {
  rm -rf work && mkdir work
  (${2:+export CA_FILE="$tmp/$2"}
    source "$here/release/lib.sh"
    DATABASE_URL="$(url "$1")" BACKUP_PASSPHRASE=test dump_encrypted "$tmp/work" test.dump.gpg)
}

check() { # <case> <command...>
  local name="$1"
  shift
  if "$@" >out 2>&1; then
    echo "ok   $name"
  else
    echo "FAIL $name"
    tail -30 out
    failures=$((failures + 1))
  fi
}
refuses() { local text="$1"; shift; ! "$@" >refused 2>&1 && cat refused && grep -qF -- "$text" refused; }

for backup in nightly release; do
  check "$backup: works with the right certificate" "$backup" db.test ca.crt
  check "$backup: fails with a certificate Supabase didn't sign" refuses "certificate verify failed" "$backup" db.test ""
  check "$backup: fails when the certificate is for another server" refuses "does not match host name" "$backup" other.test ca.crt
done

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
