---
paths:
  - "supabase/migrations/**"
  - "supabase/tests/**"
  - "supabase/seed.sql"
---

# Writing database migrations

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); how migrations are applied and checked in CI is in [database.md](database.md).

The CI check catches ordering problems, not insecure SQL. These rules cover the SQL itself.

## Tables

- **Every new table enables RLS** in the same migration that creates it (`alter table ... enable row level security`). No exceptions.
- **Every new table gets a place in "Download my data"** (`packages/supabase/src/queries/users/data-export-tables.ts`): exported, left out with the reason, or holding nothing about users. Judge it by what the rows say, not by a `user_id` column; a row that points at a user's row is theirs too. `data-export.test.ts` fails until you choose.
- **Write the policies with the table.** Owner access compares `user_id` to `(select auth.uid())` (the `select` wrapper lets Postgres cache it per statement). Admin access uses the existing helpers (`is_strong_admin()`), never a hand-written role check.
- **Ownership without a `user_id`:** tables keyed by a Twitch channel compare the column with the caller's channel, `broadcaster_id = (select public.jwt_broadcaster_id())`. The `select` wrapper runs the lookup once per statement and lets the column's index be used; never call a function with the column as its argument (`user_owns_channel(broadcaster_id)`), which runs for every row. Child rows (overlay items, groups, widget instances) check the parent: `EXISTS (SELECT 1 FROM public.overlay_scenes s WHERE s.id = <table>.scene_id AND s.user_id = (SELECT auth.uid()))`, in both `USING` and `WITH CHECK`, so a row can't be moved under someone else's parent.
- **Policies name their role** (`to authenticated`), never the implicit `public`.
- **Service-role-only tables** (keys, secrets, node credentials, queues) get RLS on, no policies and no grant to `anon` or `authenticated`. Say so in a comment.
- **State every grant.** A new `public` table gives `anon` and `authenticated` nothing; the service role gets everything. New sequences give them nothing either: an identity column needs no sequence grant for the role that inserts; a plain `serial` column would, which is one more reason to use identity. In the migration that creates the table, grant `authenticated` only what the app does with a user's session (`grant select` for read-only data; column-level `grant select (...)` / `grant update (...)` when a table mixes public and private columns). Only the `cms_*` tables are readable signed out, so a table the signed-out site must read needs its own grant to `anon`. A new function, in any schema, gives `EXECUTE` to its owner only, plus the service role in `public`. Grant it by name to every other role that calls it: `authenticated` (or `anon`) for an RPC the browser calls and for a function that a policy, check constraint, column default or generated column runs on a table that role reads or writes; `supabase_auth_admin` for an Auth hook. Trigger functions and functions called only from a `security definer` function need no grant.
- **Grants and policies cover the same actions.** Grant `authenticated` an action only with a policy for it, and write a policy only for an action that is granted (`for select`, not `for all`, on a table users only read). A migration that takes a grant away drops or narrows the policy too. `browser_grants_match_policies.test.sql` checks every table and names the table and action that differ.
- **Keys, types and defaults:** entity tables use `uuid` primary keys (`default gen_random_uuid()`). Exceptions on purpose: append-only logs and queues use `bigint generated always as identity`; join tables use a composite primary key of their two FKs; one-row-per-owner tables use the owner column (`user_id`, `guild_id`, `broadcaster_id`) as the key; rows keyed by an external id (Discord snowflake, Twitch id) use that `text` id. `timestamptz` with `default now()`, `text` plus a `check` constraint instead of new enums, `not null` unless null means something.
- **Columns a user fills get a size limit** in a `check`, at or above what the app's schema accepts, so the database never refuses a save the app lets through: text with `char_length`, JSON with `octet_length(col::text)` (never `pg_column_size`, which is the size after compression). On a table that already has rows, add it `NOT VALID`. A list a signed-in user can add to directly gets a row cap with the `enforce_owner_row_cap('<owner column>', '<cap>')` trigger: `before insert`, plus `or update of <owner column>` when a row can move to another owner. A table without an `id` column names its other key column as a third argument.
- **Foreign keys** say what happens on delete (`on delete cascade` or `set null`) and get an index that starts with the column; for a nullable column it can be partial (`where <column> is not null`). `foreign_key_indexes.test.sql` fails for a foreign key in `public` without one.
- **Indexes on existing tables** are built and dropped `concurrently`, one statement per migration file: the CLI sends a file as one pipeline, and `concurrently` can't run in one.
- **Names:** `snake_case`, plural table names, `<table>_<column>_idx` / `_key` / `_check` for constraints and indexes.
- **Views** in `public` (or any schema PostgREST exposes) are created `with (security_invoker = true)` so RLS applies. Owner-rights views live only in the non-exposed `analytics` schema, are created `with (security_invoker = false, security_barrier = true)` (the barrier makes a view apply its own filter, such as the opt-out list, before anything in the query that reads it; `create or replace view` replaces the options, so list both every time), list safe columns explicitly (no tokens, secrets, IPs or free text), and are readable only by `analytics_reader`.
- **Realtime:** add a table to `supabase_realtime` only in a migration that also has a `SELECT` policy for the role that subscribes (`is_strong_admin()` for admin views). Realtime sends only the rows that policy allows. Leave tables no browser needs out of the publication, with a comment saying why.
- **Private Realtime channels** get their policies on `realtime.messages` in a migration, `to authenticated`, for the channel's topics, and per `extension` (`presence`, `broadcast`). Joining needs `select` on `broadcast` too, also for a channel with only presence. That table belongs to Supabase: on hosted projects `postgres` may only create, change and drop policies there, so no `alter table` (RLS is on already) and no `comment on policy`, which do work on the local stack. Example: `20261230160000_cms_post_presence.sql`.

## Functions and triggers

- **A function that must not be able to do more than its job** (it handles input from outside) can be `security definer` and owned by a `nologin` role with only the grants and policies it needs. Example: `cms_agent` in `20261228190000_cms_agent_drafts.sql`. Create the role `if not exists`, since roles belong to the whole server, and test what the role is refused. Give the role column grants and policies for exactly what the function reads and adds, and let the function check `current_user` first, so it never runs with another owner's rights (`20270210120000_cms_agent_role_scope.sql`).
- **`security definer` only when needed**, and then always `set search_path = ''` with every object schema-qualified (`public.users`). Grant `execute` only to the roles that call it; when redefining an older function, also `revoke execute ... from public, anon, authenticated`, which it may still hold.
- **Prefer `security invoker`** (the default) so RLS still applies.
- **A `plpgsql` function whose best plan depends on its arguments** (optional filters like `p_x is null or x = p_x`, or a wide and a narrow case in one query) gets `set plan_cache_mode = force_custom_plan`. Otherwise Postgres may keep one plan for every call, and that plan can't use the index of a filter that may be absent. Example: `20270222100100_random_overlay_clip_reads_own_clips.sql`.
- **Redefining a function:** start from its latest body in the newest migration that defines it, not from memory or an old branch.
- **Triggers** for `updated_at` and derived columns, not app code that has to remember. Every table with `updated_at` gets `CREATE OR REPLACE TRIGGER <table>_updated_at BEFORE UPDATE ON public.<table> FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();` in the migration that adds the column. Don't write a new `updated_at` function.
- **Cron jobs** (`pg_cron`) are created and removed in migrations. Always pass a job name (`cron.schedule('purge-x', '17 3 * * *', $$ SELECT public.purge_x(); $$)`); a named schedule replaces the existing job, so it is safe to re-run. The job calls a `security definer` function that `public`, `anon` and `authenticated` cannot execute. To retire a job, unschedule it guarded by `IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = '...')`. How each run went is in `cron.job_run_details`, for 14 days.

## Changing existing schema

- **Never edit an applied migration.** Add a new one.
- **Changing a table the apps use** (`alter table`, policies, triggers) waits for a lock, and everything after it waits too. Start with `set lock_timeout = '10s';`, so the migration fails instead of holding up the site, and end with `reset lock_timeout;`, so nothing after it runs with that limit.
- **Destructive changes in two steps:** stop using the column/table in code and ship that first; drop it in a later migration.
- **Backfills** that touch many rows run in batches or as a one-off job, not inside a schema migration that locks the table.
- **Keep it idempotent where cheap** (`if not exists`, `drop ... if exists`), so a partial local run can be re-applied.

## Tests

- **New policies, security-definer functions and triggers get a pgTAP test** in `supabase/tests/database/<topic>.test.sql`.
- Test as each role that matters: an owner, another user, `anon`, and the service role. Assert both what is allowed and what is refused.
- A `pg_temp` helper function that the test calls after `set local role` needs a grant like any other new function: `grant execute on all functions in schema pg_temp to authenticated, service_role;` after the helpers are defined.
- Run them locally with `bun run test:db` (local DB only); CI runs them on every PR that touches `supabase/`.

## After writing one

- Apply locally (`supabase migration up --local`), then run `bun run gen-types` at the repo root and commit `packages/supabase/src/types/supabase.ts` as generated. `db-check` compares it ([database.md](database.md)). A migration that changes a function starts from its body in `supabase/current-functions.sql`; run `bun run gen-functions` too and commit that file.
- Add or update the query functions in `packages/supabase/src/queries/` in the same PR.
