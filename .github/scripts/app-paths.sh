#!/usr/bin/env bash
# What the image of an app on the Dokploy server is made of: the app, the shared
# packages it uses (and those they use), and the files at the root every build
# reads. Worked out from the package.json files, so it can't be out of date.
#
# Usage: app-paths.sh <app>    one path per line, for git
#        app-paths.sh --watch  one line per app for Dokploy's "Watch Paths", as
#                              kept in infra/dokploy/watch-paths.txt
set -euo pipefail
cd "$(dirname "$0")/../.."

bun_apps="web-streamwizard web-overlay web-admin rest-api ws-server streamwizard-bot discord-bot alert-worker workflow-engine"

# The @repo packages in a package.json. Development ones too: the web apps build
# with them.
uses() { # <folder>
  jq -r '(.dependencies // {}) + (.devDependencies // {}) | keys[] | select(startswith("@repo/")) | ltrimstr("@repo/")' "$1/package.json"
}

# The crates a crate uses from this repository.
uses_crates() { # <folder>
  sed -nE 's/.*path = "\.\.\/([^"]+)".*/\1/p' "$1/Cargo.toml"
}

# The folders of everything that is used, however deep.
closure() { # <packages|crates> <uses|uses_crates> <name...>
  local folder="$1" list="$2" seen=" " name
  shift 2
  while [ $# -gt 0 ]; do
    name="$1"
    shift
    if [[ "$seen" == *" $name "* ]]; then continue; fi
    seen+="$name "
    # shellcheck disable=SC2046 # one name per word
    set -- "$@" $("$list" "$folder/$name")
  done
  tr ' ' '\n' <<<"$seen" | grep . | sort | sed "s|^|$folder/|"
}

paths() { # <app>
  case " $bun_apps " in
    *" $1 "*)
      echo "apps/$1"
      # shellcheck disable=SC2046 # one name per word
      closure packages uses $(uses "apps/$1")
      if [ "$1" = workflow-engine ]; then echo infra/workflow-engine; fi
      if [[ "$1" == web-* ]]; then echo infra/docker/web.Dockerfile; else echo infra/docker/service.Dockerfile; fi
      printf '%s\n' package.json bun.lock bunfig.toml .dockerignore
      ;;
    *)
      if [ "$1" != obs-auto-switcher ]; then
        echo "Not an app on the Dokploy server: $1. Known: $bun_apps obs-auto-switcher." >&2
        exit 2
      fi
      echo infra/docker/switcher
      closure crates uses_crates switcher
      printf '%s\n' Cargo.toml Cargo.lock
      ;;
  esac
  echo scripts/docker/source-commit.sh
}

# One glob, because Dokploy takes the paths one at a time. "**" skips folders and
# files that start with a dot, and an app has a few of those (.well-known).
glob() { # <app>
  local path all=()
  while read -r path; do
    if [ -d "$path" ]; then all+=("$path/**"); else all+=("$path"); fi
    if [[ "$path" == apps/* ]]; then all+=("$path/**/.*/**"); fi
  done < <(paths "$1")
  (IFS=, && echo "{${all[*]}}")
}

case "${1:-}" in
  "") echo "Usage: app-paths.sh <app> | --watch" >&2 && exit 2 ;;
  --watch) for app in $bun_apps obs-auto-switcher; do printf '%s\n%s\n\n' "$app" "$(glob "$app")"; done ;;
  *) paths "$1" ;;
esac
