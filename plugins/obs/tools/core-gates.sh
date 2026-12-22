#!/usr/bin/env bash
# SWIRL-223: licence and crate gates for the OBS plugin's Rust core.
#
# The plugin is GPL-2.0-or-later and links the staticlib of crates/ffi. This
# reads the core's dependency graph (the same edges NOTICE.md uses) and fails
# when something that must not be in the plugin binary got in:
#
#   1. Workspace crates: only ffi, feed-client, protocol and plugin-auth, each
#      with licence exactly MIT. The rest of the workspace (ingest, sender,
#      phone-ffi, srt, ...) does not belong in the plugin.
#   2. Third-party licences: exact expressions from an allow list; a new
#      expression needs a human to add it here.
#   3. Forbidden crates: aws-lc*, openssl, native-tls, tokio*, jni and friends.
#
# Usage: core-gates.sh [--target <triple>] [--features <list>] [--help]
# Test hook: --rows-from-stdin reads the `{p}|{l}` rows from stdin instead of
# running cargo (see core-gates-test.sh).
set -euo pipefail

# Workspace crates that may be in the plugin, all MIT.
ALLOWED_WORKSPACE=(ffi feed-client protocol plugin-auth)
WORKSPACE_LICENCE="MIT"

# Exact licence expressions of third-party crates. No pattern matching.
ALLOWED_LICENCES=(
  "MIT OR Apache-2.0"
  "Apache-2.0 OR MIT"
  "MIT"
  "ISC"
  "BSD-3-Clause"
  "Apache-2.0 OR ISC OR MIT"
  # memchr (through serde_json): taken under its MIT option.
  "Unlicense OR MIT"
  # reed-solomon-simd (FEC, SWIRL-281): both parts apply (SWIRL-31).
  "MIT AND BSD-3-Clause"
)
# ring has Apache-2.0-only parts, so the plugin binary is distributed under
# GPL-3.0-or-later (see NOTICE.md).
RING_LICENCE="Apache-2.0 AND ISC"

# Forbidden by exact name; tokio also by prefix. openssl-probe is NOT in the
# list on purpose (it only finds certificate paths).
FORBIDDEN_NAMES=(aws-lc-rs aws-lc-sys aws-lc-fips-sys openssl openssl-sys native-tls jni jni-sys cesu8 combine)
FORBIDDEN_PREFIXES=(tokio)

usage() {
  cat <<'USAGE'
Usage: core-gates.sh [--target <triple>] [--features <list>] [--rows-from-stdin] [--help]

  --target <triple>    rust target (default: the host triple from `rustc -vV`)
  --features <list>    cargo features of the ffi crate, passed through
  --rows-from-stdin    read `{p}|{l}` rows from stdin instead of running cargo
                       (test hook)

Exit 0 when all gates pass, 1 when any fails (every problem is printed).
USAGE
}

target=""
features=""
from_stdin=0
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --features) features="${2:?--features needs a value}"; shift 2 ;;
    --rows-from-stdin) from_stdin=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "core-gates: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "$from_stdin" -eq 1 ]; then
  rows="$(cat)"
  target="${target:-stdin}"
else
  repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
  if [ -z "$target" ]; then
    target="$(rustc -vV | sed -n 's/^host: //p')"
    [ -n "$target" ] || { echo "core-gates: cannot read the host triple from rustc -vV" >&2; exit 2; }
  fi
  feature_args=()
  [ -z "$features" ] || feature_args=(--features "$features")
  rows="$(cd "$repo_root" && cargo tree --locked -p ffi -e normal,no-proc-macro \
            --target "$target" ${feature_args[@]+"${feature_args[@]}"} --prefix none -f '{p}|{l}')"
fi

in_list() { # in_list <value> <list items...>
  local v="$1"; shift
  local x
  for x in "$@"; do [ "$x" = "$v" ] && return 0; done
  return 1
}

problems=()
n_ws=0
n_3p=0

# Strip the ` (*)` repeat markers, drop empty lines, de-duplicate.
while IFS= read -r row; do
  row="${row% (\*)}"
  [ -n "$row" ] || continue
  case "$row" in *"|"*) ;; *) problems+=("unparsable row (no '|'): $row"); continue ;; esac
  left="${row%%|*}"
  lic="${row#*|}"
  name="${left%% *}"

  # Gate 3: forbidden crates, workspace or not.
  if in_list "$name" "${FORBIDDEN_NAMES[@]}"; then
    problems+=("forbidden crate: $name (not allowed in the plugin)")
  fi
  for p in "${FORBIDDEN_PREFIXES[@]}"; do
    case "$name" in "$p"*) problems+=("forbidden crate: $name (prefix $p*)") ;; esac
  done

  # Gate 1: a row with a path is a workspace crate.
  if [[ "$left" =~ \(([A-Za-z]:[\\/]|/)[^\)]*\)$ ]]; then
    n_ws=$((n_ws + 1))
    if ! in_list "$name" "${ALLOWED_WORKSPACE[@]}"; then
      problems+=("workspace crate not allowed in the core: $name (only ${ALLOWED_WORKSPACE[*]} may be linked)")
    elif [ "$lic" != "$WORKSPACE_LICENCE" ]; then
      problems+=("workspace crate $name has licence '$lic', must be exactly '$WORKSPACE_LICENCE'")
    fi
    continue
  fi

  # Gate 2: third-party licence allow list.
  n_3p=$((n_3p + 1))
  if in_list "$lic" "${ALLOWED_LICENCES[@]}"; then
    :
  elif [ "$name" = "ring" ] && [ "$lic" = "$RING_LICENCE" ]; then
    :
  else
    problems+=("crate $name: licence '${lic:-<empty>}' is not on the allow list")
  fi
done < <(printf '%s\n' "$rows" | sed 's/ (\*)$//' | sort -u)

if [ "${#problems[@]}" -gt 0 ]; then
  echo "core-gates FAILED (target $target):" >&2
  printf '  - %s\n' "${problems[@]}" >&2
  exit 1
fi
if [ "$n_ws" -eq 0 ]; then
  echo "core-gates FAILED (target $target): no workspace crates found; empty or unreadable graph" >&2
  exit 1
fi
echo "core-gates ok: target $target, $n_ws workspace crates, $n_3p third-party crates"
