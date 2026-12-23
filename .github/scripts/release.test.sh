#!/usr/bin/env bash
# Tests the release to production: the scripts deploy-prod.yml calls, with a
# stand-in for `gh`, and the order of the jobs and steps in the workflow.
#
# Usage: .github/scripts/release.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
workflow="$scripts/../workflows/deploy-prod.yml"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

# --- a stand-in for gh: writes down each call, answers from these variables ---
mkdir "$tmp/bin"
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
echo "gh $*" >>"$CALLS"
case "$*" in
  "api repos/o/r/commits/main "*) [ -n "$MAIN" ] && echo "$MAIN" ;;
  "api repos/o/r/compare/production...main "*) echo "$AHEAD" ;;
  "run list "*) echo "$NEWER_RUN" ;;
  "pr list "*) echo "$OPEN_PR" ;;
  "pr create "*) echo "https://github.com/o/r/pull/12" ;;
  "pr merge "*) [ "$MERGES" = yes ] ;;
  *) echo "unexpected: gh $*" >&2 && exit 64 ;;
esac
GH
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" GITHUB_OUTPUT="$tmp/output"
export REPO=o/r SHA=aaaaaaaaaaaaaaaa RETRY_SECONDS=0 ACTIONS_TOKEN=read-only

reset() {
  export GH_TOKEN=token MAIN=$SHA AHEAD=3 NEWER_RUN=waiting OPEN_PR="" MERGES=yes
}

report() { # <ok?> <case> [output]
  if [ "$1" = yes ]; then
    echo "ok   $2"
  else
    echo "FAIL $2"
    printf '%s\n' "${3:-}"
    failures=$((failures + 1))
  fi
}

run() { # <pass|fail> <case> <script> [text the output, calls or step outputs must hold; !text: must not]...
  local want=$1 name=$2 script=$3 out status=pass ok=yes text
  shift 3
  : >"$CALLS"
  : >"$GITHUB_OUTPUT"
  out="$("$scripts/$script" 2>&1)" || status=fail
  out="$out"$'\n'"$(cat "$CALLS" "$GITHUB_OUTPUT")"
  [ "$status" = "$want" ] || ok=no
  for text in "$@"; do
    if [[ "$text" == !* ]]; then
      if grep -qF -- "${text#!}" <<<"$out"; then ok=no; fi
    else
      grep -qF -- "$text" <<<"$out" || ok=no
    fi
  done
  report "$ok" "$name" "wanted $want, got $status:"$'\n'"$out"
}

reset
run pass "ready: the newest commit goes on" release-ready.sh "newest=true"

GH_TOKEN="" run fail "ready: no deploy token" release-ready.sh "PROD_DEPLOY_TOKEN is not set" '!newest='

MAIN="" run fail "ready: a refused deploy token" release-ready.sh "GitHub refused PROD_DEPLOY_TOKEN" '!newest='

export MAIN=bbbbbbbbbbbbbbbb
run pass "ready: a newer commit takes over" release-ready.sh "newest=false" "--commit bbbbbbbbbbbbbbbb" '!newest=true'
for state in missing cancelled failure; do
  NEWER_RUN=$state run fail "ready: the newer commit's run is $state" release-ready.sh "is: $state" '!newest='
done

reset
run pass "merge: opens a PR and merges it" release-merge.sh \
  "pr create --repo o/r --base production --head main" "pr merge 12 --repo o/r --merge --admin --match-head-commit $SHA"
OPEN_PR=7 run pass "merge: uses the PR that is open already" release-merge.sh "pr merge 7 " '!pr create'
MAIN=bbbbbbbbbbbbbbbb run pass "merge: main moved on" release-merge.sh '!gh pr'
AHEAD=0 run pass "merge: nothing to deploy" release-merge.sh '!gh pr'
MERGES=no run fail "merge: refused every time" release-merge.sh "::error::Could not merge #12"

# --- the workflow ---
job() { awk -v job="  $1:" '$0 == job { on = 1; next } /^  [a-z]/ { on = 0 } on' "$workflow"; }
line() { grep -nF -- "$1" "$workflow" | head -1 | cut -d: -f1; }
holds() { # <case> <command...>
  local name=$1
  shift
  if "$@"; then report yes "$name"; else report no "$name"; fi
}
in_order() { # <text>...
  local last=0 at text
  for text in "$@"; do
    at="$(line "$text")"
    [ -n "$at" ] && [ "$at" -gt "$last" ] || return 1
    last=$at
  done
}
needs() { grep -qxF "    needs: $2" <<<"$(job "$1")"; }
absent() { # <pattern> <grep options and paths>...
  local status=0
  grep -rnE -e "$@" || status=$?
  [ "$status" = 1 ] # 2 is an error, such as a file that isn't there
}

holds "workflow: every push to main runs it, whatever it changed" absent '^ +paths(-ignore)?:' "$workflow"
holds "workflow: the first job stops every branch but main" grep -qxF "        if: github.ref != 'refs/heads/main'" <(job only-main)
holds "workflow: the builds wait for that job" needs build only-main
holds "workflow: the release waits for every build" needs release build
holds "workflow: dry run, then migrations, then the merge" in_order \
  "run: .github/scripts/release-ready.sh" "--dry-run" "- name: Push Migrations" "run: .github/scripts/release-merge.sh"
holds "workflow: nothing goes on after a failure" absent 'always\(\)|failure\(\)|cancelled\(\)|continue-on-error' "$workflow"
holds "workflow: no other workflow holds the deploy token" absent 'PROD_DEPLOY_TOKEN' \
  --exclude=deploy-prod.yml "$scripts/../workflows"

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
