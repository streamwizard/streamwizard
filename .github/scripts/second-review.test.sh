#!/usr/bin/env bash
# Tests second-review.sh with a made-up answer and a stand-in for gh, and checks
# that the files second-review.yml looks at still exist.
#
# Usage: .github/scripts/second-review.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
workflow="$scripts/../workflows/second-review.yml"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export HEAD_SHA=0123456789abcdef
failures=0

check() { # <case> <expected> <got>
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$2', got '$3'" && failures=$((failures + 1)); fi
}

# A real diff: a changed line, an added line that looks like the start of a file,
# a second block after it, a new file and a deleted one.
repo="$tmp/repo"
git init -q "$repo"
cd "$repo"
git config user.email test@example.com
git config user.name test
seq 1 40 >"old name.ts"
seq 1 5 >gone.ts
git add . && git commit -qm base
sed -i -e '10s/.*/changed/' -e '11a ++ b/other.ts' -e '30d' "old name.ts"
git rm -q gone.ts
echo one >new.ts
git add . && git commit -qm change
git -c core.quotePath=false diff HEAD^ HEAD >"$tmp/pr.diff"

answer() { # <finding as JSON>...
  jq -n '[{type: "system"}, {type: "assistant"}, {type: "result", structured_output: {findings: $ARGS.positional}}]' --jsonargs "$@" >"$tmp/answer.json"
}
finding() { # <file> <line> <in_old_code> <problem>
  jq -nc --arg file "$1" --argjson line "$2" --argjson old "$3" --arg problem "$4" \
    '{file: $file, line: $line, in_old_code: $old, problem: $problem}'
}
# Prints the shown lines, and how many were kept back.
shown() { # <finding>...
  answer "$@"
  "$scripts/second-review.sh" text "$tmp/pr.diff" "$tmp/answer.json" >"$tmp/comment"
  grep '^- ' "$tmp/comment" || true
  sed -n 's/^Not shown here: \([0-9]*\),.*/kept \1/p' "$tmp/comment"
}

check "nothing found" "" "$(shown)"
check "says so" "1" "$(grep -c 'found nothing to fix' "$tmp/comment")"
check "names the commit" "1" "$(grep -c '01234567`' "$tmp/comment")"
check "starts with the marker" "<!-- second-review -->" "$(head -n 1 "$tmp/comment")"

check "a changed line" "- \`old name.ts:10\` Wrong." "$(shown "$(finding "old name.ts" 10 false "Wrong.")")"
check "next to a removed line" "- \`old name.ts:30\` Wrong." "$(shown "$(finding "old name.ts" 30 false "Wrong.")")"
check "just above a changed line" "kept 1" "$(shown "$(finding "old name.ts" 9 false "Old and secret.")")"
check "between two changed lines" "kept 1" "$(shown "$(finding "old name.ts" 11 false "Old and secret.")")"
check "an added line that looks like a file" "- \`old name.ts:12\` Wrong." "$(shown "$(finding "old name.ts" 12 false "Wrong.")")"
check "a new file" "- \`new.ts:1\` Wrong." "$(shown "$(finding new.ts 1 false "Wrong.")")"
check "in the code from before" "kept 1" "$(shown "$(finding "old name.ts" 10 true "Old and secret.")")"
check "far from a change" "kept 1" "$(shown "$(finding "old name.ts" 20 false "Old and secret.")")"
check "a file the change doesn't touch" "kept 1" "$(shown "$(finding src/other.ts 1 false "Old and secret.")")"
check "a line that looks like a file" "kept 1" "$(shown "$(finding other.ts 12 false "Old and secret.")")"
check "a deleted file" "kept 1" "$(shown "$(finding gone.ts 1 false "Old and secret.")")"
check "no answer about the code from before" "kept 1" \
  "$(shown '{"file":"new.ts","line":1,"problem":"Old and secret."}')"
check "what is kept back is not named" "0" "$(grep -cE 'secret|new\.ts' "$tmp/comment" || true)"
check "both kinds" "- \`new.ts:1\` Wrong."$'\n'"kept 1" \
  "$(shown "$(finding new.ts 1 false "Wrong.")" "$(finding "old name.ts" 10 true "")")"
check "one line, no mention, no picture" "- \`new.ts:1\` Ask @"$'\xe2\x80\x8b'"repo now [x](y)" \
  "$(shown "$(finding new.ts 1 false $'Ask @repo\n\nnow ![x](y)')")"
# shellcheck disable=SC2016
check "no picture with more signs, and no HTML" '- `new.ts:1` [x](y) &lt;img src="y"> &lt;!-- hide' \
  "$(shown "$(finding new.ts 1 false '!![x](y) <img src="y"> <!-- hide')")"
check "a finding without a text" "kept 1" "$(shown "$(finding new.ts 1 false "  ")")"
# shellcheck disable=SC2016
check "text is never run" '- `new.ts:1` $(touch pwned) `id`' "$(shown "$(finding new.ts 1 false '$(touch pwned) `id`')")"

echo '[{"type":"result","subtype":"error_max_turns"}]' >"$tmp/answer.json"
check "no list is an error" "failed" \
  "$("$scripts/second-review.sh" text "$tmp/pr.diff" "$tmp/answer.json" 2>/dev/null || echo failed)"

# Runs the real --jq filter on $COMMENTS, and writes down every change.
mkdir "$tmp/bin"
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
if [ "$2" = "--paginate" ]; then jq -r "$5" <<<"$COMMENTS"; exit; fi
case "$*" in
  "api repos/owner/repo/pulls/1 --jq .state") echo "${STATE:-open}" ;;
  *"--method DELETE"*) echo "delete ${4##*/}" >>"$LOG" ;;
  *) echo "post ${*: -1}" >>"$LOG" ;;
esac
GH
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH" LOG="$tmp/log" GH_REPO=owner/repo PR_NUMBER=1

posted() { # <comments> <text>
  : >"$LOG"
  COMMENTS="$1" COMMENT="$2" "$scripts/second-review.sh" post >/dev/null || echo failed
  cat "$LOG"
}
ours='[{"id":5,"user":{"type":"User"},"body":"<!-- second-review --> quoted"},{"id":6,"user":{"type":"Bot"},"body":"<!-- ticket-check -->"},{"id":7,"user":{"type":"Bot"},"body":"<!-- second-review -->\nOld"}]'
check "the first comment" "post body=New" "$(posted '[]' New)"
check "a newer one replaces ours" "post body=New"$'\n'"delete 7" "$(posted "$ours" New)"
late="$(STATE=closed posted '[]' $'<!-- second-review -->\nBy Claude.\n\n- `a.ts:1` Secret.\n- `b.ts:2` Secret.')"
check "merged in the meantime: how many" "1" "$(grep -c 'has 2 point(s)' <<<"$late")"
check "merged in the meantime: not what" "0" "$(grep -cE 'Secret|\.ts' <<<"$late" || true)"
check "merged in the meantime: ours is known again" "1" "$(grep -c '^post body=<!-- second-review -->' <<<"$late")"
check "merged in the meantime: nothing found" "post body=It found nothing to fix." "$(STATE=closed posted '[]' "It found nothing to fix.")"
check "an empty comment fails" "failed" "$(posted "$ours" "")"

# A folder that moves would silently lose its review. The two for payments are
# there before their code.
cd "$scripts/../.."
patterns="$(awk '/^    paths:/ {on = 1; next} on && /^[^ ]/ {exit} on' "$workflow" | sed -n 's/^ *- "\([^!].*\)"$/\1/p')"
check "the workflow has a list of files" "yes" "$([ "$(wc -l <<<"$patterns")" -gt 20 ] && echo yes)"
missing="$(while read -r pattern; do
  case "$pattern" in */billing/\*\*) continue ;; esac
  [ -n "$(git ls-files -- ":(glob)$pattern")" ] || echo "$pattern"
done <<<"$patterns")"
check "every file it looks at exists" "" "$missing"

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
