---
paths:
  - "apps/web-streamwizard/src/**"
  - "apps/web-admin/src/**"
  - "apps/rest-api/src/**"
  - "packages/supabase/src/queries/subscriptions/**"
---

# Paid features and access

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

Access to features is driven by products and plans (`products`, plans and subscriptions in the database, admin grants in web-admin). Code asks "may this user use product X?", never "what is this user paying?".

## Products today

| Product id | Gates | Page gate | Action / service checks |
|-----------|-------|-----------|-------------------------|
| `cloud_obs` | Cloud OBS instances, the deck, the auto switcher, IRL ingest keys, StreamWizard Live | `requireProductAccess("cloud_obs")` on `/dashboard/irl/obs`, `/dashboard/irl/ingest`, `/deck`, `/obs-viewer` | `getCloudObsAccess()` / `canCreateIngestKeys()` in actions; in rest-api, `getUserActiveSubscriptionId()` behind `/users/:userId/cloud-obs-access`, `isActiveSubscriptionOfUser()` on instance create, the `/instances/unentitled` sweep, and `accountMayOpenSession()` / `accountMayKeepSessions()` for every live session (`modules/live-sessions/access.ts`) |
| `discord_bot` | The StreamWizard bot in a streamer's own Discord server (invite only: the plan has no price) | `checkProductAccess()` on `/dashboard/discord`, `requireDiscordServer()` on the pages of a server | `whyNotInstall()` when the bot is added, `discordServerAction()` in actions; per app in [Discord servers](./discord-servers.md) |
| `ingest_server` | nothing yet (seeded, unused) | | |

- **Don't scatter product id literals.** New code takes the id from one exported constant in `@repo/supabase/queries/subscriptions/subscriptions` (`CLOUD_OBS_PRODUCT`, `DISCORD_BOT_PRODUCT`; add another product's with its first use) instead of typing `"cloud_obs"` again.
- **The admin grants screen reads products and plans from the DB**, so a new product only needs a migration. Code that must react to a plan change (stopping containers on revoke) goes in `apps/web-admin/src/actions/users/subscriptions.ts`.

## Rules

- **One rule says whether a plan counts:** the status is `active`, `trialing` or `past_due`, and the period isn't over. It is written once in TypeScript (`queries/subscriptions/plan-rule.ts`: `planCounts()` for a row you have, `whereCounts()` and `whereMayStart()` for a query) and once in SQL (`public.plan_counts()`). Never compare a subscription's status or end date anywhere else. A change, such as a grace period, goes in both; `plan_rule.test.sql` and `plan-rule.test.ts` run them on the same rows. The two exceptions build on the SQL one and say why: `account_has_plan` (a Stripe subscription counts on its status before an inactive account is deleted) and `switch_off_workflows_over_limit` (waits 2 days).
- **Every feature that belongs to a product checks access on the server before doing the work.** Use the helper for the place you're in:
  - **web-streamwizard pages:** `requireProductAccess(productId)` (`src/lib/require-product-access.ts`). It redirects to `/dashboard/upgrade` when there is no access, and otherwise returns the `ProductAccess` (`canAccess`, `canInteract`, `status`, `plan`).
  - **web-streamwizard server actions:** the product's helper on `getProductAccess()` (`getCloudObsAccess()` in `src/lib/obs/cloud-obs-access.ts`, `canCreateIngestKeys()` in `src/lib/obs/ingest-access.ts`), and return `{ data: null, error }` when it says no. Never call `requireProductAccess()` in an action: it redirects instead of returning an error.
  - **rest-api and other service-role code (no user session):** `getUserActiveSubscriptionId()`, `isActiveSubscriptionOfUser()` or `usersWithActiveSubscription()` from `@repo/supabase/queries/subscriptions/subscriptions`.
  - Hiding a button is not a check.
- **The UI shows why.** No access: the page's `requireProductAccess()` sends the user to `/dashboard/upgrade?feature=<product>`. Read-only access (`past_due`, `canAccess` without `canInteract`): the page renders, shows `FeatureDisabledBanner` (`src/components/shared/feature-disabled-banner.tsx`) and passes `canInteract` down so start and create controls are disabled. Server actions return a short `error` sentence, never a raw error.
- **Check at every entry point.** If a feature can be reached from a server action, an API route and a node (Cloud OBS), each one checks. OBS nodes ask rest-api (`/users/:userId/cloud-obs-access`) before each start rather than trusting the browser. A table the browser role may write is an entry point too: the `obs_auto_switcher_configs_plan_check` trigger asks `get_product_access('cloud_obs')` for every write a signed-in user makes to their auto switcher config, and lets a release of a hold through without a plan.
- **Starting vs stopping:** `canInteract` (active, trialing, period not over) may start, create or change things. `past_due` (`canAccess` without `canInteract`) is read-only: it can still view, stop, delete and export, never start. One failed payment doesn't end a stream that is running: with `past_due` the ingest sessions go on, a sender that lost its connection may come back (`streamIsRunning()` in rest-api's `modules/live-sessions/running-stream.ts` says until when), and the node's plan sweep leaves Cloud OBS on while the user may be live from it. A stop or end button stays on without `canInteract`. In rest-api, `usersWithPlan()` answers whether something may go on, `usersWithActiveSubscription()` whether it may start. Once a plan is cancelled or has expired there is no access at all: pages redirect to `/dashboard/upgrade`, no node token is minted for any scope, and the node's plan sweep stops running instances. Data that lives only in our DB (ingest keys) can still be listed and deleted without a plan.
- **Limits come from the plan** (instance counts, storage quota, durations), read on the server at the moment of use, never cached in the browser. The number of Cloud OBS instances (`max_instances`) is held by the database too: the `obs_instances_plan_limit` trigger refuses one too many, rest-api answers that with a 409 (`isObsInstanceLimitError`), and the launch action checks first with `instanceLimitReached()` so the user gets a sentence.
- **New product or plan:** add it in the database and the admin grants UI, not as a hard-coded user list or flag in code.
- **Staff and admin access** to a feature goes through the same check with an admin grant, not a bypass in code.
