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
#       So a deploy that Dokploy refused is done by the next run. Before anything
#       moves, it waits for the migrations of this commit (staging-migration.sh).
#       Not on production: that branch only gets a commit after its migrations.
#
# The log is public: it never prints the address that starts a deploy.
#
# Env for both: BRANCH, and PRIVATE_IMAGE, the name of an image that isn't for
# everybody, such as each one for staging. `find` stops when it isn't private: an
# image a workflow makes is as public as the repository, and a public one can never
# become private again. So it has to be there before the first build, with the tag
# `private`.
#
# Env for find: BUILD_ARGS and MORE_SETTINGS, the settings of a web app's build,
# which are in the name too. PRODUCTION_IMAGES: the apps that changed over on
# production. For another app it only says so there, and gives no tag.
#
# Env for release: SHA (the commit), REPO, GH_TOKEN (reads the repo and its
# workflow runs), and DEPLOY_HOOKS: one "<app> <address>" per line. An app without
# a line only gets its image. FORCE=true deploys again.
#
# RETRY_SECONDS: the wait before the registry is asked again (default 10).
set -euo pipefail

command="${1:-}" app="${2:-}" tag="${3:-}"
name="${PRIVATE_IMAGE:-$app}"
image="ghcr.io/streamwizard/$name"

# digest <tag> [wait]: the digest of a tag, or nothing when the registry says it
# isn't there. With "wait" it asks a few times before it believes that. Any other
# answer is an error: it asks again a few times, then fails with the real error.
# So take the answer in an assignment of its own: inside [ ] or with `local` in
# front, a failure looks like a tag that isn't there.
digest() {
  local answer missing try tries=5
  for ((try = 1; try <= tries; try++)); do
    if [ "$try" -gt 1 ]; then sleep "${RETRY_SECONDS:-10}"; fi
    missing=""
    if answer="$(docker buildx imagetools inspect "$image:$1" --format '{{.Manifest.Digest}}' 2>&1)" &&
      grep '^sha256:' <<<"$answer"; then
      return
    fi
    if grep -qxF "ERROR: $image:$1: not found" <<<"$answer"; then
      missing=yes answer="not found"
      if [ "${2:-}" != wait ]; then return; fi
    fi
    # On one line, and without what is behind a "?": that can be a signature that
    # opens a private image.
    answer="$(tr '\n' ' ' <<<"$answer" | sed -E 's/\?[^[:space:]"]*/?.../g')"
    echo "Asked the registry for $image:$1 ($try of $tries): ${answer:-no answer}" >&2
  done
  if [ -n "$missing" ]; then return; fi
  echo "::error::Can't tell whether $image:$1 is in the registry: ${answer:-no answer}" >&2
  return 1
}

# The registry gives somebody who isn't logged in a token for a public image, and
# refuses it for a private one. Also for one that doesn't exist, hence the tag.
stop_unless_private() {
  local answer there
  if ! there="$(digest private)" || [ -z "$there" ]; then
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
  local paths files there
  if [ "${BRANCH:-}" = production ] && ! grep -qxF -- "$app" < <(tr -s ', \t\r' '\n' <<<"${PRODUCTION_IMAGES:-}"); then
    # It has a deploy address, so it changed over and Dokploy doesn't build it.
    if grep -q "^${app}[[:space:]]" <<<"${DEPLOY_HOOKS:-}"; then
      echo "::error::$app has an address in DEPLOY_HOOKS but isn't in PRODUCTION_IMAGES, so nobody deploys it. Add its name there, or see \"To let Dokploy build an app again\" in docs/dokploy-deploy.md." >&2
      exit 1
    fi
    echo "::notice::$app isn't in PRODUCTION_IMAGES, so nothing is done for it here. Dokploy builds it." >&2
    return
  fi
  mapfile -t paths < <("$(dirname "$0")/app-paths.sh" "$app")
  if [ "${#paths[@]}" = 0 ]; then
    echo "::error::app-paths.sh knows no files for $app." >&2
    exit 1
  fi
  if [ -n "${PRIVATE_IMAGE:-}" ]; then stop_unless_private; fi
  files="$(git ls-tree -r HEAD -- "${paths[@]}")"
  if [ -n "${BUILD_ARGS:-}" ]; then files+=$'\n'"$BUILD_ARGS"; fi
  if [ -n "${MORE_SETTINGS:-}" ]; then files+=$'\n'"$MORE_SETTINGS"; fi
  tag="files-$(sha256sum <<<"$files" | cut -c1-20)"
  echo "tag=$tag"
  there="$(digest "$tag")"
  if [ -n "$there" ]; then echo "build=false"; else echo "build=true"; fi
}

release() {
  local tip new hook line address answer edge deployed problem=""
  # This run just pushed it, or just saw it.
  new="$(digest "$tag" wait)"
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
  edge="$(digest edge)"
  if [ "$new" = "$edge" ] && [ "$new" = "$deployed" ] && [ "${FORCE:-}" != true ]; then
    echo "$app didn't change. Nothing to deploy."
    return
  fi

  if [ "$BRANCH" != production ] && ! problem="$("$(dirname "$0")/staging-migration.sh")"; then
    problem="${problem:-The check on the migrations of ${SHA:0:8} broke off.}"
  fi
  # After the wait: a newer commit can have come in, and can have taken the place
  # of these migrations.
  tip="$(gh api "repos/$REPO/commits/$BRANCH" --jq .sha)"
  if [ "$tip" != "$SHA" ]; then
    echo "$BRANCH has a newer commit. Its own run releases $app."
    return
  fi
  if [ -n "$problem" ]; then
    echo "::error::$app isn't deployed. $problem When they are green, start this job again. The next run on $BRANCH tries again too."
    exit 1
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
