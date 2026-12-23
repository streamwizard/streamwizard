# shellcheck shell=bash
# Shared by backup.sh and restore.sh. The Postgres tools and gpg come from this
# image, so they are the same on a runner and on a laptop. The major version is
# the database's: pg_dump refuses a newer server.
TOOLS_IMAGE="postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57"

# What the certificate of the database server is checked against.
CA_FILE="${CA_FILE:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/supabase-ca.crt}"

# The address, but only for a server whose certificate and name are right. The
# last sslmode in it counts. A database on this machine needs no certificate.
checked_url() { # <database url>
  case "$1" in
    *@127.0.0.1:* | *@localhost:*) echo "$1" ;;
    *\?*) echo "$1&sslmode=verify-full&sslrootcert=/ca.crt" ;;
    *) echo "$1?sslmode=verify-full&sslrootcert=/ca.crt" ;;
  esac
}

# Runs a bash script in the image, with <folder> as /work. The host's network,
# so a database on this machine works too.
in_tools() { # <folder> <script> [args]...
  local folder="$1" script="$2"
  shift 2
  DATABASE_URL="$(checked_url "$DATABASE_URL")" docker run --rm -i --network host -e DATABASE_URL -e BACKUP_PASSPHRASE \
    -v "$folder:/work" -v "$CA_FILE:/ca.crt:ro" -w /work "$TOOLS_IMAGE" bash -euo pipefail -c "$script" bash "$@"
}

# Dumps DATABASE_URL to <folder>/<name>, encrypted with BACKUP_PASSPHRASE, and
# reads the file back: it has to decrypt and hold the accounts.
dump_encrypted() { # <folder> <name>
  export DATABASE_URL BACKUP_PASSPHRASE
  # shellcheck disable=SC2016 # expands in the container
  in_tools "$1" '
    encrypt() { gpg --batch --quiet --yes --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 --output "$1" 3<<<"$BACKUP_PASSPHRASE"; }
    decrypt() { gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$1" 3<<<"$BACKUP_PASSPHRASE"; }
    pg_dump --format=custom --no-password --lock-wait-timeout=60s "$DATABASE_URL" 2>/work/pg_dump.log | encrypt "$1" || { cat /work/pg_dump.log >&2; exit 1; }
    decrypt "$1" >/work/check.dump
    pg_restore --list /work/check.dump >/work/check.list
    grep -q " TABLE DATA public users " /work/check.list || { echo "The backup holds no accounts." >&2; exit 1; }
    rm /work/check.dump /work/check.list /work/pg_dump.log
    chown "$(stat -c %u:%g /work)" "$1"' "$2"
}
