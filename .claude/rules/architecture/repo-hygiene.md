---
paths:
  - "apps/*/src/**"
  - "packages/*/src/**"
  - "docs/**"
  - ".github/**"
  - "package.json"
  - "biome.json*"
  - ".dependency-cruiser.*"
  - "knip.json*"
  - "lefthook.yml"
  - ".gitattributes"
---

# Repo hygiene

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

The rulebook only holds if machines check it. Every rule a tool can check should be checked by one, in CI.

## What CI checks today

| Checked on every PR that touches it | By |
|---|---|
| Types, tests, builds and duplicated code of the apps and packages, and lint of the three Next apps | `pr-check.yml` |
| Tests that read a file outside their own app or package, on every PR | `cross-folder-check.yml` |
| Migrations, RLS and SQL functions, generated types, the restore after a bad release | `db-check.yml` |
| Packages with a known serious problem | `package-audit.yml` |
| Secrets in the PR's commits (gitleaks) | `ci.yml` |
| Links in the docs, and links the PR changes | `docs-check.yml`, `link-check.yml` |
| A ticket number on a maintainer's PR (a reminder, it never fails) | `ticket-check.yml` |
| A second look at sign-in, tokens, payments, the database and releases (one comment, it never blocks) | `second-review.yml` |
| The database backup, the workflows and their scripts | `backup-check.yml`, `scripts-check.yml` |
| Rust, Android, the OBS plugin and the Cloud OBS image | `rust-check.yml`, `android-check.yml`, `obs-plugin-check.yml`, `obs-container-check.yml` |

Every week, with an issue on GitHub when it fails: the Cloud OBS image from scratch (`obs-image-weekly.yml`) and the start of the local test stack (`dev-stack-weekly.yml`).

Not checked by CI: Biome, dependency-cruiser and knip (not set up), and the pre-commit hook. The rules about those below say how it should be.

## Lint and structure checks

Today ESLint checks the three Next apps, and an error fails the PR; a warning doesn't. The tools below are not set up yet.

- **Biome** lints and formats every app and package (one root `biome.json`, no per-app configs). It checks at least:
  - no `process.env` outside `env.ts` and the allowed exceptions ([env.md](env.md))
  - `import type` for type-only imports ([types.md](types.md))
  - no unused variables or imports
  - no bare `TODO`/`FIXME` (see below)
- **dependency-cruiser** checks the import rules ([packages.md](packages.md), [web-apps.md](web-apps.md)):
  - no `../` imports that leave the current folder in apps
  - web app features never import other features
  - packages never import apps; no import cycles anywhere
  - nothing imports another workspace's internals (only `@repo/*` entry points in `exports`)
- **Fix the code, not the rule.** Disable a lint rule for one line only, with a comment saying why (`// eslint-disable-next-line <rule> -- <reason>`, later `// biome-ignore lint/...: <reason>`). Never turn a rule off repo-wide to make a PR pass.

## Dead code

- **knip** finds unused files, exports and dependencies. Once it is set up, it runs in CI and must not report anything new.
- **Delete, don't comment out.** Git has the history. No commented-out blocks, no `_old`, `-v2` or `.bak` files, no unused exports "for later".
- **Removing a feature removes all of it:** components, actions, routes, query functions, types, schemas, tests, env variables, dependencies, feature flags and docs.

## What lives in the repo

- **`docs/` holds lasting documentation only:** guides, brand and tone, runbooks. Plans, task prompts, research notes, audit results and one-off HTML go to Pogress, never the repo.
- **New files in `docs/` are git-ignored** (`/docs/` in `.gitignore`), so local notes there never get committed by accident; tracked docs stay tracked. A new lasting doc is added on purpose with `git add -f`, and only when it says nothing a public repo shouldn't (the auth walkthrough stays in Pogress, see [auth-and-security.md](auth-and-security.md)).
- **No scratch files anywhere in the tree:** `CLEANUP.md`, `ISSUES.md`, `notes.md`, test output, screenshots that no doc uses.
- **The repo root stays small:** config files (`bunfig.toml` included), `.env.example`, `README.md`, `CONTRIBUTING.md`, `ARCHITECTURE.md`, `CHANGELOG.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `LICENSE`, the Cargo files (`Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `rustfmt.toml`, `deny.toml`), and the `apps/`, `packages/`, `crates/`, `mobile/`, `plugins/`, `supabase/`, `infra/`, `tools/`, `scripts/` and `docs/` folders. New root files need a reason.

## TODOs

- **Every `TODO` or `FIXME` names a ticket:** `// TODO(SW-123): drop the legacy path after OIM #52 ships`. No ticket, no TODO: either do it now or create the ticket.
- When the ticket closes, its TODOs go too.

## File size

- **Split files over about 400 lines** by responsibility (a state machine's transitions, its timers, its reporting). Long files hide duplication and are hard to review.
- **CI checks it for TypeScript** in `apps/` and `packages/` (`pr-check.yml`, `.github/scripts/file-length.sh origin/staging`): a pull request may not add a file over 400 lines, take one over it, or make a longer one grow. To add to a long file, first move a part out.
- Rust and Kotlin have their own limits, checked by `scripts/dev/file-sizes.sh` ([rust.md](../native/rust.md), [kotlin.md](../native/kotlin.md)).
- Tests, test fixtures and generated files are exempt. A file that is one long list, such as a schema, says so in its first lines: `// file-length-ok: <reason>`.

## Generated files

- **Mark generated files in `.gitattributes`** with `linguist-generated=true` (for example `packages/supabase/src/types/supabase.ts`), so PR diffs collapse them.
- **Never hand-edit a generated file that CI generates again and compares:** `packages/supabase/src/types/supabase.ts` is the output of `bun run gen-types` and `supabase/current-functions.sql` of `bun run gen-functions`, nothing else ([database.md](database.md)). Any other generated file: no hand edit without a comment at the edit saying why, and regenerate it when possible.

## Pre-commit and CI

- **A fast pre-commit hook (lefthook, not set up yet)** runs format and lint on staged files, and the migration check when `supabase/` changed. It must stay under a few seconds; heavy checks belong in CI.
- **`ci.yml` runs on every PR** to `staging` or `main`. It works out which areas the PR touches (`.github/scripts/changed-areas.sh`) and calls the matching workflow: `pr-check.yml` for code (types, tests, lint, builds and duplicated code), `db-check.yml` for the database, `docs-check.yml` for the docs, `package-audit.yml` for packages with known problems, `obs-container-check.yml` for the cloud OBS image, `backup-check.yml` for the database backup script, `app-images-check.yml` for the shared Dockerfiles of the apps, `scripts-check.yml` for the workflows and the scripts in `.github/scripts` (shellcheck and their `*.test.sh`), `rust-check.yml`, `android-check.yml` and `obs-plugin-check.yml` for StreamWizard Live. `cross-folder-check.yml` runs whatever the PR touches. It also scans the PR's commits for secrets with gitleaks. A PR that fails a check doesn't merge.
- **`ci-ok` is the only status check to require in GitHub.** It always reports, and counts a check that didn't need to run as fine. Never require a workflow that has a `paths:` filter: when the filter skips it, the PR waits forever. A new check gets a job in `ci.yml` and a place in the `needs` list of `ci-ok`.
- **`ci.yml` is ready for GitHub's merge queue** (the `merge_group` event), which tests a PR once more, merged onto `staging` and the PRs before it. That finds what two green PRs break together, such as a migration with an older number than one that merges first. Whether the queue is on is a setting in GitHub, not in this repo.
  - An entry is compared with the commit it is merged onto (`QUEUE_BASE` in `ci.yml`), not with `staging`, which can be behind. A check that needs a base gets it as the input `base`: `github.base_ref` and `github.event.pull_request` are empty in the queue. `merge-queue.test.sh` checks that.
  - So each run only tests its own PR, and the queue has to ask for a green `ci-ok` on every PR in a group, not only on the last.
  - The queue has to merge with merge commits: `check-migrations.sh` finds the PR's own branch through the second parent, and fails an entry that has none.
- **`staging-check.yml` tests staging after every merge,** because two green PRs can still break each other: types, tests and lint, the tests that read other folders, and the database tests when the database changed, for everything since the last merge it passed on. A deploy never waits for it. When it is red, the newest merges don't fit together: fix that before you merge more.
- **`second-review.yml` lets Claude read a PR that touches a risky part.** The files that count as risky are in its `paths:` list: a new folder for sign-in, tokens or payments goes in there. It skips drafts, bots and forks, runs again on a push, and stops at $3 or 15 minutes. It is not a required check: red means the review didn't finish.
  - Claude only gets to read the checkout. Another job posts the comment. Nothing else of what it says ends up in the log.
  - The comment only describes what the PR itself brings in, on a line it touched (`second-review.sh`). When the PR is closed before the review is done, it only says how many points there are. Anything else is counted, not named, because everybody can read it. Ask for a review of the branch in your own Claude Code session for the rest.
  - Without its secret it does nothing and stays green.
- **`build-check-staging.yml` builds the images of the apps that changed** since its last green run, from the Dockerfiles of the apps themselves, which Dokploy uses for an app it still builds on production. `changed-apps.sh` decides which; "Re-run all jobs" builds every app. The builds here and in `deploy-prod.yml` only show that an app builds: they get made-up settings and no secrets.
- **Caches come from `staging`.** GitHub lets a PR read the caches of its base branch, not those of other PRs or of the merge queue, so `warm-caches.yml` runs the Rust and Android checks on `staging` when their dependencies change. A new slow check that downloads or compiles dependencies joins it.
- **A secret in a workflow comes from a GitHub environment**, never from the repository's own list, so only the branches of that environment can use it. Infisical fills those environments: add or change a secret there, not on GitHub, and never use the token of a person. A new workflow that needs one goes in the environment it belongs to:

  | Environment | Branches | Approval | Secrets |
  |---|---|---|---|
  | `production` | `main` | the owner | `RELEASE_APP_CLIENT_ID`, `RELEASE_APP_PRIVATE_KEY` and `BACKUP_*` ([going-back.md](../../../docs/going-back.md)), `SUPABASE_DB_URL` (Infisical puts them there, from the folder `/github` of prod) |
  | `app-images` | `staging` | no | `DEPLOY_HOOKS`, `SENTRY_AUTH_TOKEN`, the build settings of the web apps (Infisical puts them there, from the folder `/github/app-images`; [dokploy-deploy.md](../../../docs/dokploy-deploy.md#images-from-github)) |
  | `app-images-production` | `production` | no | The same names, with the values of production (from the folder `/github/app-images` of prod), and `GHCR_PUSH_TOKEN`: only this branch may push those images. Only used for the apps in the repository variable `PRODUCTION_IMAGES` |
  | `node-images` | `staging`, `production` | no | `GHCR_PUSH_TOKEN` |
  | `deploy-check` | `staging`, `production` | no | `PRODUCTION_HEALTH_URLS`, `STAGING_HEALTH_URLS` (both optional) |
  | `staging` | `staging` | no | `SUPABASE_DB_URL` (Infisical puts it there, from the folder `/github` of staging) |
  | `second-review` | `refs/pull/*/merge` (the PRs) | no | `ANTHROPIC_API_KEY`, a key of its own workspace with a monthly limit (Infisical puts it there, from the folder `/github/second-review` of staging) |

- **A gitleaks false positive** gets a `gitleaks:allow` comment on the line; a whole class of them goes in `.github/gitleaks.toml`. A real hit means the secret is already public: rotate it first, then clean up.
- **Ratchet, never loosen.** Checks that start with existing violations (dupes threshold, knip, dependency-cruiser) record a baseline. A PR may lower it, never raise it.

## Regular audits

- **The whole repo is audited against this rulebook once a month**, with the audit prompt in `~/streamwizard-audits/rulebook-audit-prompt.md`, scheduled as a recurring task. Findings become tickets in Pogress; rule fixes go into this folder.

**Current state:** `packages/eslint-config` is gone; the three Next apps lint with their own `eslint.config.mjs` (`eslint-config-next`), which `pr-check.yml` runs for the apps a PR affects. They have no errors; the warnings that are there don't fail it. The Bun services and packages have no linter. Biome replaces all of it. `.gitattributes` marks the generated database types. Setting up the missing tools is its own piece of work, with baselines for what's already there.
