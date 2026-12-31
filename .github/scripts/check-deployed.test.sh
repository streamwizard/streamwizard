#!/usr/bin/env bash
# Tests check-deployed.sh with stand-ins for curl and gh, and that every app
# image and health answer has its commit.
#
# Usage: .github/scripts/check-deployed.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
root="$scripts/../.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

new=1111111111111111111111111111111111111111
old=2222222222222222222222222222222222222222
newer=3333333333333333333333333333333333333333

# Answers with line N of <tmp>/<host> on the Nth call, and keeps to the last
# line after that. "down" is no answer.
mkdir "$tmp/bin"
cat >"$tmp/bin/curl" <<'CURL'
#!/usr/bin/env bash
host="${*: -1}"
host="${host#https://}"
file="$TMP/${host%%/*}"
echo x >>"$file.calls"
calls="$(wc -l <"$file.calls")"
lines="$(wc -l <"$file")"
line="$(sed -n "$((calls < lines ? calls : lines))p" "$file")"
if [ "$line" = down ]; then echo "curl: could not reach $host" >&2 && exit 7; fi
echo "$line"
CURL
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$*" in
  *"compare/$SHA...3333"*) echo ahead ;;
  *"compare/$SHA...2222"*) echo behind ;;
  *) exit 1 ;;
esac
GH
chmod +x "$tmp/bin/"*
export PATH="$tmp/bin:$PATH" TMP="$tmp" SHA=$new REPO=o/r GH_TOKEN=token PAUSE=0 ROUNDS=4

answers() { # <host> <commit|none|unknown|page|down>...
  local host=$1 answer
  shift
  : >"$tmp/$host.calls"
  for answer in "$@"; do
    case "$answer" in
      down) echo down ;;
      page) echo '<html>Checking your browser</html>' ;;
      none) echo '{"ok":true}' ;;
      *) echo "{\"ok\":true,\"commit\":\"$answer\"}" ;;
    esac
  done >"$tmp/$host"
}

everything_new() {
  export BRANCH=production PRODUCTION_HEALTH_URLS="" STAGING_HEALTH_URLS=""
  answers streamwizard.org "$new"
  answers overlay.streamwizard.org "$new"
  answers admin.streamwizard.org "$new"
}

report() { # <ok?> <case> [output]
  if [ "$1" = yes ]; then
    echo "ok   $2"
  else
    echo "FAIL $2"
    printf '%s\n' "${3:-}"
    failures=$((failures + 1))
  fi
}

run() { # <pass|fail> <case> [text the output must hold; !text: must not]...
  local want=$1 name=$2 out status=pass ok=yes text
  shift 2
  out="$("$scripts/check-deployed.sh" 2>&1)" || status=fail
  [ "$status" = "$want" ] || ok=no
  for text in "$@" '!https://' '!streamwizard.org' '!.invalid'; do
    if [[ "$text" == !* ]]; then
      if grep -qF -- "${text#!}" <<<"$out"; then ok=no; fi
    else
      grep -qF -- "$text" <<<"$out" || ok=no
    fi
  done
  report "$ok" "$name" "wanted $want, got $status:"$'\n'"$out"
}

everything_new
run pass "every app runs the new commit" "site runs 11111111" "overlay runs 11111111" "admin runs 11111111" "Not checked, no address given: rest-api"

everything_new
answers overlay.streamwizard.org "$old" down "$new"
run pass "an app that takes a while" "overlay runs 11111111" '!::error::'

everything_new
answers admin.streamwizard.org "$old"
run fail "one app keeps running the old commit" "::error::admin is behind: it still runs 22222222, not 11111111" '!site is behind' '!overlay is behind'

everything_new
answers streamwizard.org none
run fail "an app from before the commit was in the answer" "::error::site is behind"

everything_new
answers streamwizard.org "$newer"
run pass "a newer commit counts" "site runs 33333333"

everything_new
answers streamwizard.org 4444444444444444444444444444444444444444
run fail "a commit GitHub doesn't know does not count" "::error::site is behind: it still runs 44444444"

everything_new
answers streamwizard.org "$old" down
run fail "an app that stops answering" "::error::site stopped answering"

everything_new
answers overlay.streamwizard.org unknown
run pass "an image without git data is a warning" "::warning::overlay doesn't know"

everything_new
answers admin.streamwizard.org down
run pass "an app that can't be reached from here is a warning" "::warning::admin never answered"

everything_new
answers admin.streamwizard.org page
run pass "a page of something in front of the app is not its answer" "::warning::admin never answered"

everything_new
for host in streamwizard.org overlay.streamwizard.org admin.streamwizard.org; do answers "$host" down; done
run fail "no app can be reached from here" "::error::Not one app could be checked" "::warning::site never answered"

everything_new
for host in streamwizard.org overlay.streamwizard.org admin.streamwizard.org; do answers "$host" unknown; done
run fail "no app knows its commit" "::error::Not one app could be checked" "::warning::site doesn't know"

everything_new
answers streamwizard.org down
answers overlay.streamwizard.org down
run pass "one app that could be checked is enough" "::warning::site never answered" "admin runs 11111111" '!::error::'

everything_new
answers api.invalid "$old"
secret=$'rest-api https://api.invalid/health\n'
PRODUCTION_HEALTH_URLS=$secret run fail "an app from the secret" "::error::rest-api is behind" '!given: rest-api'
STAGING_HEALTH_URLS=$secret run pass "the addresses of staging don't count for production" "given: rest-api"
PRODUCTION_HEALTH_URLS=$'https://api.invalid/health rest-api\nhttps://api.invalid/health' run pass \
  "a line the wrong way round is skipped, not printed" "::warning::A line in the secret" "given: rest-api"

# Apps that weren't built again, in a history with a change of the overlays only.
git init -q "$tmp/history"
change() { # <file>
  mkdir -p "$tmp/history/$(dirname "$1")" && echo "$RANDOM$RANDOM" >>"$tmp/history/$1"
  git -C "$tmp/history" add -A && git -C "$tmp/history" -c user.name=t -c user.email=t@example.com commit -q -m "$1"
  git -C "$tmp/history" rev-parse HEAD
}
before="$(change apps/web-streamwizard/a.ts)"
shared="$(change packages/schemas/a.ts)"
overlay_only="$(change apps/web-overlay/a.ts)"
cd "$tmp/history"

everything_new
answers streamwizard.org "$shared"
answers overlay.streamwizard.org "$overlay_only"
answers admin.streamwizard.org "$shared"
SHA=$overlay_only run pass "apps without a change keep their version" "site runs ${shared:0:8}. Nothing of it changed since" "overlay runs ${overlay_only:0:8}."

answers overlay.streamwizard.org "$shared"
SHA=$overlay_only run fail "an app with a change needs the new version" "::error::overlay is behind" '!site is behind'

answers streamwizard.org "$before"
SHA=$overlay_only run fail "a change in a package the app uses is a change" "::error::site is behind"

# Going back: the pushed commit undoes the last change, so App Images takes the
# image from before, and that names an older commit.
git rm -q packages/schemas/a.ts && git -c user.name=t -c user.email=t@example.com commit -q -m "undone"
undone="$(git rev-parse HEAD)"
everything_new
answers overlay.streamwizard.org "$undone"
answers admin.streamwizard.org "$undone"
answers streamwizard.org "$before"
SHA=$undone run pass "after going back, the image from before is fine" "site runs ${before:0:8}. Nothing of it changed since"
answers streamwizard.org "$shared"
SHA=$undone run fail "after going back, the version that was undone isn't" "::error::site is behind"
cd "$tmp"

export BRANCH=staging
answers staging.streamwizard.org "$new"
answers admin-staging.streamwizard.org "$new"
run pass "staging has addresses of its own" "site runs 11111111" "given: overlay"
STAGING_HEALTH_URLS=$secret run fail "staging has a secret of its own" "::error::rest-api is behind"

BRANCH=feature run fail "any other branch" "Nothing is deployed from feature"

# --- the commit script, and the images that use it ---
git init -q -b some/branch "$tmp/repo"
git -C "$tmp/repo" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m one
head="$(git -C "$tmp/repo" rev-parse HEAD)"
commit_in() { (cd "$1" && "$root/scripts/docker/source-commit.sh"); }
same() { if [ "$2" = "$3" ]; then report yes "$1"; else report no "$1" "wanted $2, got $3"; fi; }
same "commit: on a branch" "$head" "$(commit_in "$tmp/repo")"
git -C "$tmp/repo" checkout -q --detach
same "commit: on no branch" "$head" "$(commit_in "$tmp/repo")"
same "commit: without git data" unknown "$(commit_in "$tmp/bin")"

for file in "$root"/apps/*/Dockerfile; do
  app="$(basename "$(dirname "$file")")"
  # Runs on the OBS nodes, which update at their own time.
  if [ "$app" = obs-instance-manager ]; then continue; fi
  if grep -qxF "COPY --from=source /commit /commit" "$file"; then report yes "image: $app"; else report no "image: $app has no /commit"; fi
  if grep -rqF 'from "@repo/sentry/commit"' "$root/apps/$app/src"; then report yes "health answer: $app"; else report no "health answer: $app doesn't name its commit"; fi
done

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
