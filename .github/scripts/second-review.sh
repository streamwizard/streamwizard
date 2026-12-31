#!/usr/bin/env bash
# Turns the answer of the automatic review into one comment on the pull request.
# Used by second-review.yml.
#
# The repo is public, so a finding is only written out when Claude says the pull
# request brought it in, and when it is on a line that the change touched. Any
# other one is counted, without its file or its text.
#
# Usage: second-review.sh text <diff> <answer>   prints the comment
#          <answer> is the execution file of claude-code-action.
#          Env: HEAD_SHA
#        second-review.sh post                   posts it, and removes the one before
#          Env: COMMENT, GH_TOKEN (pull-requests: write), GH_REPO, PR_NUMBER
set -euo pipefail

marker="<!-- second-review -->"

# The lines that the change touched, as "<file> <line>" with the numbers of after
# the change: each added line, and the two around lines that only went away.
# Counts the lines of a block, because an added line can look like the start of a
# file.
changed() { # <diff>
  awk '
    function show(number) { if (file != "/dev/null") print file "\t" number }
    function removed() { if (gone) { show(line - 1); show(line) } gone = 0 }
    before > 0 || after > 0 {
      kind = substr($0, 1, 1)
      if (kind == "\\") next
      if (kind == "-") { gone = 1; before-- }
      else if (kind == "+") { gone = 0; show(line++); after-- }
      else { removed(); line++; before--; after-- }
      if (before <= 0 && after <= 0) removed()
      next
    }
    /^\+\+\+ / { file = substr($0, 5); sub(/^b\//, "", file); sub(/\t$/, "", file) }
    /^@@ / {
      before = split(substr($2, 2), old, ",") > 1 ? old[2] : 1
      after = split(substr($3, 2), new, ",") > 1 ? new[2] : 1
      line = new[1]
    }' "$1"
}

text() { # <diff> <answer>
  # The zero-width space after an @ keeps `@repo/ui` from being a mention.
  jq -r --rawfile changed <(changed "$1") --arg marker "$marker" --arg sha "${HEAD_SHA:0:8}" '
    ($changed | split("\n") | map(select(. != "") | {(.): true}) | add // {}) as $changed
    | ([.[] | select(.type == "result")] | last | .structured_output.findings // error("The review has no list of findings.")) as $all
    | ($all | map(select(
        .in_old_code == false and (.problem | test("\\S"))
        and $changed["\(.file)\t\(.line)"]
      ))) as $shown
    | ($all | length - ($shown | length)) as $other
    | [
        $marker,
        "**Second review** of `\($sha)`, by Claude. It can be wrong, and it can miss things. You can merge either way.",
        "",
        (if $shown == [] then "It found nothing to fix in what this pull request changes."
         else ($shown[] | "- `\(.file):\(.line)` " + (.problem | gsub("\\s+"; " ") | gsub("@"; "@\u200b") | gsub("!+\\["; "[") | gsub("<"; "&lt;") | .[0:800])) end),
        (if $other == 0 then empty
         else "", "Not shown here: \($other), because it isn'"'"'t clearly about the lines that changed. Ask for a review of this branch in your own Claude Code session to read about it." end)
      ]
    | join("\n")' "$2"
}

post() {
  if [ -z "$COMMENT" ]; then
    echo "::error::The review is done, but its comment is empty. GitHub drops a text that has a secret in it."
    exit 1
  fi
  local before id found
  # Merged while the review ran: what it found is on staging now, so it isn't
  # written out anymore.
  if [ "$(gh api "repos/$GH_REPO/pulls/$PR_NUMBER" --jq .state)" != open ] && ! grep -q "found nothing to fix" <<<"$COMMENT"; then
    found="$(grep -c '^- ' <<<"$COMMENT")"
    COMMENT="$marker"$'\n'"**Second review**, by Claude. This pull request was closed before the review was done. It has $found point(s) about the change. Ask for a review of this pull request in your own Claude Code session to read them."
  fi
  before="$(gh api --paginate "repos/$GH_REPO/issues/$PR_NUMBER/comments" \
    --jq ".[] | select(.user.type == \"Bot\" and (.body | startswith(\"$marker\"))) | .id")"
  gh api "repos/$GH_REPO/issues/$PR_NUMBER/comments" --silent -f body="$COMMENT"
  for id in $before; do
    gh api --method DELETE "repos/$GH_REPO/issues/comments/$id" --silent
  done
}

case "${1:-}" in
  text) text "$2" "$3" ;;
  post) post ;;
  *)
    echo "Usage: second-review.sh text <diff> <answer> | post" >&2
    exit 2
    ;;
esac
