#!/usr/bin/env bash
# Tests staging-migration.sh with a stand-in for gh, and that the two workflows
# fit it. app-image.test.sh tests what happens with its answer.
#
# Usage: .github/scripts/staging-migration.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
workflows="$scripts/../workflows"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

mkdir "$tmp/bin"
# One answer per line, one for each look. The last one stays.
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
if [ "${*:1:3}" != "api repos/o/r/actions/workflows/deploy-staging-db.yml/runs?branch=staging&head_sha=aaaaaaaaaa&per_page=20 --jq" ]; then
  echo "unexpected: gh $*" >&2 && exit 64
fi
echo look >>"$TMP/looks"
answer="$(head -n 1 "$TMP/answers")"
if [ "$(wc -l <"$TMP/answers")" -gt 1 ]; then sed -i 1d "$TMP/answers"; fi
if [ "$answer" = down ]; then echo "gh: Bad Gateway (HTTP 502)" >&2 && exit 1; fi
jq -r "$4" <<<"$answer"
GH
chmod +x "$tmp/bin/gh"
export TMP="$tmp" REPO=o/r BRANCH=staging SHA=aaaaaaaaaa POLL_SECONDS=0

runs() { # [<minute it started> <status> <conclusion> <id>]...: an answer of GitHub
  local list=""
  while [ $# -gt 0 ]; do
    list+="${list:+,}{\"run_started_at\":\"2026-01-01T10:$1:00Z\",\"status\":\"$2\",\"conclusion\":${3:+\"$3\"}"
    if [ -z "$3" ]; then list+=null; fi
    list+=",\"html_url\":\"https://runs.test/$4\"}"
    shift 4
  done
  echo "{\"workflow_runs\":[$list]}"
}

check() { # <green|red> <case> <looks> <text it prints> <answer>...
  local out status=green name="$2" want="$1 $3" text="$4"
  shift 4
  printf '%s\n' "$@" >"$tmp/answers"
  rm -f "$tmp/looks"
  out="$(PATH="$tmp/bin:$PATH" "$scripts/staging-migration.sh" 2>"$tmp/log")" || status=red
  if [ "$status $(wc -l <"$tmp/looks")" = "$want" ] && [ "$out" = "$text" ]; then
    echo "ok   $name"
  else
    echo "FAIL $name: $status after $(wc -l <"$tmp/looks") looks"$'\n'"$out"$'\n'"$(cat "$tmp/log")"
    failures=$((failures + 1))
  fi
}

none="$(runs)"
queued="$(runs 00 queued "" 1)"
busy="$(runs 00 in_progress "" 1)"
green="$(runs 00 completed success 1)"
red="$(runs 00 completed failure 1)"
ended="The migrations of aaaaaaaa aren't on staging, their run ended with"

check green "they are done already" 1 "" "$green"
check green "it waits until they are" 4 "" "$queued" "$busy" "$busy" "$green"
check green "the run shows up a moment after the push" 3 "" "$none" "$none" "$green"
check green "GitHub doesn't answer for a moment" 3 "" down down "$green"
check red "they failed" 2 "$ended failure: https://runs.test/1" "$busy" "$red"
check red "they ran out of time" 1 "$ended timed_out: https://runs.test/1" "$(runs 00 completed timed_out 1)"
check red "a newer commit took their place" 2 "$ended cancelled: https://runs.test/1" "$queued" "$(runs 00 completed cancelled 1)"
check green "a red run, and a green one started by hand" 1 "" "$(runs 05 completed success 2 00 completed failure 1)"
check green "a red run, and one by hand that still runs" 2 "" "$(runs 05 in_progress "" 2 00 completed failure 1)" "$(runs 05 completed success 2 00 completed failure 1)"
check red "the one by hand is red too" 1 "$ended failure: https://runs.test/2" "$(runs 05 completed failure 2 00 completed failure 1)"
check red "a green run, and a red one after it" 1 "$ended failure: https://runs.test/2" "$(runs 05 completed failure 2 00 completed success 1)"
check green "the older run was started again and is green now" 1 "" "$(runs 05 completed failure 2 09 completed success 1)"
check red "there is no run at all" 6 "The migrations of aaaaaaaa never ran. Start \"Deploy Staging Database Migrations\" by hand on staging." "$none"
check red "it never ends" 45 "The migrations of aaaaaaaa still weren't done after 0 minutes: https://runs.test/1" "$busy"
check red "GitHub never answers" 45 "The migrations of aaaaaaaa still weren't done after 0 minutes: no answer from GitHub" down

is() { # <case> <got> <want>
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: $2"$'\n'"not: $3" && failures=$((failures + 1)); fi
}
db="$workflows/deploy-staging-db.yml" images="$workflows/app-images.yml"
is "workflow: the name in the text is the one on GitHub" "$(head -n 1 "$db")" "name: Deploy Staging Database Migrations"
# A push without a run would wait for nothing, and stay undeployed.
is "workflow: every push to staging runs the migrations" \
  "$(sed -n '/^on:$/,/^  workflow_dispatch:/p' "$db" | grep -vE '^ *#' | xargs)" "on: push: branches: - staging workflow_dispatch:"
is "workflow: both jobs with images can read the runs" "$(grep -cx '      actions: read' "$images")" 2
is "workflow: and none can reach the database of staging" "$(grep -cE 'environment: staging|SUPABASE_DB_URL' "$images")" 0

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
