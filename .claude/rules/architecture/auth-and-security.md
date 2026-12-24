---
paths:
  - "apps/*/src/proxy.ts"
  - "apps/web-streamwizard/src/lib/auth.ts"
  - "apps/web-streamwizard/src/app/*/auth/callback/**"
  - "apps/web-streamwizard/src/lib/obs/node-token.ts"
  - "apps/web-streamwizard/src/lib/cms/cms-revalidate.ts"
  - "apps/web-streamwizard/src/lib/cms/editor-channel.ts"
  - "apps/web-admin/src/hooks/use-preview-sync.ts"
  - "apps/web-admin/src/lib/cms/presence/**"
  - "apps/web-admin/src/components/content/editor/preview/use-preview-places.ts"
  - "packages/schemas/src/cms-preview-messages.ts"
  - "apps/web-streamwizard/src/actions/obs/*.ts"
  - "apps/web-admin/src/lib/auth/admin-session.ts"
  - "apps/web-admin/src/lib/auth/assert-admin.ts"
  - "apps/web-admin/src/lib/auth/admin-context.ts"
  - "apps/web-admin/src/actions/nodes/*.ts"
  - "apps/web-admin/src/lib/internal-auth-header.ts"
  - "apps/web-overlay/src/lib/widget-api.ts"
  - "apps/web-overlay/src/lib/overlay-item-auth.ts"
  - "apps/rest-api/src/middleware/**"
  - "apps/rest-api/src/routes/**"
  - "apps/rest-api/src/lib/secret-compare.ts"
  - "apps/rest-api/src/modules/auto-switcher/**"
  - "apps/rest-api/src/modules/obs-nodes/**"
  - "apps/rest-api/src/modules/obs-plugin/**"
  - "apps/rest-api/src/modules/ingest-nodes/**"
  - "apps/ws-server/src/**"
  - "apps/discord-bot/src/http/**"
  - "packages/service-token/**"
  - "packages/node-token/**"
  - "packages/supabase/src/auth/**"
  - "packages/supabase/src/crypto.ts"
---

# Auth and security

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); this page has the detail.

Every caller proves who it is with its own credential, scoped to what it may do. A user's Supabase session never leaves our own apps: nodes and services get their own short-lived tokens or per-node keys instead.

## Who proves what

| Caller → callee | Credential | Checked in |
|-----------------|------------|-----------|
| Streamer browser → web-streamwizard | Supabase session cookie (Twitch sign-in) | `src/proxy.ts` + `(protected)` layout; every server action starts with `tryAuthContext()` (or `getAuthContext()`, `getAuthContextOrRedirect()`) from `lib/auth.ts` and takes user and broadcaster ids only from it, never from its arguments; RLS in Postgres is the second line, not the only one |
| Admin browser → web-admin | Supabase session + verified TOTP (`aal2`), code entered in the last 12 hours + admin role | `src/proxy.ts` (deny by default), `requireAdminSession()` in layouts, the `lib/auth/admin-context.ts` helpers (built on `assertAdmin()`, `lib/auth/assert-admin.ts`) in every action, `getAdminSession()` in every route handler, SQL `is_strong_admin()` |
| Admin browser → Supabase Realtime, a post's private channel (`cms-post:<id>`) | the admin's Supabase JWT | the policies on `realtime.messages`, which ask `is_strong_admin()`: read, and send presence, nothing else. It is for showing who is there, never for deciding what someone may do |
| web-streamwizard server action → rest-api `/api/clips/*` | the signed-in user's Supabase JWT, forwarded by the server | `supabaseMiddleware()` / `supabaseAuth()` |
| OBS browser source / native app → ws-server (`subscriber`) | the scene's `subscriber_token` (resettable), or a dashboard JWT; in `?token=` from browser sources, in `Authorization: Bearer` from native apps (preferred, keeps it out of URLs) | `modules/connections/upgrade.ts`. A key reset closes live sockets right away, signing out within a minute (`modules/revoke`). An overlay's token gets only the events its saved widgets use (`@repo/schemas/widgets/overlay-events`); a JWT gets everything in its user's room |
| OBS browser source → web-overlay page (`/<slug>`) | the scene's current slug (resettable), only while the scene is active. The database draws the 16-character random suffix of every slug an owner's insert creates, so a slug that was reset or deleted is not handed out again; only the service role sets a slug as given (the URL reset) | `lib/overlay-loader.ts`; trigger `overlay_scenes_check_new_slug` |
| OBS browser source → web-overlay `/api/*` | the scene's `subscriber_token` in `Authorization: Bearer` | `lib/widget-api.ts` + `getOverlaySceneBySubscriberToken` |
| Custom widget script (sandboxed iframe, overlay page or editor) → web-overlay `/api/widgets/*`, `/api/twitch/*` | a widget token in `Authorization: Bearer`: an HMAC the embedding page derives from the scene's `subscriber_token` for that one placed item (`@repo/schemas/widgets/session-token`). It reaches that item's state and the channel's widget API, nothing else, and stops working when the scene token is reset. The scene token itself is never posted into a widget's iframe, and the frame's base address is the origin, without the overlay's slug | `resolveWidgetApiToken` in `lib/widget-api.ts`; the overlay's server actions (`lib/overlay-item-auth.ts`) and ws-server take the scene token only |
| Our services → ws-server (`bot`, `consumer`, `/internal/*`) | 60-second Ed25519 service token, one scope per token, audience `ws-server` | `@repo/service-token` (`createServiceAuth`); ws-server holds only public keys (`WS_SERVICE_JWKS`) and checks `SERVICE_POLICY`. On staging and production every service token names its environment (`env`), and a receiver refuses one that names another |
| Node install script → rest-api `/api/{obs,ingest}-nodes/claim` | one-time claim token (32 random bytes, only its SHA-256 stored, expires) | `modules/*/claim.ts`, atomic `consume*ClaimToken` |
| Ingest / OBS node → rest-api | per-node API key from the one-time claim; only its SHA-256 hash is stored. The key counts only while its node is `linked`, and each rest-api process looks it up again after a minute (`createNodeKeyCache`). An admin revokes or replaces it in web-admin, see *Node keys* | `middleware/node-key-auth.ts` (shared), wrapped by `middleware/ingest-node-auth.ts` and `middleware/obs-node-auth.ts` |
| Ingest node → ws-server (`ingest-node`) | 60-second service token rest-api signs before each dial, node id in the token | ws-server upgrade, which also asks whether the node is still `linked` |
| Admin browser → ws-server (`monitor`) | 60-second service token (scope `monitor`) that web-admin signs in `mintMonitorTokenAction` after `requireAdmin()`, minted before each dial; sent as `?token=` because browsers can't set WebSocket headers | `modules/connections/upgrade.ts`, `SERVICE_POLICY` (web-admin only) |
| Browser or web-admin → OBS node | 60-second node token: one node, one scope, one instance | minted by a server action after ownership + plan checks, only with a scope from `BROWSER_NODE_SCOPES`; the node verifies with the public JWKS from `GET /api/obs-nodes/me`. One Ed25519 key per signer (web-admin, web-streamwizard, rest-api) per environment; each public key names its signer in `svc`, and `verifyNodeToken` accepts from it only what that signer may sign (`packages/node-token/src/policy.ts`) |
| rest-api or web-streamwizard → OBS node (account deletion) | 60-second node token, scope `instances:delete`, signed with the app's own key | `destroyInstancesOnNodes` (`@repo/node-token/teardown`); the node verifies it the same way |
| rest-api → OBS node (Cloud OBS in the StreamWizard Live app) | 60-second node token, scope `instances:control` to start the user's instance and `obs:command` to get a ticket for the phone's socket to its OBS (`POST /obs/instances/:id/ws-ticket`), signed with rest-api's own key | only rest-api signs `obs:command`; the node verifies it the same way, for the token's own instance and only when the user owns it. The node's `/obs/instances/:id/command` route refuses every node token |
| StreamWizard Live phone app → OBS node `/obs/instances/:id/ws` | the ticket rest-api got for it: single use, valid for 30 seconds, for one instance and only this socket. The phone never gets a node token or the OBS password | `services/auth/ws-tickets.ts`. The node logs in to OBS itself and passes only the requests in its own list, `TOKEN_ALLOWED_REQUESTS` (`services/proxy/obs-scoped.ts`). rest-api doesn't see what goes over the socket, so that list is the limit |
| rest-api (for the auto switcher), workflow engine → OBS node | per-node `obs_command` key, stored encrypted | the node's `/obs` route |
| Auto switcher → rest-api `/internal/auto-switcher/*` | 60-second service token, scope `auto-switcher`, audience `rest-api`, signed as `obs-auto-switcher` | `middleware/internal-auth.ts`, public keys in `REST_API_SERVICE_JWKS`; rest-api runs the OBS commands with the node's `obs_command` key, so the switcher holds no node keys |
| StreamWizard Live phone app → rest-api `/api/live`, `/api/auto-switcher`, `/api/account` | the user's Supabase JWT in `Authorization: Bearer` | `supabaseAuth()`; the user id comes only from the token |
| StreamWizard plugin in OBS → rest-api `/api/obs-plugin/*` | a plugin token (`swlp_` and 32 random bytes), one per OBS, given out once, only its SHA-256 stored (`obs_plugin_instances`) | `modules/obs-plugin/authorize.ts`, looked up on every call, so a revoked one stops at the next. Plan, ban and deletion are checked before a session is opened or renewed and before feeds are listed (`modules/live-sessions/access.ts`). A Cloud OBS gets its token through its node (`POST /api/obs-nodes/instances/:id/plugin-token`, only for the node's own instances): a new one per container, which replaces the one before it. Stopping the instance revokes it, deleting the instance deletes it, and revoking the node's key ends the tokens of all its instances |
| Twitch → rest-api webhook | HMAC signature, timestamp freshness, message-id dedupe | `middleware/twitch-eventsub.ts` |
| Proxmox VE / PBS → rest-api `/webhooks/proxmox` | `x-proxmox-webhook-token` header = `BACKUP_WEBHOOK_SECRET` | `routes/proxmox-webhook.ts`, `secretsMatch` |
| web-admin → rest-api `/internal/backups/*` | 60-second service token, scope `backups`, audience `rest-api` (the old `REST_API_INTERNAL_SECRET` is still accepted until SW-494's follow-up removes it) | `middleware/internal-auth.ts`, public keys in `REST_API_SERVICE_JWKS` |
| web-admin → rest-api `/internal/jobs` | the same, scope `jobs` | `modules/background-jobs/routes.ts`. Names of jobs and settings only |
| web-admin, rest-api cms-scheduler → web-streamwizard `/api/revalidate` | bearer `CMS_REVALIDATE_SECRET` | `lib/cms/cms-revalidate.ts` |
| An admin's AI agent → rest-api `/api/cms-drafts/*` | a key that admin made in web-admin (`swcms_<id>_<secret>`): shown once, 90 days at most, only its SHA-256 stored | `middleware/agent-key-auth.ts`, for every request, with no cache. `cms_agent_key_works` in SQL is the one rule for whether it works: not turned off, not past its end, and the owner is an admin right now whose account isn't banned or deleted. The functions that write check the key again and run as the database role `cms_agent`, which can add a draft or a proposed change, and can't publish, change or delete a post. An unknown, ended or turned-off key gets the same answer |
| web-admin → discord-bot HTTP | 60-second service token, scope `discord-guilds`, audience `discord-bot` (the old `DISCORD_BOT_INTERNAL_SECRET` is still accepted until SW-494's follow-up removes it) | `src/http/middleware/service-auth.ts`, public keys in `DISCORD_BOT_SERVICE_JWKS` |

Every web-streamwizard server action except `login()` / `logout()` starts with `tryAuthContext()`, or with `getAuthContextOrRedirect()` when it ends on another page (connecting Discord, authorizing Twitch): signed out goes to `/login`, a check that failed to `/error`. An action on the account itself that must also work without a Twitch link, such as deleting it, starts with `tryUser()`. `src/lib/auth.gate.test.ts` finds every action and route handler on disk and calls it without a session, so a new one without the check fails. A route that anyone may call, or that asks for something else than a session, goes on the lists in that test with its reason.

**Pages of ours that frame each other** (the CMS editor and its draft preview) talk with `postMessage`. Read a message only through a helper that checks the window, the exact origin and the shape (`readMessage` in `@repo/schemas/cms-preview-messages`), and post to an exact origin, never `"*"`. A message can ask for a refresh, say what is on screen, or point at a place in the post, which only moves the cursor, scrolls or marks. It never changes content, never carries a token, and carries no more text than the first 80 characters of the block it points at.

**New calls between our services use service tokens, not a shared secret.** Add the scope to `SERVICE_SCOPES`, the service that handles it to `SCOPE_AUDIENCE` (the token's audience comes from there, so a token for one service is refused by every other), grant it to the caller in `SERVICE_POLICY`, and check it on the receiving side with `createServiceAuth({ audience, jwks })`. A caller that must not run without its key in production puts `serviceSigningJwkEnv()` in its env schema; elsewhere `@repo/ws-client` reports a missing key and the app keeps running. The receiver holds only public keys; without its JWKS the routes answer 404. Shared secrets are left only where the caller isn't one of our services (Proxmox webhooks) and for `CMS_REVALIDATE_SECRET`.

## Node keys

Both kinds of node work the same (`queries/obs-nodes/node-keys.ts`, actions in web-admin `actions/nodes/keys.ts`):

- **Revoke** sets the node to `disabled` and deletes its keys. rest-api refuses the key within a minute, and ws-server closes an ingest node's socket at once, or at its next check within a minute.
- A plugin token works without the node's key and has no end date. So revoking an OBS node also revokes the plugin tokens of its instances, and rest-api gives one out only after it looked the key up again without the cache (`modules/obs-nodes/instances/plugin-token.ts`). Do the same for any other credential without an end date that a node can ask for.
- **Replace** adds a new key next to the one in use. The admin runs a command on the node that puts it in `.env` and restarts what reads it (`lib/nodes/node-key-command.ts`). The first time rest-api sees the new key it deletes the older one, so the oldest key of a node is always the one in use.
- A replacement for a revoked node sets it to `pending`, and the first use of the new key makes it `linked` again.
- A key is shown once, inside that command. Only its hash is stored, and the admin log names the node, never the key.
- The `obs_command` key of an OBS node is separate and not touched by either.

## Ingest nodes

1. The install script claims the node (`POST /api/ingest-nodes/claim`) with a one-time claim token and gets the node's API key.
2. With that key the node opens and ends sessions and posts stats on rest-api. rest-api registers each session with ws-server (`/internal/ingest-sessions`, scope `ingest-sessions`). With the same scope it asks ws-server to pass a delay reset on to the node of a running session (`/internal/ingest-sessions/:id/reset-latency`). A node gives up on a call after 5 seconds and sends it again, so a call that ends sessions only ends the ones that started before it came in.
3. Before every WebSocket dial the node asks `POST /api/ingest-nodes/me/ws-token` for a fresh token and connects with `role=ingest-node`. It only ever sends session ids; ws-server looks up the user and stream key itself, so a node can't send stats into someone else's room.
4. Deleting a node or revoking its key in web-admin closes its socket (`/internal/ingest-nodes/:id/revoke`), and rest-api stops signing tokens for it. Its API key stops working on rest-api within a minute. ws-server checks the nodes of its open sockets once a minute too.
5. The address a node reports for OBS to fetch its feed from (`PATCH /api/ingest-nodes/me`) has to be a tailnet IPv4 address (`isTailnetIpv4` in `@repo/schemas/tailnet`); local development takes any IPv4 address. Instances reach no other private range (`instance-firewall.sh`). web-admin marks a stored address outside it. With the same call the ingest reports its version at each start.
6. A phone and an OBS plugin never have a stream key. They send the wire id of a session that rest-api opened for them, and the node looks it up (`GET /api/ingest-nodes/live-sessions/:session_id`, `/plugin-sessions/:session_id`) at the first packet and again while it runs. The answer holds the session's secret (`Cache-Control: no-store`, never logged). A session bound to a node is only answered to that node.
7. **The node ends a stream only on a 404 with `"revoked": true`.** Every 404 of a session that may not go on says so: it ended, was revoked or expired, its key or plugin instance is off or gone, or the account is banned, deleted or without a plan. A database error, or a secret we can't decrypt, is a 5xx and the stream goes on; it never becomes a 404 or an empty value (`srt_passphrase: null` means "this key has none", or that it is a phone's session).
8. Limits per node: 30 wrong stream keys in 10 minutes, 30 lookups or checks a second (60 for plugin sessions). A good key or session is always answered below that rate. More than 60 unknown session ids in 10 minutes are reported, but each one still gets the 404: it can be a running session that was deleted.
9. A node can make a user's cloud OBS do one thing: show one scene (`POST /api/ingest-nodes/sessions/:id/privacy-scene`), for the owner of a session that it opened and that is open or ended less than a minute ago. A phone's session ends with its live session, also when the node didn't report it. The phone asks for it through its stream when it can't reach OBS itself.

## Cloud OBS nodes

1. The install script claims the node (`POST /api/obs-nodes/claim`) and gets the node's API key.
2. Nodes never hold `TOKEN_ENCRYPTION_KEY`. A node fetches the secrets of the instances it hosts from rest-api (`/api/obs-nodes/instances/:id/secrets`) and gets temporary storage credentials (`/storage-credentials`, shared read-only and per instance). A node can only reach its own instances.
3. The browser talks to the node directly (start/stop, files, WebSocket tickets) with node tokens, never with the Supabase session. Mint one per request with `nodeToken()` and never cache it.
4. Creating an instance needs the `instances:create` node token the web app signed for that launch; the node forwards it to rest-api, which accepts each token once. A node can't create an instance (and so reach a stream key) for a user who didn't ask for one.
5. Instance lifecycle and scene events go node → rest-api → ws-server broadcast.

## Secrets and data at rest

- **Twitch tokens, node keys, OBS/VNC passwords and ingest output keys are encrypted** with AES-256-GCM (`@repo/supabase/crypto`). The ciphertext names its key id, so the key rotates without a big-bang re-encrypt (`TOKEN_ENCRYPTION_KEYS`, `TOKEN_ENCRYPTION_KEY_ID`, steps in the `@repo/supabase` README). Only server processes that must decrypt hold the keys; nodes, browsers and ws-server never do. A new encrypted column is added to `queries/secrets/encrypted-columns.ts`.
- **API keys, claim tokens and ingest stream keys are stored as hashes only** (SHA-256). The plaintext is shown once, at claim time or when the key is created or rotated. Store a secret encrypted only when we must send it on later (output keys go to the ingest node and into the OBS pull URL).
- **Key columns are read by the service role only.** On the key tables (`ingest_stream_keys`, `ingest_output_keys`, `obs_node_api_keys`, `ingest_node_api_keys`) a signed-in session is granted the columns that describe a key (id, label, state, timestamps, the stream key prefix), never a plaintext, hash or ciphertext column. A new column on one of them needs its own `grant select (...)` before a session can read it (`key_column_grants.test.sql` lists them).
- **A node's metrics token is the one for its kind:** the claim hands an OBS node `INFLUXDB_OBS_NODE_TOKEN` and an ingest node `INFLUXDB_INGEST_NODE_TOKEN`, each write-only on one bucket (`lib/node-influx.ts` in rest-api). rest-api's own `INFLUXDB_TOKEN` stays in rest-api; without a node token the claim leaves the metrics settings out.
- **Secrets live in Doppler**, per app and environment. Never in the repo, logs, Sentry events or error messages. Routes that return secrets never log their response body.
- **Credentials travel in headers** (`Authorization: Bearer`), or in the form body of an OAuth token request (`tokenRequestBody` in `@repo/twitch-api`), never in a URL, so they stay out of proxy logs, `Referer` and Sentry. Two exceptions: WebSocket upgrades from a browser (no headers possible) send `?token=` and should use a short-lived token there, and CMS preview links carry their token in the path, which `@repo/sentry` redacts.
- **Compare secrets in constant time:** hash both sides with SHA-256, then `timingSafeEqual`, so neither the value nor its length leaks. Never `===`. rest-api's `secretsMatch` (`lib/secret-compare.ts`) is the reference; rest-api, web-streamwizard and discord-bot each keep a copy today (ws-server holds no shared secrets). Don't write another one: move the helper into a shared package when you need it elsewhere.
- **The ws-server monitor feed is sanitized**: names masked, messages and GPS redacted, token fields dropped.
- **A refreshed Twitch grant is stored only over the tokens it was read from** (`storeRefreshedChannelTokens` in `queries/twitch/tokens.ts`, a conditional update on the stored refresh token). Every service refreshes on its own, so when two do it at once the row keeps the first grant and the other goes on with the stored access token. A new writer of `integrations_twitch` tokens other than a sign-in uses the same helper.

## Rules for new code

- **Check a `?next=` or return address with `safeNextPath`** (`@repo/supabase/auth/safe-next-path`) before redirecting to it, and again wherever it is read back, cookies included. web-admin uses `adminReturnPath` (`lib/auth/return-path.ts`), which also refuses the sign-in pages.
- **An account has one Twitch account, and Discord on top of it.** Triggers on `auth.identities` (`20270226200000_sign_in_method_rules.sql`) hold the rules for every app: an account is made with Twitch, Discord is added to an account that has Twitch, an address Discord hasn't confirmed is not kept (and refused when it is the account's own), and there is no separate email sign-in next to them. An account that began with Discord gets its Twitch account when both have the same confirmed address. Supabase Auth passes the reason on as `error_description` only when the trigger fails at the end of the transaction or on an update, so the callbacks know `second_twitch_account`, `other_sign_in_method` and `unverified_address` by those words: keep them the same on both sides. The Android app has its own texts for the two a Twitch sign-in can give (`SignInMessages.kt`). The Twitch callback signs the browser out when the account has no channel or another one.
- **A Discord link counts once the browser that started it finishes it** (`20270226210000_finish_discord_links.sql`). Supabase Auth adds the Discord account when it is approved at Discord; until `finish_discord_link` it is marked `link_finished: false`, doesn't sign in, has no email address, isn't on a ban record, and comes off the account after five minutes. Start every link with `discordConsentUrl` (`server/discord/link.ts` in web-streamwizard), which first takes off what an earlier try left behind, and finish it only in the callback, after the code is exchanged, for the Discord account that Discord names for the token of that link. An identity without the mark is from before or has signed in since, and counts.
- **Taking a sign-in method off an account goes through Supabase Auth** (`auth.unlinkIdentity`), or through `admin_remove_discord_sign_in` for an admin, which Auth has no call for. The last method always stays, and so does the Twitch account the channel belongs to (trigger on `auth.identities`). Removing one ends no sessions; `endAllSessions()` (`@repo/supabase/next/sign-out`) does.
- **"Supabase didn't answer" is not "signed out".** `isAuthOutage` (`@repo/supabase/auth/auth-outage`) tells them apart. Refuse in both cases; only the second one asks for a new sign-in.
- **A new ws-server action** gets a new scope in `SERVICE_SCOPES` and is granted per service in `SERVICE_POLICY`. Every service signs with its own key; never share one.
- **A browser that needs a ws-server credential gets a service token from its app's server**, minted per dial after the app's own auth check (like `monitor`). Signing keys and shared secrets never go in a `NEXT_PUBLIC_*` variable or a client bundle.
- **A new OBS node action** gets a new node-token scope, granted per signer in `packages/node-token/src/policy.ts` (and in the node's copy, `apps/obs-instance-manager/src/services/auth/node-token-policy.ts`; the node's test fails when its copy accepts less than the package lets a signer sign), and minted in a server action only after checking the user owns the instance. An app that starts signing node tokens gets its own key, never another app's. web-admin signs a token for a customer's instance only through `logged()`, so opening one is always in the admin log (`docs/web-admin.md`).
- **A new endpoint for nodes, services or third parties goes in rest-api** behind the matching middleware, never in a Next app.
- **Prefer service tokens over new shared secrets.** The remaining bearer-secret routes (rest-api `/internal/*`, discord-bot HTTP, web-streamwizard `/api/revalidate`, the Proxmox webhook) are server-to-server only; moving them to service tokens is SW-494.
- **Rate limits and lockouts:** rest-api blocks a client IP for an hour after 10 different credentials got a 401 within 15 minutes (`middleware/security/brute-force.ts`, on `@repo/ttl-cache`); the same one sent again, or an expired token, does not count. Only a successful authenticated request clears the count. It skips webhooks, `/internal/*` and the node routes (`/api/obs-nodes`, `/api/ingest-nodes`), which rely on their credential's strength, and the OBS plugin's routes (`/api/obs-plugin/`), which have their own limits per address and per token. rest-api has no request limit that holds for every route: a route that needs one uses `AttemptLimiter` (`lib/attempt-limiter.ts`), like the auto-switcher and CMS draft routes. A request body over 1 MB gets a 413 before any route reads it (`middleware/security/body-limit.ts`); a route may ask for less with its own `bodyLimit`, and one that needs more is listed there. `/api/live/diagnostics` is listed as having its own limit, which it checks after the sign-in, so nothing in front of it may read the body. ws-server limits `subscriber` dials per address, open sockets per user and per overlay link, message size and unsent data; all the numbers are in its `lib/limits.ts`. Every limit per address gets it from `@repo/client-address`, which only takes Cloudflare's header from Cloudflare. A new public endpoint gets a `MissLimiter` or a `TtlCache` counter from `@repo/ttl-cache`, and answers bad credentials with a 401 so the lockout counts them.
- **This repo is public.** Commits, PRs and docs describe how auth works, never an unfixed weakness, a bypass or an infrastructure address.

The full walkthrough, with the open-risk list, is in Confluence (Development space). `docs/auth-overview.md` is a local, git-ignored working copy; never commit it while it lists unfixed risks.
