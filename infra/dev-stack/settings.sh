# shellcheck shell=bash
# Reads the dev settings of an app from Infisical, one folder per app. For up.sh here
# and the one in infra/docker/full-stack, which `source` this. They set `die`.
#
# Written to a temp file first: a failed download never leaves an empty file. Set
# `umask 077` before, the files hold secrets.

settings_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

_save_settings() { # <app> <file> <how jq writes one setting>
  # The CLI finds the project in .infisical.json, in the main folder of the repo.
  (cd "$settings_root" && infisical export --env dev --path "/$1" --format json --silent </dev/null) \
    | jq -er "if length == 0 then error(\"no settings\") else .[] | $3 end" > "$2.tmp" \
    || die "can't read the settings of $1 in Infisical (are you signed in? infisical login)"
  mv "$2.tmp" "$2"
}

# An env file for Docker, which has one line per setting.
save_env_file() { # <app> <file>
  _save_settings "$1" "$2" \
    'if .value | contains("\n") then error("\(.key) has more than one line") else "\(.key)=\(.value)" end'
}

# A file the shell can load, for `next build` (next-dockerfile.sh). Without NODE_ENV:
# that is development, which breaks the build.
save_build_settings() { # <app> <file>
  _save_settings "$1" "$2" 'select(.key != "NODE_ENV") | "export \(.key)=\(.value | @sh)"'
}
