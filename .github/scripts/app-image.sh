#!/usr/bin/env bash
# The two decisions of app-images.yml about the image of one app:
#
#   app-image.sh find <app>
#       Names the image after what is in it (app-paths.sh): files-<hash>. Says
#       "build=false" when the registry has it, so an app that didn't change isn't
#       built, and an undone change takes the image from before.
#   app-image.sh release <app> <tag>
#       Moves the tag `edge` to that image and tells Dokploy to deploy it. Does
#       nothing when `edge` is that image already, except in a run that was
#       started again or by hand: then the deploy may be what went wrong.
#
# The log is public: it never prints the address that starts a deploy.
#
# Env for release: SHA (the commit), BRANCH, REPO, GH_TOKEN (reads the repo), and
# DEPLOY_HOOKS: one "<app> <address>" per line. An app without a line only gets
# its image. FORCE=true deploys again.
set -euo pipefail

command="${1:-}" app="${2:-}" tag="${3:-}"
image="ghcr.io/streamwizard/$app"

digest() { docker buildx imagetools inspect "$image:$1" --format '{{.Manifest.Digest}}' 2>/dev/null || true; }

find_image() {
  local paths files
  mapfile -t paths < <("$(dirname "$0")/app-paths.sh" "$app")
  if [ "${#paths[@]}" = 0 ]; then
    echo "::error::app-paths.sh knows no files for $app." >&2
    exit 1
  fi
  files="$(git ls-tree -r HEAD -- "${paths[@]}")"
  tag="files-$(sha256sum <<<"$files" | cut -c1-20)"
  echo "tag=$tag"
  if [ -n "$(digest "$tag")" ]; then echo "build=false"; else echo "build=true"; fi
}

release() {
  local tip new hook name address answer
  tip="$(gh api "repos/$REPO/commits/$BRANCH" --jq .sha)"
  if [ "$tip" != "$SHA" ]; then
    echo "$BRANCH has a newer commit. Its own run releases $app."
    return
  fi
  new="$(digest "$tag")"
  if [ -z "$new" ]; then
    echo "::error::$image:$tag is not in the registry."
    exit 1
  fi
  if [ "$new" = "$(digest edge)" ] && [ "${FORCE:-}" != true ]; then
    echo "$app didn't change. Nothing to deploy."
    return
  fi
  docker buildx imagetools create --tag "$image:edge" "$image@$new"

  hook=""
  while read -r name address; do
    if [ "$name" = "$app" ]; then hook="$address"; fi
  done <<<"${DEPLOY_HOOKS:-}"
  if [ -z "$hook" ]; then
    echo "::notice::$app has a new image. Dokploy doesn't deploy it from here: DEPLOY_HOOKS has no address for it."
    return
  fi
  # As a push from GitHub, so Dokploy shows the commit with the deploy.
  answer="$(jq -nc --arg id "$SHA" --arg text "$app: image of ${SHA:0:8}" '{head_commit: {id: $id, message: $text}}' |
    curl -s -o /dev/null -w '%{http_code}' --max-time 30 -H 'content-type: application/json' -H 'x-github-event: push' --data @- "$hook" 2>/dev/null)" || true
  if [ "$answer" != 200 ]; then
    echo "::error::Dokploy didn't start the deploy of $app (answer ${answer:-none}). Run this job again."
    exit 1
  fi
  echo "Dokploy deploys $app."
}

case "$command:$app:$tag" in
  find:?*:) find_image ;;
  release:?*:?*) release ;;
  *) echo "Usage: app-image.sh find <app> | release <app> <tag>" >&2 && exit 2 ;;
esac
