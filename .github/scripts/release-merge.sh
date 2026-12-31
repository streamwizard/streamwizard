#!/usr/bin/env bash
# Last step of a release (deploy-prod.yml): merges main into production, which
# Dokploy deploys.
#
# production is protected by a ruleset: changes only through a merge-commit PR,
# which the release app may merge without review. The Actions token can do
# neither, so the PR is opened and merged by that app: a GitHub App of the
# organization, on this repo only (contents, pull requests and workflows
# read/write).
#
# Env: GH_TOKEN (of the release app), ACTIONS_TOKEN (reads this repo's runs), REPO,
# SHA (the commit that was built and migrated).
set -euo pipefail
source "$(dirname "$0")/newer-run.sh"

# Ship only that commit. If main moved on during the migration, the newer
# commit's own run builds, migrates and merges. Without such a run nothing would,
# and production would keep the old apps on the new database.
main_sha=$(gh api "repos/$REPO/commits/main" --jq '.sha')
if [ "$main_sha" != "$SHA" ]; then
  state=$(newer_run_state "$main_sha")
  case "$state" in
    waiting | success)
      echo "::notice::main moved to ${main_sha:0:8} in the meantime. The run for that commit does the merge."
      exit 0
      ;;
    *)
      echo "::error::main moved to ${main_sha:0:8} in the meantime, and the run for that commit is: $state. The migrations are done, but nothing was merged. Start this workflow by hand on main."
      exit 1
      ;;
  esac
fi

ahead=$(gh api "repos/$REPO/compare/production...main" --jq '.ahead_by')
if [ "$ahead" = "0" ]; then
  echo "production already contains main, nothing to deploy"
  exit 0
fi

# By owner and branch: `gh pr list --head` only takes the name of a branch.
from="${REPO%%/*}:main"
pr=$(gh api "repos/$REPO/pulls?base=production&head=$from&state=open" --jq '.[0].number // empty')
if [ -z "$pr" ]; then
  url=$(gh pr create --repo "$REPO" --base production --head main \
    --title "Deploy: main → production" \
    --body "Automated deploy after the image builds and the production migrations passed on main (\`${SHA:0:8}\`).")
  pr=${url##*/}
fi

# Merge commit only: a squash would make production diverge from main. GitHub
# computes mergeability a moment after the PR opens, so an immediate merge can
# be refused once; retry briefly. --match-head-commit refuses the merge if main
# moved after the check.
for _ in 1 2 3 4 5; do
  if gh pr merge "$pr" --repo "$REPO" --merge --admin --match-head-commit "$SHA"; then
    echo "merged #$pr into production"
    exit 0
  fi
  sleep "${RETRY_SECONDS:-10}"
done
echo "::error::Could not merge #$pr into production. The migrations are done, so run this job again, or merge the PR from $from at ${SHA:0:8} by hand."
exit 1
