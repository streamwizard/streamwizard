---
paths:
  - "packages/supabase/**"
  - "supabase/**"
  - ".github/workflows/*db*.yml"
  - ".github/workflows/deploy-*.yml"
  - ".github/scripts/check-migrations.sh"
  - ".github/scripts/release-*.sh"
  - "infra/supabase-backup/release/**"
---

# Database (Supabase)

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); this page has the detail.

Environment variables are in [env.md](env.md).

## Which client

| Where | Client | Import |
|-------|--------|--------|
| Server components, server actions, route handlers acting as the signed-in user (RLS applies) | `createClient()` | `@repo/supabase/next/server` |
| Route handlers that must set cookies on a response | `createRouteHandlerClient(req, res)` | `@repo/supabase/next/server` |
| Client components | `supabase` / `createBrowserClient()` | `@repo/supabase/next/client` |
| Next.js server code with no user session (overlay playback, admin ops) | `supabaseAdmin` (service role) | `@repo/supabase/next/admin` |
| A fresh, non-singleton service-role client in Next server code, including public pages that show user data (the clip showcase): `anon` has no access to those tables | `createAdminClient()` | `@repo/supabase/next/admin` |
| Server code outside a request (Next `unstable_cache` callbacks) that should see only anon RLS | `createAnonClient()` | `@repo/supabase/anon` |
| `proxy.ts` session refresh | `updateSession` / `refreshSession` | `@repo/supabase/next/proxy` |
| Bun/Hono routes acting as the signed-in user (cookie or bearer session, RLS applies) | `createRequestClient({ cookieHeader, authorizationHeader, setCookie })` | `@repo/supabase/request-client` |
| Bun services (rest-api, bots, workers, ws-server) | `supabase` (service role) | `@repo/supabase` |

**Every client gets `limitedFetch`** (`src/lib/limited-fetch.ts`) as its `global.fetch`: a call to Supabase that gets no answer ends after 30 seconds with a `TimeoutError` in `error`, and is not repeated, because a write may have happened. Files (`/storage/v1/`) and Realtime sockets have no limit. A new client factory passes it too and gets a line in `limited-fetch.test.ts`. A read that needs less uses `.abortSignal(AbortSignal.timeout(ms))`.

Prefer the user-scoped client. Use a service-role client when there is no user, or, in a signed-in action or page, only **after** `getAuthContext()` / `tryAuthContext()` has authenticated the user and only for tables or RPCs whose RLS deliberately gives users no access (node and ingest keys, asset quota, Discord settings, making a ready-made workflow). Every such query takes `user.id` and filters on it (`selectIngestKeyForUser(admin, id, user.id)`), so it can only touch the caller's rows. Never import a service-role client into a `"use client"` file.

Shared packages other than `@repo/supabase` take a `SupabaseClient<Database>` argument. Legacy: twitch-api, twitch-assets, logger, alerting (`engine.ts`) and obs-command still import the root `supabase` singleton.

## Query modules

- One file per domain in `packages/supabase/src/queries/`. Related files share a domain folder named without the prefix (`queries/discord/voice.ts`, `queries/tickets/config.ts`, `queries/obs-nodes/instances.ts`), and the domain's main file is named after the folder (`queries/tickets/tickets.ts`). Every module sits in a domain folder, none at the `queries/` root; group by the data it reads, not by the feature that shows it (`stream/credits.ts` feeds the credits widget). A folder holds at most about 15 files. No barrel files. Internal helpers (`with-metrics.ts`, `clip-folder-utils.ts`, `fetch-all-pages.ts`) live in `packages/supabase/src/lib/`, never in `queries/`, because everything in `queries/` is public.
- **Cross-domain checks have one home.** Roles and the admin check (`isUserAdmin`, `grantAdminRole`) live in `queries/auth/roles.ts`; don't put them in a feature's module or query `user_roles` from an app. Whose channel a Twitch event is for is `resolveBroadcasterUserId` (`queries/users/broadcaster-user.ts`): cached, null for a channel without an account, and it throws when the read fails.
- **A query throws when it fails, and answers `null` (or `false`, `[]`, `0`) only when there is nothing there.** Destructure `error` with `data` and write `if (error) throw error;`; read one optional row with `.maybeSingle()`, because `.single()` calls "no row" an error too. The caller decides what a failure means:
  - a page that is about the data lets it throw, and `error.tsx` takes over; a layout every page uses, or a small part of a page, catches and reports it and leaves the part out or says it didn't load (web-streamwizard: `orNull` in `lib/or-null.ts`, `SectionFailed` in `components/stream/section-failed.tsx`);
  - a server action refuses with a text that says the check failed, not that there is no plan or no row (`planRefusal` in web-streamwizard's `lib/plan-refusal.ts`); a failed read never lets someone through;
  - a rest-api route lets it throw to the error handler (a 500 the node or Twitch tries again on), never a 404, a 403 or `false`.

  A query with this contract goes in the table of `src/lib/failed-reads.test.ts`, which lets each of its requests fail and expects a throw. Older functions that return `{ data, error }` as they got it are fine to use (check `error`); turn one into this form when you change it.
- Functions take the client as the first argument (`SupabaseClient<Database>`), so callers choose RLS or service role.
- Query modules import only types and `@supabase/supabase-js` types, never a client instance, so client components can import their pure helpers and constants (`formatTicketNumber`).
- `exports` publishes the whole folder with one pattern, `"./queries/*": "./src/queries/*.ts"`, so a new module needs no `package.json` change; import it by its path, `@repo/supabase/queries/<domain>/<name>`.
- Legacy: `queries/twitch/tokens.ts` (the Twitch token helpers; the ones a token refresh uses already take a client) and `queries/users/feedback.ts` use the root service-role `supabase` singleton instead of taking a client.

## Realtime and types

- **Realtime subscriptions are the one database call allowed outside `queries/`:** open them in a `"use client"` hook with `createBrowserClient()` from `@repo/supabase/next/client` (RLS applies), and remove the channel on unmount. When Realtime is the right tool at all is in [performance.md](performance.md).
- **A channel that carries messages between browsers** (presence, broadcast) is private: `config: { private: true }`, with policies on `realtime.messages` for its topics only ([database-migrations.md](database-migrations.md)). Send an account id, never a name or an email address, and look the name up on the server; parse what comes in with Zod. Call `realtime.setAuth()` without a token, so a renewed session reaches the channel. Keep who is there from the `join` and `leave` events, not from `presenceState()`: in realtime-js 2.105 that keeps entries that are gone (`open-tabs.ts`). `lib/cms/presence/` in web-admin (who else has a post open) is the example.
- **Import `Database` and `Json` with `import type`.** In client components, import them from `@repo/supabase/types/supabase`, never from the root `@repo/supabase` entry, which holds the service-role client.

## Migrations and types

- Migrations live in `supabase/migrations/`. Use a timestamp newer than the latest one on `staging`, and unique, because every worktree shares one local DB. While the newest migration on `staging` is dated ahead of today, `supabase migration new` picks a name that sorts before it: rename the file to a later timestamp.
- **Locally:** apply with `supabase migration up --local`. Ask before `supabase db reset --local`.
- **Staging and production are migrated by CI, never by hand.** Merging to `staging` runs `.github/workflows/deploy-staging-db.yml`; merging to `main` runs `deploy-prod.yml`, which does everything for that one commit in a fixed order: build the images, migrate (dry run, then a backup, behind the `production` environment), merge into `production`. A red step stops the ones after it. Both run on every push to their branch and change nothing when no migration is pending. On staging, `app-images.yml` deploys an app only when the migrations of the same commit are green ([dokploy-deploy.md](../../../docs/dokploy-deploy.md#staging-waits-for-its-migrations)). On production nothing has to wait: the branch only gets a commit after its migrations. `deploy-prod.yml` refuses to run from any branch but `main`, and stops when `production` was rolled back and `main` doesn't know. Going back, apps and database, is in [docs/going-back.md](../../../docs/going-back.md). Never run `supabase db push` against a remote project, and don't tell the user to.
- **Out-of-order migrations:** both workflows refuse a migration older than the remote's latest one. If that is intended (branches merged out of timestamp order), re-run the workflow manually with `include_all` on.
- **Database hotfixes** (a migration production needs before the next release; maintainers only) go to `main` first and to `staging` after that, as the same file. One number has to fit both branches: newer than the newest migration on `main`, older than the oldest one `staging` still has to release. In practice that is `main`'s newest number plus a minute, not today's date. `check-migrations.sh` checks it and names the range.
  1. Branch off `main`, add the migration, open the PR to `main`. Production runs it with the merge.
  2. Put the same file on a branch off `staging` and open that PR once `main` has it; before that, the check refuses the number. After the merge, run `deploy-staging-db.yml` by hand with `include_all` on: staging already ran newer migrations. When that run is green, start the failed jobs of App Images again, if there are any: they waited for it.
  3. The SQL has to end up the same in both orders: on staging it runs after the waiting migrations, on production before them. If it redefines a function staging has a newer body of, the staging PR also adds a migration with that newer body.
- **Every PR to `staging` or `main` that touches `supabase/` or the generated types runs `.github/workflows/db-check.yml`** (called by `ci.yml`) before merge, with no secrets and no remote database:
  - *Migration order & conflicts* (`.github/scripts/check-migrations.sh`): new migrations must be newer than the base branch's latest, be named `<14-digit timestamp>_<snake_case>.sql` with a unique timestamp that is a real date and time (one old file is named in the script as the exception), and never edit, rename or delete an existing migration. A `CREATE FUNCTION` for a function the base branch redefined after you branched fails too: rebase and start from the latest body.
  - *Apply migrations & DB tests*: a throwaway Postgres runs every migration from scratch plus `seed.sql`, then `supabase test db` (`supabase/tests/`). After that it generates the types from that database and fails when `packages/supabase/src/types/supabase.ts` differs. Last it practises the restore after a bad release (`infra/supabase-backup/release/drill.test.sh`) and runs the database tests on the result. A migration that adds a schema, or something that hangs on a platform table, can need a line in `restore.sql.sh`; the drill says so.
  - *Migration order & conflicts* also compares the widget programs with their source files (`packages/schemas/scripts/widget-programs.ts check`).
  - Run the first check yourself before opening the PR: `git fetch origin && .github/scripts/check-migrations.sh origin/staging`. Fix what it finds first; don't open the PR with a warning in the description.
- **To check a migration landed,** look at the workflow run (`gh run list --workflow deploy-staging-db.yml`) rather than asking anyone to migrate.
- The body a function has now is in `supabase/current-functions.sql`, sorted by name: read it there, not in the migrations, where an older body looks just as current. `bun run gen-functions` at the repo root writes it from the local database. Commit it in the same PR as a migration that changes a function: `db-check` compares it, and without a local database the right file is the `sql-functions` artifact of the failed run. After a merge conflict in it, generate it again.
- Types: `bun run gen-types` **at the repo root** regenerates `packages/supabase/src/types/supabase.ts` from the **local** DB (`--local`). Run it after `supabase migration up --local` and commit the output as it is, in the same PR as the migration: `db-check` compares the file with what a fresh database gives, so it holds no hand edits and no comments. Without a local database, push the migration and commit the file from the `supabase-types` artifact of the failed `db-check` run. What the generator can't know (it marks every column a table function returns as set) goes in the query module that makes the call, with `overrideTypes` (`queries/reader-comments/admin.ts`), never in the generated file.
