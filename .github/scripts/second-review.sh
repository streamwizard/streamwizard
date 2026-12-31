#!/usr/bin/env bash
# Turns the answer of the automatic review into one comment on the pull request.
# Used by second-review.yml.
#
# The repo is public, so a finding is only written out when Claude says the pull
# request brought it in, and when it is on a line in or next to a change. Any
# other one is counted, without its file or its text.
#
# Usage: second-review.sh text <diff> <answer>   prints the comment
#          <answer> is the execution file of claude-code-action.
#          Env: HEAD_SHA
#        second-review.sh post                   posts it, and removes the one before
#          Env: COMMENT, GH_TOKEN (pull-requests: write), GH_REPO, PR_NUMBER
set -euo pipefail

marker="<!-- second-review -->"

# One line per block of the diff: the file, and its first and last line there
# after the change. Counts the lines of a block, because an added line can look
# like the start of a file.
blocks() { # <diff>
  awk '
    before > 0 || after > 0 {
      kind = substr($0, 1, 1)
      if (kind != "+" && kind != "\\") before--
      if (kind != "-" && kind != "\\") after--
      next
    }
    /^\+\+\+ / { file = substr($0, 5); sub(/^b\//, "", file); sub(/\t$/, "", file) }
    /^@@ / {
      before = split(substr($2, 2), old, ",") > 1 ? old[2] : 1
      after = split(substr($3, 2), new, ",") > 1 ? new[2] : 1
      if (file != "/dev/null") print file "\t" new[1] "\t" new[1] + after - 1
    }' "$1"
}

text() { # <diff> <answer>
  # The zero-width space after an @ keeps `@repo/ui` from being a mention.
  jq -r --rawfile blocks <(blocks "$1") --arg marker "$marker" --arg sha "${HEAD_SHA:0:8}" '
    ($blocks | split("\n") | map(select(. != "") | split("\t") | {file: .[0], first: (.[1] | tonumber), last: (.[2] | tonumber)})) as $blocks
    | ([.[] | select(.type == "result")] | last | .structured_output.findings // error("The review has no list of findings.")) as $all
    | ($all | map(select(
        .in_old_code == false and .problem != ""
        and (. as $f | any($blocks[]; .file == $f.file and .first <= $f.line and $f.line <= .last))
      ))) as $shown
    | ($all | length - ($shown | length)) as $other
    | [
        $marker,
        "**Second review** of `\($sha)`, by Claude. It can be wrong, and it can miss things. You can merge either way.",
        "",
        (if $shown == [] then "It found nothing to fix in what this pull request changes."
         else ($shown[] | "- `\(.file):\(.line)` " + (.problem | gsub("\\s+"; " ") | gsub("@"; "@\u200b") | gsub("!\\["; "[") | .[0:800])) end),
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
  local before id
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
