---
paths:
  - "**/package.json"
  - "bun.lock"
  - "bunfig.toml"
  - ".github/dependabot.yml"
  - ".github/workflows/**"
  - "apps/*/Dockerfile"
  - "infra/docker/*.Dockerfile"
---

# Adding and updating dependencies

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

- **Check before adding.** Look for a workspace package (`@repo/*`) or a dependency the repo already uses. One library per job: no second HTTP client, date library, schema validator (Zod), state store (zustand) or data-fetching hook (SWR).
- **Prefer the platform.** `fetch`, `crypto`, `URL`, `Intl` and Bun built-ins before a package.
- **Add it to the workspace that uses it** (`cd apps/<app> && bun add <pkg>`), not to the root. Root `devDependencies` are only for repo-wide tools (turbo, prettier, typescript).
- **Workspace packages** are `"@repo/<name>": "workspace:*"` in the user's `package.json`.
- **Commit `bun.lock` with every dependency change.** CI (`pr-check.yml`, `docs-check.yml`) and every Dockerfile run `bun install --frozen-lockfile`, so a PR whose lockfile doesn't match fails before merge.
- **Vet a new package:** maintained, widely used, a license compatible with MIT, no install scripts you didn't expect, and a real reason to exist in our code. Check the name for typos before installing.
- **Install scripts only run for `trustedDependencies`.** Add a package there only when it needs its install script (native builds like `sharp`), and say why in the PR.
- **New versions wait 3 days.** `bunfig.toml` makes Bun skip releases younger than that. For an urgent security fix, add the package to `minimumReleaseAgeExcludes` and take it out again afterwards.
- **No known serious vulnerabilities.** `package-audit.yml` runs `bun audit` on every PR that changes packages and every Monday. Fix a failure by updating the package, or the package that pulls it in. Ignore an advisory only when it can't reach a running app and no fix exists, with the reason in the workflow.
- **Pin versions** of CLI tools run through `bunx`. GitHub Actions are pinned by full commit SHA with the version in a comment (`uses: owner/action@<sha> # vX.Y.Z`), never by a tag like `@v7`.
- **One Bun version:** `packageManager` in the root `package.json`, `bun-version` in the workflows and the `oven/bun` tag in each Dockerfile move together, so CI tests on the Bun that runs. `.github/scripts/check-app-images.sh` fails when one differs. Next.js 16.3 doesn't load on Bun 1.3, so don't go back below 1.4.
- **The app Dockerfiles are copies of two:** `infra/docker/service.Dockerfile` for the six services, `infra/docker/web.Dockerfile` for the three web apps. The images from GitHub (`app-images.yml`) come from the shared files. On production, Dokploy builds from the copies until an app changes over, one by one ([docs/dokploy-deploy.md](../../../docs/dokploy-deploy.md#changing-over-on-production)); after that the copies go. Until then, make a change in the shared file and in each of its copies; the same script fails when one makes another image.
- **A `@repo/*` package that an app or package starts or stops using** changes when Dokploy has to build the app again. Run `.github/scripts/app-paths.sh --watch > infra/dokploy/watch-paths.txt` in the same PR (`app-paths.test.sh` fails without it), and change the line in Dokploy after the merge for an app that Dokploy still builds ([docs/dokploy-deploy.md](../../../docs/dokploy-deploy.md)).
- **Root `overrides`** are for two things only: a security fix (the version that fixes it) and pinning a library that must be a single copy across workspaces (next, `@sentry/*`). Say which in the PR. Remove an override once nothing needs it.
- **Updates are done by hand.** Dependabot version-update PRs are paused (`open-pull-requests-limit: 0`); only security updates open PRs. Update in a PR of its own, one per major version, after reading the changelog, and run types and tests in every app that uses the package. Every app with a Dockerfile is listed under the `docker` ecosystem in `.github/dependabot.yml`.
- **Removing code** removes the dependencies only it used.
