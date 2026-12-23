#!/usr/bin/env bash
# Writes the settings of every app in Dokploy to one file, to rebuild the server
# from (docs/rebuild-server.md). Of variables, build arguments and build secrets
# it only writes the names. The file still holds addresses, so it never goes in
# a git repository, and this one is public.
#
# Usage: export-settings.sh <folder>
# Env: DOKPLOY_URL      address of the Dokploy panel, http://localhost:3000 on
#                       the server itself
#      DOKPLOY_API_KEY  Dokploy > Settings > Profile > API/CLI Keys
set -euo pipefail

folder="${1:?Usage: export-settings.sh <folder>}"
: "${DOKPLOY_URL:?}" "${DOKPLOY_API_KEY:?}"

folder="$(cd "$folder" && pwd -P)"
parent="$folder"
while [ "$parent" != / ]; do
  if [ -e "$parent/.git" ]; then
    echo "$folder is in a git repository. Choose a folder outside it." >&2
    exit 2
  fi
  parent="$(dirname "$parent")"
done

api() { # <call>
  # From a file, so the key isn't in the list of processes.
  curl -fsS --max-time 60 -H @<(echo "x-api-key: $DOKPLOY_API_KEY") "${DOKPLOY_URL%/}/api/$1"
}

# Only the fields that are named here end up in the file, so a new kind of secret
# in Dokploy can't slip in.
read -r -d '' settings <<'JQ' || true
def names: [(. // "") | split("\n")[] | capture("^(?<name>[A-Z][A-Z0-9_]*)=").name];
{
  name, appName, sourceType, composePath, composeType,
  owner, repository, branch, buildPath, triggerType, autoDeploy, watchPaths,
  customGitBranch, customGitBuildPath,
  customGitUrl: (.customGitUrl // "" | sub("//[^/@]*@"; "//")),
  dockerImage, buildType, dockerfile, dockerContextPath, dockerBuildStage,
  replicas, cpuLimit, cpuReservation, memoryLimit, memoryReservation,
  networkSwarm, modeSwarm, placementSwarm, healthCheckSwarm, restartPolicySwarm,
  updateConfigSwarm, rollbackConfigSwarm, stopGracePeriodSwarm,
  variables: (.env | names), buildArgs: (.buildArgs | names), buildSecrets: (.buildSecrets | names),
  domains: [.domains[]? | {host, path, port, https, certificateType, serviceName}],
  mounts: [.mounts[]? | {type, mountPath, volumeName, hostPath, filePath}],
  ports: [.ports[]? | {publishedPort, targetPort, protocol, publishMode}],
  # Set, but not in this file: these can hold a secret.
  alsoSet: (. as $all | ["command", "args", "labelsSwarm", "security", "redirects", "registryId", "composeFile"]
    | map(select($all[.] | . != null and . != "" and . != [] and . != {})))
}
| with_entries(select(.value | . != null and . != "" and . != []))
JQ

umask 077
new="$folder/.dokploy-settings.new"
trap 'rm -f "$new"' EXIT
projects="$(api project.all)"
while IFS=$'\t' read -r project environment kind id; do
  api "$kind.one?${kind}Id=$id" |
    jq --arg project "$project" --arg environment "$environment" --arg kind "$kind" \
      "{project: \$project, environment: \$environment, kind: \$kind} + ($settings)"
done < <(jq -r '.[] | .name as $project | .environments[] | .name as $environment
  | (.applications[]? | [$project, $environment, "application", .applicationId]),
    (.compose[]? | [$project, $environment, "compose", .composeId])
  | @tsv' <<<"$projects") >"$new"

count="$(jq -s length "$new")"
if [ "$count" -eq 0 ]; then
  echo "Dokploy named no apps. Does this key belong to the owner?" >&2
  exit 1
fi
file="$folder/dokploy-settings-$(date +%F).json"
jq -s '{dokploy: "docs/rebuild-server.md says how to use this", apps: sort_by(.project, .environment, .name)}' "$new" >"$file"
echo "$count app(s) in $file"
