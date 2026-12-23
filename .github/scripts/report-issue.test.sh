#!/usr/bin/env bash
# Tests report-issue.sh with a stand-in for gh, and what the weekly image build
# may push.
#
# Usage: .github/scripts/report-issue.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
weekly="$scripts/../workflows/obs-image-weekly.yml"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

mkdir "$tmp/bin"
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
if [ "$1 $2" = "issue list" ]; then echo "$OPEN_ISSUES"; exit; fi
echo "gh $*"
cat "${@: -1}"
GH
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH" RUN_URL=https://example.com/run/1
echo "It broke." >"$tmp/text"

check() { # <case> <text the output must hold>...
  local name=$1 out ok=yes text
  shift
  out="$("$scripts/report-issue.sh" 'It "fails"' "$tmp/text")"
  for text in "$@"; do grep -qF -- "$text" <<<"$out" || ok=no; done
  if [ "$ok" = yes ]; then echo "ok   $name"; else echo "FAIL $name"$'\n'"$out" && failures=$((failures + 1)); fi
}

OPEN_ISSUES='[]' check "opens an issue" 'gh issue create --title It "fails"' "It broke." "(https://example.com/run/1)"
OPEN_ISSUES='[{"number":7,"title":"It \"fails\" often"}]' check "another title is another issue" "gh issue create"
OPEN_ISSUES='[{"number":7,"title":"It \"fails\" often"},{"number":9,"title":"It \"fails\""}]' check "comments on the open one" "gh issue comment 9" "It broke."

# Every place the weekly build names an image goes through one tag.
tags="$(grep -oE 'ghcr\.io/[a-z/-]+(:[a-z-]+)?' "$weekly" | sort -u)"
if [ "$tags" = "ghcr.io/streamwizard/obs-cloud-container:weekly-test" ] && [ "$(grep -cE 'docker push|push: true|--push|imagetools' "$weekly")" = 1 ]; then
  echo "ok   the weekly build only pushes weekly-test"
else
  echo "FAIL the weekly build pushes something else: $tags"
  failures=$((failures + 1))
fi

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
