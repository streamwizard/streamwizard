#!/usr/bin/env bash
# Tests app-image.sh with stand-ins for docker, gh and curl.
#
# Usage: .github/scripts/app-image.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
workflow="$scripts/../workflows/app-images.yml"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

mkdir "$tmp/bin"
# The registry is a folder: one file per tag, with the digest in it.
cat >"$tmp/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
case "$*" in
  "buildx imagetools inspect ghcr.io/streamwizard/${PRIVATE_IMAGE:-ws-server}:"*) cat "$REGISTRY/${4##*:}" 2>/dev/null ;;
  "buildx imagetools create --tag ghcr.io/streamwizard/ws-server:edge ghcr.io/streamwizard/ws-server@"*)
    echo "MOVED" && echo "${6#*@}" >"$REGISTRY/edge" ;;
  "buildx imagetools create --tag ghcr.io/streamwizard/ws-server:deployed ghcr.io/streamwizard/ws-server@"*)
    echo "${6#*@}" >"$REGISTRY/deployed" ;;
  *) echo "unexpected: docker $*" >&2 && exit 64 ;;
esac
DOCKER
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
if [ "$*" = "api repos/o/r/commits/staging --jq .sha" ]; then echo "$TIP"; else exit 64; fi
GH
cat >"$tmp/bin/curl" <<'CURL'
#!/usr/bin/env bash
case "${*: -1}" in
  "https://ghcr.io/token?scope=repository:streamwizard/$PRIVATE_IMAGE:pull") printf %s "$ANYBODY" ;;
  *) echo "${*: -1} $(cat)" >>"$REGISTRY/../calls" && printf %s "$ANSWER" ;;
esac
CURL
chmod +x "$tmp/bin/"*
export REGISTRY="$tmp/registry" REPO=o/r BRANCH=staging SHA=aaaaaaaaaa

report() { # <case> <ok?> <output>
  if [ "$2" = yes ]; then echo "ok   $1"; else echo "FAIL $1"$'\n'"$3" && failures=$((failures + 1)); fi
}

release() { # <pass|fail> <case> <edge> <tip> <force> <answer> <hooks> <moved?> <calls> <text>
  local out status=pass moved=no calls=0
  rm -rf "$REGISTRY" "$tmp/calls" && mkdir "$REGISTRY"
  echo sha256:new >"$REGISTRY/files-1"
  if [ -n "$3" ]; then echo "$3" | tee "$REGISTRY/deployed" >"$REGISTRY/edge"; fi
  out="$(PATH="$tmp/bin:$PATH" TIP=$4 FORCE=$5 ANSWER=$6 DEPLOY_HOOKS=$7 "$scripts/app-image.sh" release ws-server files-1 2>&1)" || status=fail
  if grep -q MOVED <<<"$out"; then moved=yes; fi
  if [ -f "$tmp/calls" ]; then calls="$(wc -l <"$tmp/calls")"; fi
  if [ "$status $moved $calls" = "$1 $8 $9" ] && grep -qF -- "${10}" <<<"$out" && ! grep -q "hook.test" <<<"$out"; then
    report "$2" yes
  else
    report "$2" no "$status moved=$moved calls=$calls"$'\n'"$out"
  fi
}
hooks=$'rest-api https://hook.test/other\nws-server https://hook.test/ws'
release pass "a new image is moved and deployed" sha256:old $SHA "" 200 "$hooks" yes 1 "Dokploy deploys ws-server."
if grep -q '^https://hook.test/ws .*"id":"aaaaaaaaaa"' "$tmp/calls"; then report "the address of this app, with the commit" yes; else report "the address of this app, with the commit" no "$(cat "$tmp/calls")"; fi
release pass "the first image ever" "" $SHA "" 200 "$hooks" yes 1 "Dokploy deploys ws-server."
release pass "an app that didn't change isn't deployed" sha256:new $SHA "" 200 "$hooks" no 0 "didn't change"
release pass "a run that was started again deploys anyway" sha256:new $SHA true 200 "$hooks" yes 1 "Dokploy deploys ws-server."
release pass "an older run never moves it back" sha256:old bbbbbbbbbb true 200 "$hooks" no 0 "newer commit"
release pass "an app Dokploy still builds only gets its image" sha256:old $SHA "" 200 "rest-api https://hook.test/other" yes 0 "no address for it"
release pass "no addresses at all" sha256:old $SHA "" 200 "" yes 0 "no address for it"
release fail "Dokploy says no" sha256:old $SHA "" 400 "$hooks" yes 1 "(answer 400)"
release fail "Dokploy doesn't answer" sha256:old $SHA "" "" "$hooks" yes 1 "(answer none)"

# Several runs after each other, on the same registry.
rm -rf "$REGISTRY" "$tmp/calls" && mkdir "$REGISTRY"
echo sha256:old | tee "$REGISTRY/edge" "$REGISTRY/deployed" >"$REGISTRY/files-0"
echo sha256:new >"$REGISTRY/files-1"
then_run() { # <pass|fail> <case> <tag> <answer> <hooks> <calls so far> <text>
  local out status=pass calls=0
  out="$(PATH="$tmp/bin:$PATH" TIP=$SHA ANSWER=$4 DEPLOY_HOOKS=$5 "$scripts/app-image.sh" release ws-server "$3" 2>&1)" || status=fail
  if [ -f "$tmp/calls" ]; then calls="$(wc -l <"$tmp/calls")"; fi
  if [ "$status $calls" = "$1 $6" ] && grep -qF -- "$7" <<<"$out"; then report "$2" yes; else report "$2" no "$status calls=$calls"$'\n'"$out"; fi
}
then_run fail "in a row: Dokploy refuses a new image" files-1 400 "$hooks" 1 "(answer 400)"
then_run pass "in a row: the next run deploys it, though the app didn't change since" files-1 200 "$hooks" 2 "Dokploy deploys ws-server."
then_run pass "in a row: and the run after that has nothing to do" files-1 200 "$hooks" 2 "didn't change"
then_run fail "in a row: Dokploy refuses the one before" files-0 400 "$hooks" 3 "(answer 400)"
then_run pass "in a row: undone, so edge goes back to what runs" files-1 200 "$hooks" 4 "Dokploy deploys ws-server."
then_run pass "in a row: a new image without an address" files-0 200 "" 4 "no address for it"
then_run pass "in a row: isn't moved again each run" files-0 200 "" 4 "didn't change"
then_run pass "in a row: and is deployed once there is an address" files-0 200 "$hooks" 5 "Dokploy deploys ws-server."

# find: a small repository with the real script that names the paths of an app.
repo="$tmp/repo"
mkdir -p "$repo/.github/scripts" "$repo/apps/ws-server/src" "$repo/apps/rest-api" "$repo/packages/logger"
cp "$scripts/app-image.sh" "$scripts/app-paths.sh" "$repo/.github/scripts/"
echo '{"dependencies":{"@repo/logger":"*"}}' >"$repo/apps/ws-server/package.json"
echo '{}' | tee "$repo/packages/logger/package.json" >"$repo/apps/rest-api/package.json"
commit() { git -C "$repo" add -A && git -C "$repo" -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm "$1"; }
found() { (cd "$repo" && PATH="$tmp/bin:$PATH" .github/scripts/app-image.sh find ws-server); }
is() { if [ "$2" = "$3" ]; then report "$1" yes; else report "$1" no "got: $2"$'\n'"not: $3"; fi; }
git -C "$repo" init -q
commit first
rm -rf "$REGISTRY" && mkdir "$REGISTRY"
first="$(found)"
tag="$(sed -n 's/^tag=//p' <<<"$first")"
is "find: an image that isn't there is built" "$first" "tag=$tag"$'\n'"build=true"
echo sha256:one >"$REGISTRY/$tag"
is "find: an image that is there isn't built" "$(found)" "tag=$tag"$'\n'"build=false"
echo "x" >"$repo/apps/rest-api/other.ts" && commit "another app"
is "find: another app changes nothing" "$(found)" "tag=$tag"$'\n'"build=false"
echo "x" >"$repo/packages/logger/index.ts" && commit "a package it uses"
is "find: a package it uses does" "$(found | grep build)" "build=true"
rm "$repo/packages/logger/index.ts" && commit "undone"
is "find: undone, the image from before" "$(found)" "tag=$tag"$'\n'"build=false"

# find for an image that has to be private.
private() { # <build|stop> <case> <answer without a login> <text>
  local out status=build
  out="$(cd "$repo" && PATH="$tmp/bin:$PATH" PRIVATE_IMAGE=ws-server-staging ANYBODY=$3 BUILD_ARGS="${5:-}" .github/scripts/app-image.sh find ws-server 2>&1)" || status=stop
  if [ "$status" = "$1" ] && grep -qF -- "$4" <<<"$out" && { [ "$status" = build ] || ! grep -q "build=" <<<"$out"; }; then
    report "$2" yes
  else
    report "$2" no "$status"$'\n'"$out"
  fi
}
denied='{"errors":[{"code":"DENIED","message":"requested access to the resource is denied"}]}'
rm -rf "$REGISTRY" && mkdir "$REGISTRY"
private stop "private: an image that isn't there yet is never built" "$denied" "isn't there"
echo sha256:p >"$REGISTRY/private"
private build "private: a private one is built" "$denied" "build=true"
private build "private: also when the registry calls it unauthorized" '{"errors":[{"code":"UNAUTHORIZED","message":"authentication required"}]}' "build=true"
private stop "private: a public one isn't" '{"token":"abc"}' "doesn't look private"
private stop "private: no answer isn't private" "" "says nothing"
private stop "private: another error isn't either" '{"errors":[{"code":"TOOMANYREQUESTS"}]}' "says TOOMANYREQUESTS"
private stop "private: nor is a page of something else" '<html>' "says nothing"
echo sha256:one >"$REGISTRY/$tag"
private build "settings: without them, the name of the files" "$denied" "build=false"
private build "settings: they are in the name" "$denied" "build=true" "WS_SERVER_URL=one"

# Every app in the workflow is one that app-paths.sh knows.
apps="$(sed -nE 's/^ +- app: ([a-z-]+)$/\1/p' "$workflow")"
is "workflow: it has the apps" "$([ "$(wc -l <<<"$apps")" -ge 10 ] && echo yes)" yes
for app in $apps; do
  if "$scripts/app-paths.sh" "$app" >/dev/null 2>&1; then report "workflow: $app" yes; else report "workflow: $app" no "unknown app"; fi
done


# Everything for staging is private. Of the web apps, nothing is in GitHub's cache.
web="$(sed -n '/^  web:$/,$p' "$workflow")"
is "workflow: each web app is in the job of the private ones" \
  "$(sed -nE 's/^ +- app: (.*)$/\1/p' <<<"$web" | sort | xargs)" "$(cd "$scripts/../../apps" && echo web-*)"
is "workflow: it only pushes private images" \
  "$(grep -oE 'ghcr.io/streamwizard/[^:]+' "$workflow" | sort -u)" "ghcr.io/streamwizard/\${{ env.PRIVATE_IMAGE }}"
is "workflow: both jobs name the one for staging" \
  "$(grep -cF "      PRIVATE_IMAGE: \${{ matrix.app }}-staging" "$workflow")" 2
is "workflow: the web apps keep no cache" "$(grep -cE '^ +cache-(to|from):' <<<"$web")" 0

if [ "$failures" -gt 0 ]; then echo "$failures failed" && exit 1; fi
