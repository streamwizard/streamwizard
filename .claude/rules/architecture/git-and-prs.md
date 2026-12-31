# Git, PRs and tickets

Part of the StreamWizard rulebook; this page has no `paths:` list, so Claude Code loads it in every session. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

## Branches

- **Branch off `staging`.** PRs always target `staging`; never `main` or `production`. Maintainers promote `staging` to `main`; `deploy-prod.yml` then builds the images, migrates the production database and merges `main` into `production`, which Dokploy deploys.
- **Name branches** `<type>/<ticket-key>-<short-slug>` when there is a ticket (`fix/sw-494-service-tokens`), `<type>/<slug>` when there isn't. Types: `feat`, `fix`, `chore`, `refactor`, `docs`, `perf`, `ci`. Security fixes use `fix/`. Agent-generated branch names (`claude/...`) are renamed before the PR.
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
- **Read the second review before you merge.** On a PR that touches sign-in, tokens, payments, the database or a release, Claude leaves one comment a few minutes after a push (`second-review.yml`, [repo-hygiene.md](repo-hygiene.md)). Check each point in the code; it can be wrong. An answer about security that says more than the PR does goes in the ticket.
- **This repo is public.** PR titles, descriptions, commits and code comments describe what changed, never an unfixed weakness, a way to bypass a check, a server address or an internal hostname. Put that detail in the ticket.
- **Keep PRs focused:** one ticket or one concern. A restructure or rename is its own PR, not mixed into a feature.

## Tickets

- **Tickets and internal pages live in Pogress**, the team's own tracker (MCP server `pogress`). It replaced Jira and Confluence on 2026-12-29 with the same keys; don't create or change anything in those two.
- **Pogress is for maintainers.** Outside contributors never need a ticket: they can link a GitHub issue. Pogress ignores PRs from forks, so a maintainer who wants to track a contributor's PR makes the ticket, puts the PR link in it and moves it by hand.
- All tickets live in the `SW` project, StreamWizard Live included (`crates/`, `mobile/`, `plugins/`). `SWIRL` is closed: a `SWIRL-123` in the code or docs is an old ticket. Security work goes under the Security epic, others under their feature epic.
- **Maintainers put the ticket key in the branch name and PR title** so they link. A PR that finishes more tickets names each of the others in the description with its own word: `closes SW-123, closes SW-124`. `ticket-check.yml` comments on a maintainer's PR without any key. No ticket for a PR: write "no ticket" in its description.
- **Only claim a ticket the PR finishes.** A key in the title, in the branch, or after `closes`, `fixes`, `resolves` or `ticket` in the description moves the ticket: a draft PR to In Progress, an open one to In Review, the merge to Done. A ticket with another open PR waits for that one. Half done, or only mentioned: name the key in the description without such a word; that links the PR and moves nothing.
- **Still needs a test, a setting or a choice from someone?** Move the ticket to "Needs you"; a merge leaves it there. Leave a comment with the PR link and anything left over (manual deploy step, follow-up ticket).
- Follow-ups found while working get their own ticket instead of growing the current PR.
