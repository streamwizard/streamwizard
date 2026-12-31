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
# The registry is a folder: one file per tag, with the digest in it. A file with
# the same name in the folder `trouble` has the errors that come first, one per line.
cat >"$tmp/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
case "$*" in
  "buildx imagetools inspect ghcr.io/streamwizard/${PRIVATE_IMAGE:-ws-server}:"*)
    tag="${4##*:}" trouble="$REGISTRY/../trouble/${4##*:}"
    echo "$tag" >>"$REGISTRY/../asked"
    if [ -s "$trouble" ]; then
      echo "ERROR: $(head -n 1 "$trouble")" >&2 && sed -i 1d "$trouble" && exit 1
    fi
    if [ ! -f "$REGISTRY/$tag" ]; then echo "ERROR: $4: not found" >&2 && exit 1; fi
    cat "$REGISTRY/$tag" ;;
  "buildx imagetools create --tag ghcr.io/streamwizard/ws-server:edge ghcr.io/streamwizard/ws-server@"*)
    echo "MOVED" && echo "${6#*@}" >"$REGISTRY/edge" ;;
  "buildx imagetools create --tag ghcr.io/streamwizard/ws-server:deployed ghcr.io/streamwizard/ws-server@"*)
    echo "${6#*@}" >"$REGISTRY/deployed" ;;
  *) echo "unexpected: docker $*" >&2 && exit 64 ;;
esac
DOCKER
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$*" in
  "api repos/o/r/commits/$BRANCH --jq .sha")
    if [ -n "${LATER:-}" ] && [ -f "$REGISTRY/../migration" ]; then echo "$LATER"; else echo "$TIP"; fi ;;
  "api repos/o/r/actions/workflows/deploy-staging-db.yml/runs?"*)
    echo asked >>"$REGISTRY/../migration"
    if [ "$MIGRATION" = down ]; then exit 1; fi
    echo "completed $MIGRATION https://runs.test/1" ;;
  *) exit 64 ;;
esac
GH
cat >"$tmp/bin/curl" <<'CURL'
#!/usr/bin/env bash
case "${*: -1}" in
  "https://ghcr.io/token?scope=repository:streamwizard/$PRIVATE_IMAGE:pull") printf %s "$ANYBODY" ;;
  *) echo "${*: -1} $(cat)" >>"$REGISTRY/../calls" && printf %s "$ANSWER" ;;
esac
CURL
chmod +x "$tmp/bin/"*
export REGISTRY="$tmp/registry" REPO=o/r BRANCH=staging SHA=aaaaaaaaaa RETRY_SECONDS=0 POLL_SECONDS=0 MIGRATION=success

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

# The migrations of the same commit go first.
migration() { # <pass|fail> <case> <how they ended> <tip> <moved, called?> <text>
  local out status=pass did=no
  rm -rf "$REGISTRY" "$tmp/calls" "$tmp/migration" && mkdir "$REGISTRY"
  echo sha256:old | tee "$REGISTRY/edge" >"$REGISTRY/deployed"
  echo sha256:new >"$REGISTRY/files-1"
  out="$(PATH="$tmp/bin:$PATH" MIGRATION=$3 TIP=$4 ANSWER=200 DEPLOY_HOOKS=$hooks "$scripts/app-image.sh" release ws-server files-1 2>&1)" || status=fail
  if [ -f "$tmp/calls" ] || grep -qx sha256:new "$REGISTRY/edge"; then did=yes; fi
  if [ "$status $did" = "$1 $5" ] && grep -qF -- "$6" <<<"$out"; then report "$2" yes; else report "$2" no "$status did=$did"$'\n'"$out"; fi
}
migration pass "migration: green, so the app is deployed" success $SHA yes "Dokploy deploys ws-server."
migration fail "migration: red, so nothing moves and nothing is deployed" failure $SHA no \
  "::error::ws-server isn't deployed. The migrations of aaaaaaaa aren't on staging, their run ended with failure: https://runs.test/1 When they are green, start this job again."
migration fail "migration: nobody knows, so nothing is deployed" down $SHA no "::error::ws-server isn't deployed. The migrations of aaaaaaaa still weren't done"
migration pass "migration: dropped for a newer commit, whose run releases the app" cancelled bbbbbbbbbb no "newer commit"
LATER=bbbbbbbbbb migration pass "migration: a newer commit came in during the wait, so its run releases the app" success $SHA no "newer commit"
migration fail "migration: dropped without a newer commit" cancelled $SHA no "ended with cancelled"
rm -f "$tmp/migration"
release pass "migration: an app that didn't change doesn't wait for them" sha256:new $SHA "" 200 "$hooks" no 0 "didn't change"
if [ -f "$tmp/migration" ]; then report "migration: and doesn't ask" no "it asked"; else report "migration: and doesn't ask" yes; fi

# Production only gets a commit after its migrations (release.test.sh).
rm -f "$tmp/migration"
export BRANCH=production
release pass "production: a new image is moved and deployed" sha256:old $SHA "" 200 "$hooks" yes 1 "Dokploy deploys ws-server."
release pass "production: an older run never moves it back" sha256:old bbbbbbbbbb "" 200 "$hooks" no 0 "newer commit"
release pass "production: an app that has no address yet only gets its image" sha256:old $SHA "" 200 "" yes 0 "no address for it"
release fail "production: Dokploy says no" sha256:old $SHA "" 400 "$hooks" yes 1 "(answer 400)"
if [ -f "$tmp/migration" ]; then report "production: nothing waits for the migrations of staging" no "it asked"; else report "production: nothing waits for the migrations of staging" yes; fi
export BRANCH=staging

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

# On production, only the apps that changed over.
listed() { # <case> <PRODUCTION_IMAGES> <output without the notice>
  local out
  rm -f "$tmp/asked"
  out="$(cd "$repo" && BRANCH=production PRODUCTION_IMAGES=$2 PATH="$tmp/bin:$PATH" .github/scripts/app-image.sh find ws-server 2>"$tmp/log")" || out=failed
  is "$1" "$out" "$3"
  if [ -z "$3" ]; then is "$1: and it says so, without asking the registry" "$(grep -c "^::notice::ws-server isn't in PRODUCTION_IMAGES" "$tmp/log") $([ -f "$tmp/asked" ] && echo asked)" "1 "; fi
}
listed "production: no app changed over" "" ""
listed "production: another app did" "rest-api web-admin" ""
listed "production: a name that only looks like it" "ws-server-two my-ws-server" ""
DEPLOY_HOOKS="$hooks" listed "production: has an address but was taken off the list" "web-admin" failed
is "production: and it names the mistake" "$(grep -c '^::error::ws-server has an address in DEPLOY_HOOKS' "$tmp/log") $(grep -c hook.test "$tmp/log")" "1 0"
DEPLOY_HOOKS="ws-server-two https://hook.test/two" listed "production: an address of an app with a longer name" "web-admin" ""
listed "production: this one did" "rest-api ws-server" "tag=$tag"$'\n'"build=false"
listed "production: one name per line" $'rest-api\r\nws-server\r\n' "tag=$tag"$'\n'"build=false"
listed "production: with commas" "rest-api, ws-server,web-admin" "tag=$tag"$'\n'"build=false"

# find for an image that has to be private.
private() { # <build|stop> <case> <answer without a login> <text>
  local out status=build
  out="$(cd "$repo" && PATH="$tmp/bin:$PATH" PRIVATE_IMAGE=ws-server-staging ANYBODY=$3 BUILD_ARGS="${5:-}" MORE_SETTINGS="${6:-}" .github/scripts/app-image.sh find ws-server 2>&1)" || status=stop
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
private build "settings: the ones of one environment too" "$denied" "build=true" "" "NEXT_PUBLIC_DOCS_URL=one"

# The registry answers with an error. Only "not found" means a tag isn't there.
timeout='failed to do request: Head "https://ghcr.io/v2/x/manifests/y": net/http: TLS handshake timeout'
broken='unexpected status from HEAD request to https://ghcr.io/v2/x/manifests/y: 503 Service Unavailable'
trouble() { # <tag> <times> <error>: the first lookups of this tag fail
  rm -rf "$tmp/trouble" "$tmp/asked" "$tmp/calls" && mkdir "$tmp/trouble"
  for ((i = 0; i < $2; i++)); do echo "$3"; done >"$tmp/trouble/$1"
}
fresh() { # a registry with a new image, and an older one that runs
  rm -rf "$REGISTRY" && mkdir "$REGISTRY"
  echo sha256:old | tee "$REGISTRY/edge" >"$REGISTRY/deployed"
  echo sha256:new >"$REGISTRY/files-1"
}
asked() { # <case> <tag> <times>
  is "$1" "$(grep -cx -- "$2" "$tmp/asked")" "$3"
}
fresh && trouble files-1 1 "$timeout"
then_run pass "registry: fails once, then the deploy goes on" files-1 200 "$hooks" 1 "Dokploy deploys ws-server."
fresh && trouble files-1 1 "$timeout"
then_run pass "registry: the error it got over is in the log" files-1 200 "$hooks" 1 "TLS handshake timeout"
fresh && trouble files-1 99 "$broken"
then_run fail "registry: keeps failing, so no deploy, and the real error" files-1 200 "$hooks" 0 "::error::Can't tell whether ghcr.io/streamwizard/ws-server:files-1 is in the registry: ERROR: unexpected status from HEAD request to https://ghcr.io/v2/x/manifests/y: 503 Service Unavailable"
asked "registry: it stops asking after a while" files-1 5
fresh && trouble files-1 2 "ghcr.io/streamwizard/ws-server:files-1: not found"
then_run pass "registry: an image that was just pushed shows up later" files-1 200 "$hooks" 1 "Dokploy deploys ws-server."
fresh && trouble none 0 ""
then_run fail "registry: an image that really isn't there" files-9 200 "$hooks" 0 "::error::ghcr.io/streamwizard/ws-server:files-9 is not in the registry."
asked "registry: it asked for that one a few times" files-9 5
for moving in edge deployed; do
  fresh && trouble "$moving" 99 "$broken"
  then_run fail "registry: no deploy when it can't read the tag $moving" files-1 200 "$hooks" 0 "503 Service Unavailable"
  is "registry: and nothing moved ($moving)" "$(cat "$REGISTRY/edge" "$REGISTRY/deployed" | xargs)" "sha256:old sha256:old"
done
fresh && trouble files-1 99 'failed to do request: Get "https://blobs.test/x?se=1&sig=c2VjcmV0": EOF'
out="$(PATH="$tmp/bin:$PATH" TIP=$SHA ANSWER=200 DEPLOY_HOOKS=$hooks "$scripts/app-image.sh" release ws-server files-1 2>&1)" || true
is "registry: the log has the error, without a signature or a deploy address" \
  "$(grep -c 'https://blobs.test/x?...' <<<"$out") $(grep -cE 'sig=|hook\.test' <<<"$out")" "6 0"

rm -rf "$REGISTRY" && mkdir "$REGISTRY" && echo sha256:one >"$REGISTRY/$tag"
trouble "$tag" 1 "$timeout"
is "find: fails once, and the image is there after all" "$(found 2>/dev/null)" "tag=$tag"$'\n'"build=false"
trouble "$tag" 99 "$broken"
status=pass && out="$(found 2>&1)" || status=fail
is "find: keeps failing, so it stops and doesn't build" "$status $(grep -c 'build=' <<<"$out") $(grep -c '^::error::.*503' <<<"$out")" "fail 0 1"
rm "$REGISTRY/$tag" && trouble none 0 ""
is "find: an image that isn't there is built" "$(found 2>&1)" "tag=$tag"$'\n'"build=true"
asked "find: and it asks for that only once" "$tag" 1

echo sha256:p >"$REGISTRY/private"
trouble private 1 "$timeout"
private build "private: fails once, and is private after all" "$denied" "build=true"
trouble private 99 "$broken"
private stop "private: keeps failing, so nothing is built" "$denied" "Nothing is built"
trouble private 99 "$broken"
private stop "private: and the real error is in the log" "$denied" "503 Service Unavailable"
rm -rf "$tmp/trouble"

# Every app in the workflow is one that app-paths.sh knows.
apps="$(sed -nE 's/^ +- app: ([a-z-]+)$/\1/p' "$workflow")"
is "workflow: it has the apps" "$([ "$(wc -l <<<"$apps")" -ge 10 ] && echo yes)" yes
for app in $apps; do
  if "$scripts/app-paths.sh" "$app" >/dev/null 2>&1; then report "workflow: $app" yes; else report "workflow: $app" no "unknown app"; fi
done


# Every image is private. Of the web apps, nothing is in GitHub's cache.
web="$(sed -n '/^  web:$/,$p' "$workflow")"
is "workflow: each web app is in the job of the private ones" \
  "$(sed -nE 's/^ +- app: (.*)$/\1/p' <<<"$web" | sort | xargs)" "$(cd "$scripts/../../apps" && echo web-*)"
is "workflow: it only pushes private images" \
  "$(grep -oE 'ghcr.io/streamwizard/[^:]+' "$workflow" | sort -u)" "ghcr.io/streamwizard/\${{ env.PRIVATE_IMAGE }}"
is "workflow: both jobs name the one for the branch" \
  "$(grep -cxF "      PRIVATE_IMAGE: \${{ matrix.app }}-\${{ github.ref_name }}" "$workflow")" 2
is "workflow: the web apps keep no cache" "$(grep -cE '^ +cache-(to|from):' <<<"$web")" 0
is "workflow: the others only for staging" \
  "$(grep -E '^ +cache-(to|from):' "$workflow" | grep -c "github.ref_name == 'staging' && ")" "$(grep -cE '^ +cache-(to|from):' "$workflow")"
# Before the variable is there, nothing may touch the environment of production.
is "workflow: only staging, and production once an app changed over" \
  "$(grep -cxF "    if: github.ref == 'refs/heads/staging' || (github.ref == 'refs/heads/production' && vars.PRODUCTION_IMAGES != '')" "$workflow")" 2
is "workflow: both jobs know which apps changed over" \
  "$(grep -cxF "          PRODUCTION_IMAGES: \${{ vars.PRODUCTION_IMAGES }}" "$workflow")" 2
is "workflow: by hand on production leaves the apps that run alone" \
  "$(grep -cxF "          FORCE: \${{ (github.event_name == 'workflow_dispatch' && github.ref_name == 'staging') || github.run_attempt > 1 }}" "$workflow")" 2
is "workflow: the settings of one environment are in the name of the image" \
  "$(grep -cxF "          MORE_SETTINGS: \${{ secrets.MORE_BUILD_ARGS }}\${{ secrets[matrix.key] }}" <<<"$web")" 1
is "workflow: both jobs see an app that has an address but isn't on the list" \
  "$(grep -A5 -E '^          PRODUCTION_IMAGES:' "$workflow" | grep -cxF "          DEPLOY_HOOKS: \${{ secrets.DEPLOY_HOOKS }}")" 2
is "workflow: production can push with a token of its own" \
  "$(grep -cxF "          password: \${{ secrets.GHCR_PUSH_TOKEN || secrets.GITHUB_TOKEN }}" "$workflow")" 2
is "workflow: an app without a tag isn't deployed" \
  "$(grep -A3 -xF "      - name: Deploy it" "$workflow" | grep -cxF "        if: steps.image.outputs.tag != ''")" 2

if [ "$failures" -gt 0 ]; then echo "$failures failed" && exit 1; fi
