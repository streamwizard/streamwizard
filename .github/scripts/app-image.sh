#!/usr/bin/env bash
# The two decisions of app-images.yml about the image of one app:
#
#   app-image.sh find <app>
#       Names the image after what is in it (app-paths.sh): files-<hash>. Says
#       "build=false" when the registry has it, so an app that didn't change isn't
#       built, and an undone change takes the image from before.
#   app-image.sh release <app> <tag>
#       Moves the tag `edge` to that image and tells Dokploy to deploy it. Once
#       Dokploy says yes, the tag `deployed` moves too. Does nothing when both are
#       that image already, except in a run that was started again or by hand.
#       So a deploy that Dokploy refused is done by the next run.
#
# The log is public: it never prints the address that starts a deploy.
#
# Env for both: PRIVATE_IMAGE, the name of an image that isn't for everybody, such as
# each one for staging. `find` stops when it isn't private: an image a workflow
# makes is as public as the repository, and a public one can never become private
# again. So it has to be there before the first build, with the tag `private`.
# BUILD_ARGS: the settings of a web app's build, which are in the name too.
#
# Env for release: SHA (the commit), BRANCH, REPO, GH_TOKEN (reads the repo), and
# DEPLOY_HOOKS: one "<app> <address>" per line. An app without a line only gets
# its image. FORCE=true deploys again.
set -euo pipefail

command="${1:-}" app="${2:-}" tag="${3:-}"
name="${PRIVATE_IMAGE:-$app}"
image="ghcr.io/streamwizard/$name"

digest() { docker buildx imagetools inspect "$image:$1" --format '{{.Manifest.Digest}}' 2>/dev/null || true; }

# The registry gives somebody who isn't logged in a token for a public image, and
# refuses it for a private one. Also for one that doesn't exist, hence the tag.
stop_unless_private() {
  local answer
  if [ -z "$(digest private)" ]; then
    echo "::error::$image isn't there, or this workflow can't read it. Nothing is built: a workflow would make it public. See \"Images from GitHub\" in docs/dokploy-deploy.md." >&2
    exit 1
  fi
  answer="$(curl -s --max-time 20 "https://ghcr.io/token?scope=repository:streamwizard/$name:pull" |
    jq -r 'if .token then "a token" else .errors[0].code end')" || true
  if [ "$answer" != UNAUTHORIZED ] && [ "$answer" != DENIED ]; then
    echo "::error::$image doesn't look private: without a login the registry says ${answer:-nothing}. Nothing is built." >&2
    exit 1
  fi
}

find_image() {
  local paths files
  mapfile -t paths < <("$(dirname "$0")/app-paths.sh" "$app")
  if [ "${#paths[@]}" = 0 ]; then
    echo "::error::app-paths.sh knows no files for $app." >&2
    exit 1
  fi
  if [ -n "${PRIVATE_IMAGE:-}" ]; then stop_unless_private; fi
  files="$(git ls-tree -r HEAD -- "${paths[@]}")"
  if [ -n "${BUILD_ARGS:-}" ]; then files+=$'\n'"$BUILD_ARGS"; fi
  tag="files-$(sha256sum <<<"$files" | cut -c1-20)"
  echo "tag=$tag"
  if [ -n "$(digest "$tag")" ]; then echo "build=false"; else echo "build=true"; fi
}

release() {
  local tip new hook line address answer deployed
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

  hook=""
  while read -r line address; do
    if [ "$line" = "$app" ]; then hook="$address"; fi
  done <<<"${DEPLOY_HOOKS:-}"
  # Without an address nothing is deployed from here, so only the image counts.
  deployed="$new"
  if [ -n "$hook" ]; then deployed="$(digest deployed)"; fi
  if [ "$new" = "$(digest edge)" ] && [ "$new" = "$deployed" ] && [ "${FORCE:-}" != true ]; then
    echo "$app didn't change. Nothing to deploy."
    return
  fi
  docker buildx imagetools create --tag "$image:edge" "$image@$new"

  if [ -z "$hook" ]; then
    echo "::notice::$app has a new image. Dokploy doesn't deploy it from here: DEPLOY_HOOKS has no address for it."
    return
  fi
  # As a push from GitHub, so Dokploy shows the commit with the deploy.
  answer="$(jq -nc --arg id "$SHA" --arg text "$app: image of ${SHA:0:8}" '{head_commit: {id: $id, message: $text}}' |
    curl -s -o /dev/null -w '%{http_code}' --max-time 30 -H 'content-type: application/json' -H 'x-github-event: push' --data @- "$hook" 2>/dev/null)" || true
  if [ "$answer" != 200 ]; then
    echo "::error::Dokploy didn't start the deploy of $app (answer ${answer:-none}). The next run on $BRANCH tries again. To do it now, start this job again in the newest run."
    exit 1
  fi
  docker buildx imagetools create --tag "$image:deployed" "$image@$new"
  echo "Dokploy deploys $app."
}

case "$command:$app:$tag" in
  find:?*:) find_image ;;
  release:?*:?*) release ;;
  *) echo "Usage: app-image.sh find <app> | release <app> <tag>" >&2 && exit 2 ;;
esac
