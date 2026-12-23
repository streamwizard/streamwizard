#!/usr/bin/env bash
# Tests export-settings.sh with a stand-in for curl that answers like Dokploy.
#
# Usage: infra/dokploy/export-settings.test.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

mkdir -p "$tmp/bin" "$tmp/out" "$tmp/repo/.git" "$tmp/repo/backup"
cat >"$tmp/bin/curl" <<'CURL'
#!/usr/bin/env bash
case "${*: -1}" in
  *"$FAILS"*) echo "curl: (22) 429" >&2 && exit 22 ;;
  */api/project.all)
    echo '[{"name":"site","environments":[{"name":"production","applications":[{"applicationId":"a1"}],"compose":[{"composeId":"c1"}],"redis":[]}]}]' ;;
  */api/application.one?applicationId=a1)
    cat <<'JSON'
{"applicationId":"a1","name":"rest-api","dockerfile":"apps/rest-api/Dockerfile","replicas":1,"watchPaths":["apps/**"],
 "env":"DOPPLER_TOKEN=hidden-1\n# NOTE=hidden-2\nKEY=\"hidden-3\nhidden-4=\"","buildArgs":"TOKEN=hidden-5","buildSecrets":null,
 "previewEnv":"A=hidden-6","password":"hidden-7","refreshToken":"hidden-8","command":"run --key hidden-9","args":[],
 "newSecretOfNextYear":"hidden-10","github":{"githubPrivateKey":"hidden-11"},"customGitUrl":"https://me:hidden-12@example.com/a.git",
 "security":[{"username":"u","password":"hidden-13"}],"labelsSwarm":{},"domains":[{"host":"example.com","port":8080,"https":true}],
 "mounts":[{"type":"file","mountPath":"/x","filePath":"x","content":"hidden-14"}]}
JSON
    ;;
  */api/compose.one?composeId=c1)
    echo '{"composeId":"c1","name":"engine","composePath":"infra/a.yml","env":"REDIS_PASSWORD=hidden-15","composeFile":"x: hidden-16"}' ;;
  *) echo "unexpected: $*" >&2 && exit 64 ;;
esac
CURL
chmod +x "$tmp/bin/curl"
export PATH="$tmp/bin:$PATH" DOKPLOY_URL=http://localhost:3000 DOKPLOY_API_KEY=hidden-key FAILS=nothing

check() { # <case> <command...>
  local name="$1"
  shift
  if "$@"; then
    echo "ok   $name"
  else
    echo "FAIL $name"
    cat "$tmp/log" "$tmp"/out/*.json 2>/dev/null || true
    failures=$((failures + 1))
  fi
}
export_to() { "$here/export-settings.sh" "$@" >"$tmp/log" 2>&1; }
refuses() { ! export_to "$@"; }
is() { [ "$(jq -c "$1" "$tmp"/out/dokploy-settings-*.json)" = "$2" ]; }
nothing_hidden() { ! grep -rq hidden "$tmp/out" "$tmp/log"; }

check "writes a file" export_to "$tmp/out"
check "with every app" is '[.apps[].name]' '["engine","rest-api"]'
check "with the settings to type over" is '.apps[1] | [.project, .environment, .dockerfile, .replicas, .watchPaths[0], .domains[0].host, .mounts[0].mountPath]' \
  '["site","production","apps/rest-api/Dockerfile",1,"apps/**","example.com","/x"]'
check "with the names of the variables" is '[.apps[] | .variables]' '[["REDIS_PASSWORD"],["DOPPLER_TOKEN","KEY"]]'
check "it says what else is set" is '[.apps[] | .alsoSet]' '[["composeFile"],["command","security"]]'
check "without any value that can be secret" nothing_hidden
check "only the owner can read it" [ "$(stat -c %a "$tmp"/out/dokploy-settings-*.json)" = 600 ]

rm "$tmp"/out/*
FAILS=compose.one check "one app that can't be read stops it" refuses "$tmp/out"
check "and leaves no half file" [ -z "$(ls -A "$tmp/out")" ]
check "never in a git repository" refuses "$tmp/repo/backup"
check "nor in this one" refuses "$here"

[ "$failures" -eq 0 ] || { echo "$failures case(s) failed."; exit 1; }
