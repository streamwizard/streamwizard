#!/usr/bin/env bash
# Turns a lychee JSON report into a Markdown summary and decides the verdict.
#
#   link-report.sh <lychee-report.json>
#
# A broken link to one of our own sites (streamwizard.org and its subdomains)
# fails the check: we can fix it. A broken link to anyone else's site is only
# listed, because outside sites rate-limit, block bots and move pages for
# reasons we don't control. Timeouts are listed, never fatal.
#
# Prints Markdown on stdout. Exits 1 when an internal link is broken.
set -euo pipefail

report="$1"
own='^https?://([a-z0-9-]+\.)*streamwizard\.org(/|$|\?|#)'

# One line per broken link: "<source page>\t<url>\t<status>".
rows() {
  jq -r --arg map "$1" '
    .[$map] // {} | to_entries[] | .key as $page | .value[]
    | [$page, .url, (.status.code // .status.text // "error" | tostring)] | @tsv
  ' "$report"
}

errors="$(rows error_map)"
timeouts="$(rows timeout_map)"
internal="$(awk -F'\t' -v re="$own" '$2 ~ re' <<<"$errors")"
external="$(awk -F'\t' -v re="$own" 'NF && $2 !~ re' <<<"$errors")"

table() {
  echo "| Page | Link | Status |"
  echo "|------|------|--------|"
  awk -F'\t' 'NF { printf "| %s | %s | %s |\n", $1, $2, $3 }' <<<"$1"
}

count() { awk 'NF' <<<"$1" | wc -l | tr -d ' '; }

echo "## Link check"
echo
echo "Checked $(jq '.total' "$report") links: $(count "$internal") broken on our sites, $(count "$external") broken elsewhere, $(count "$timeouts") timed out."
if [[ -n "$internal" ]]; then
  echo
  echo "### Broken links to our own sites (fix these)"
  echo
  table "$internal"
fi
if [[ -n "$external" ]]; then
  echo
  echo "### Broken links to other sites (check by hand)"
  echo
  table "$external"
fi
if [[ -n "$timeouts" ]]; then
  echo
  echo "### Timed out"
  echo
  table "$timeouts"
fi

[[ -z "$internal" ]]
