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
  "api repos/o/r/compare/main...production "*) echo "$ONLY_ON_PRODUCTION" ;;
  "run list "*)
    [ "$GH_TOKEN" = read-only ] || exit 65
    # The Nth call gets the Nth word, and the last one after that.
    read -ra runs <<<"$NEWER_RUN"
    call="$(grep -c "^gh run list" "$CALLS")"
    echo "${runs[call <= ${#runs[@]} ? call - 1 : -1]}" ;;
  "api repos/o/r/pulls?base=production&head=o:main&state=open "*) echo "$OPEN_PR" ;;
  # This one goes by the name of the branch only.
  "pr list "*) echo "${OTHER_PR:-$OPEN_PR}" ;;
  "pr create "*) echo "https://github.com/o/r/pull/12" ;;
  "pr merge "*) [ "$MERGES" = yes ] ;;
  *) echo "unexpected: gh $*" >&2 && exit 64 ;;
esac
GH
cat >"$tmp/bin/supabase" <<'SUPABASE'
#!/usr/bin/env bash
echo "supabase $*" >>"$CALLS"
echo "$PLAN"
[ "$PLAN_WORKS" = yes ]
SUPABASE
chmod +x "$tmp/bin/"*
export PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" GITHUB_OUTPUT="$tmp/output"
export REPO=o/r SHA=aaaaaaaaaaaaaaaa RETRY_SECONDS=0 ACTIONS_TOKEN=read-only
export SUPABASE_DB_URL="postgresql://postgres.ref:a-password@db.invalid:5432/postgres" FLAGS="--yes --include-all"

reset() {
  export GH_TOKEN=token MAIN=$SHA AHEAD=3 NEWER_RUN=waiting OPEN_PR="" OTHER_PR="" MERGES=yes ONLY_ON_PRODUCTION=0
  export PLAN="Would push these migrations:" PLAN_WORKS=yes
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

GH_TOKEN="" run fail "ready: no token" release-ready.sh "There is no token of the release app" '!newest='

MAIN="" run fail "ready: a refused token" release-ready.sh "GitHub refused the token of the release app" '!newest='

ONLY_ON_PRODUCTION=4 run fail "ready: production was rolled back" release-ready.sh "docs/going-back.md" '!newest='

export MAIN=bbbbbbbbbbbbbbbb
run pass "ready: a newer commit takes over" release-ready.sh "newest=false" "--commit bbbbbbbbbbbbbbbb" '!newest=true'
for state in missing cancelled failure; do
  NEWER_RUN=$state run fail "ready: the newer commit's run is $state" release-ready.sh "is: $state" '!newest='
done
NEWER_RUN="missing missing waiting" run pass "ready: the newer commit's run shows up a moment later" release-ready.sh "newest=false"

reset
run pass "dry run: migrations are waiting" release-dry-run.sh \
  "pending=true" "--dry-run --yes --include-all" "::add-mask::db.invalid" "::add-mask::postgres.ref"
PLAN="Remote database is up to date." run pass "dry run: nothing is waiting" release-dry-run.sh "pending=false"
PLAN="something new" run pass "dry run: an answer it doesn't know counts as waiting" release-dry-run.sh "pending=true"
PLAN="Remote database is up to date." PLAN_WORKS=no run fail "dry run: refused" release-dry-run.sh '!pending='
SUPABASE_DB_URL="" run fail "dry run: no database address" release-dry-run.sh "SUPABASE_DB_URL is not set" '!supabase db push' '!pending='

run pass "merge: opens a PR and merges it" release-merge.sh \
  "pr create --repo o/r --base production --head main" "pr merge 12 --repo o/r --merge --admin --match-head-commit $SHA"
OPEN_PR=7 run pass "merge: uses the PR that is open already" release-merge.sh "pr merge 7 " '!pr create'
OTHER_PR=666 run pass "merge: opens its own PR, by owner and branch" release-merge.sh "pr create " "pr merge 12 " '!666'
OPEN_PR=7 OTHER_PR=666 run pass "merge: finds its own PR, by owner and branch" release-merge.sh "pr merge 7 " '!pr create' '!666'
export MAIN=bbbbbbbbbbbbbbbb
for state in waiting success "missing missing waiting"; do
  NEWER_RUN=$state run pass "merge: main moved on, and its run is $state" release-merge.sh "--commit bbbbbbbbbbbbbbbb" "::notice::" '!gh pr'
done
for state in missing cancelled failure; do
  NEWER_RUN=$state run fail "merge: main moved on, and its run is $state" release-merge.sh \
    "::error::" "is: $state" "The migrations are done" '!gh pr'
done
reset
AHEAD=0 run pass "merge: nothing to deploy" release-merge.sh '!gh pr'
MERGES=no run fail "merge: refused every time" release-merge.sh "::error::Could not merge #12" "from o:main at aaaaaaaa"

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
holds "workflow: dry run, backup, migrations, then the merge" in_order \
  "run: .github/scripts/release-ready.sh" "release-dry-run.sh" "release/backup.sh" "- name: Push Migrations" "run: .github/scripts/release-merge.sh"
holds "workflow: only a tick on a manual run replaces the backup" grep -qxF \
  "        if: steps.plan.outputs.pending == 'true' && !inputs.own_backup" "$workflow"
holds "workflow: nothing goes on after a failure" absent 'always\(\)|failure\(\)|cancelled\(\)|continue-on-error' "$workflow"
holds "workflow: the merge has the environment's approval" grep -qxF "    environment: production" <(job release)
holds "workflow: the builds get no secret, and wait for no approval" absent "secrets[.[]|environment:" <(job build)
for file in "$scripts/../workflows/"*.yml; do
  grep -qE "^ +packages: write" "$file" || continue
  # The app images have two of their own, one per branch: those hold the addresses
  # that start a deploy.
  environment=node-images
  if [ "$(basename "$file")" = app-images.yml ]; then
    environment="\${{ github.ref == 'refs/heads/production' && 'app-images-production' || 'app-images' }}"
  fi
  holds "images: $(basename "$file") pushes from its own environment" \
    test "$(grep -cxF "    environment: $environment" "$file")" = "$(grep -cE "^ +packages: write" "$file")"
done
# The production apps are deployed as soon as this branch moves, without a wait.
holds "workflow: the merge is done by the release app: a push by the Actions token starts no workflow" \
  grep -qxF "          GH_TOKEN: \${{ steps.merge-app.outputs.token }}" "$workflow"
holds "workflow: only the release merges into production" absent 'release-merge\.sh|--base production' \
  --exclude=deploy-prod.yml "$scripts/../workflows"
holds "workflow: no other workflow holds the key of the release app" absent 'RELEASE_APP_' \
  --exclude=deploy-prod.yml "$scripts/../workflows"
holds "workflow: the app is tried before anything changes, and again just before the merge" in_order \
  "        id: app" "run: .github/scripts/release-ready.sh" "- name: Push Migrations" "        id: merge-app" "run: .github/scripts/release-merge.sh"
holds "workflow: both steps that look for a newer run may read the runs" \
  test "$(grep -cxF "          ACTIONS_TOKEN: \${{ github.token }}" <<<"$(job release)")" = 2
for right in contents pull-requests workflows; do
  holds "workflow: both tokens of the app get $right" test "$(grep -cxF "          permission-$right: write" "$workflow")" = 2
done
holds "workflow: no token of a person" absent 'DEPLOY_TOKEN' "$scripts/../workflows"

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
