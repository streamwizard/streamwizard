# Git, PRs and Jira

Part of the StreamWizard rulebook; this page has no `paths:` list, so Claude Code loads it in every session. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

## Branches

- **Branch off `staging`.** PRs always target `staging`; never `main` or `production`. Maintainers promote `staging` to `main`; `deploy-prod.yml` then builds the images, migrates the production database and merges `main` into `production`, which Dokploy deploys.
- **Name branches** `<type>/<jira-key>-<short-slug>` when there is a ticket (`fix/sw-494-service-tokens`), `<type>/<slug>` when there isn't. Types: `feat`, `fix`, `chore`, `refactor`, `docs`, `perf`, `ci`. Security fixes use `fix/`. Agent-generated branch names (`claude/...`) are renamed before the PR.
- **Side fixes get their own worktree** off `staging` (`git worktree add ../sw-<slug> -b fix/<slug> origin/staging`), so they don't mix with the branch you're on. All worktrees share one local DB, so keep migration timestamps unique.

## Agent and editor config

- **Agent and editor config lives at the repo root only:** `.claude/CLAUDE.md` and `.claude/rules/` are committed; `.claude/settings.json`, `.claude/settings.local.json` and `.mcp.json` are personal and git-ignored. No `.claude/`, `.cursor/`, `.vscode/` or `.mcp.json` inside apps or packages, and no app-level settings files.
- **Start sessions from the repo root.** A session started inside an app writes its own `.claude/settings.local.json` there.
- **Rules for one app or folder** go in `.claude/rules/` with a `paths:` list, not in a `CLAUDE.md` inside that folder.
- **Exception: the Next.js agent files.** `next dev` writes `AGENTS.md` (and a `CLAUDE.md` that imports it) in each Next app when an agent runs it, and recreates them if they're deleted. Keep them committed and don't edit inside the `nextjs-agent-rules` markers.
- **Tool caches** (`.impeccable/`, `.turbo/`, `.next/`) stay git-ignored and are never committed.

## Commits

- **Commit only when asked.** Each commit needs its own go-ahead; don't push without one either.
- **Messages:** short imperative subject, optionally prefixed with the app or package (`Return generic errors from OBS instance CRUD`, `rest-api: return generic errors from OBS instance CRUD`); body explains why when it isn't obvious. One logical change per commit. `CONTRIBUTING.md` follows these rules; change both together.
- **Never commit** secrets, `.env` files, local scratch files, or changes you didn't make and weren't asked to include. Stage specific paths, not `git add -A`, on a dirty tree.

## Pull requests

- **Run the checks first:** types, tests, `bun run check:dupes`, the Rust, Android or OBS plugin commands in ARCHITECTURE.md when you touched those, and `.github/scripts/check-migrations.sh origin/staging` when the branch adds a migration. Fix problems before opening the PR; a warning in the description is not enough, PRs get merged fast.
- **Follow `.github/pull_request_template.md`.** Say what changed, why, how it was tested, and the deploy order when more than one service or repo is involved.
- **This repo is public.** PR titles, descriptions, commits and code comments describe what changed, never an unfixed weakness, a way to bypass a check, a server address or an internal hostname. Put that detail in Jira.
- **Keep PRs focused:** one ticket or one concern. A restructure or rename is its own PR, not mixed into a feature.

## Jira

- **Jira is for maintainers.** Outside contributors never need a ticket: they can link a GitHub issue. A maintainer who wants to track a contributor's PR makes the ticket and adds its key to the PR title before merging.
- All tickets live in the `SW` project, StreamWizard Live included (`crates/`, `mobile/`, `plugins/`). `SWIRL` is closed: a `SWIRL-123` in the code or docs is an old ticket. Security work goes under the Security epic, others under their feature epic.
- **Maintainers put the Jira key in the branch name and PR title** so they link. Jira reads the description too, so a PR with many tickets can list the rest there. `ticket-check.yml` comments on a maintainer's PR without any key. No ticket for a PR: write "no ticket" in its description.
- **Only write the key of a ticket the PR finishes.** The merge moves every ticket named in the title, branch or description to Done. Half done, or only mentioned: write "ticket 123", without the `SW-`.
- **The merge moves the ticket to Done.** Still needs a test, a setting or a choice from someone: move it to "Needs you" after the merge. Leave a comment with the PR link and anything left over (manual deploy step, follow-up ticket).
- Follow-ups found while working get their own ticket instead of growing the current PR.
