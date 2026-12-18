# rest-api

The API gateway. Twitch EventSub webhooks, clip sync, and analytics endpoints — built on [Hono](https://hono.dev/) over the [Bun](https://bun.sh/) runtime, so it stays fast even when a big stream dumps a burst of events on it.

## What it does

- **Twitch webhooks** — the HMAC-verified entry point for EventSub notifications.
- **Clip sync** — `src/modules/streams/clip-sync.ts` is the canonical sync, used by both the HTTP route and the `stream.offline` handler.
- **Analytics** — serves historical viewer-count data.
- **Auth** — Supabase-backed middleware on the user-facing endpoints.

## Key routes

- `POST /webhooks/twitch/eventsub` — entry point for all Twitch events.
- `POST /api/clips/sync` — manually trigger a clip sync.
- `GET /api/clips/sync-status` — current sync status.
- `POST /api/live/sessions`, `POST /api/live/sessions/:session_id/renew`, `POST /api/live/sessions/:session_id/end` — StreamWizard Live sessions for the signed-in phone app (`modules/live-sessions/`). Create names the ingest key by `stream_key_id` (one of the user's active keys; else `403 {error, code: "invalid_key"}`), never by its value (SWIRL-400); without it the account's only active key is used, else `422` with `code: "no_key"` or `"key_required"`; the 201 answer states the `stream_key_id` used, also when it was picked from the account. `GET /api/live/keys` lists the user's active keys as `{ keys: [{ id, label }] }`, never the key value. Create also takes an optional `latency_ms`, the latency budget the streamer picked (a whole number of milliseconds, `800`–`10000`, else 400 with a message saying so); absent gets `LIVE_LATENCY_MS`, above `LIVE_MAX_LATENCY_MS` is capped to it. The session stores the chosen value. The create response includes `latency_ms`, the session's latency budget (the stored value, so the phone learns about a cap), and `expires_in`, the whole seconds until `expires_at`. Renew extends one of the user's open sessions in place (same id and secret) to now plus `LIVE_SESSION_LIFETIME_S` and answers `{ session_id, expires_at, expires_in }`; the ingest node picks the new `expires_at` up at its next lookup. Every session that can't be renewed (unknown, someone else's, ended, revoked, expired, key turned off, no Cloud OBS plan) gets the same 404. Renewals are limited to 10 a minute per user (429 with `Retry-After`).
- `GET /api/ingest-nodes/live-sessions/:session_id` — an ingest node looks up a live session's secret by wire id (node API key). The response includes `created_at` (a restarted node refuses sessions created before it started) and the same `latency_ms` the phone got (stored with the session; `LIVE_LATENCY_MS` for a session created before the column existed), so both ends use one budget. It also carries the stream key's outage thresholds for the node's feed state machine, `outage_degraded_ms`, `outage_down_ms` and `outage_back_ms` (`ingest_stream_keys` columns, checked against the node's ranges by the database; a NULL column is left out and the node takes its default). Every session the node may not serve (unknown, malformed, expired, ended, revoked, key turned off, no Cloud OBS plan) is a miss and gets the same 404. Limits, per node and per rest-api replica: 30 lookups a second with bursts of 100 (429 `Too many requests`, `Retry-After: 1`), and 60 misses per 10-minute window, after which further misses get 429 `Too many unknown sessions` with `Retry-After` until the window ends, reported to Sentry once per window. A session the node may serve is always served, also over the miss limit.
- `POST /api/ingest-nodes/sessions` — an ingest node opens an `ingest_sessions` row when a sender connects: `{protocol: "rtmp" | "srt" | "srtla", stream_key, remote_ip?}`, or for StreamWizard Live `{protocol: "swl", live_session_id, remote_ip?}` with the session's wire id. A live session must pass the node lookup's rules (else 403, counted against the node like a bad stream key, 30 per 10 minutes, then 429); owner and key come from it. The calling node's open row of the same live session is ended first (a retried authorize or a restarted node); another node's row is left alone. The database keeps one open row per live session and node; two authorizes at once both succeed (the second ends the first's row and inserts again). A failed database read answers 500 and does not count against the node's limit. The 201 body carries `srt_passphrase` (SWIRL-502): the stream key's SRT passphrase, null for none and always null for `swl`.
- `GET /api/ingest-nodes/sessions/:id` — the node re-checks an open SRT/SRTLA session while it relays (SWIRL-457): 200 `{output_keys, srt_passphrase}` (the key's current passphrase, so the node can end a stream whose passphrase changed), 404 `{revoked: true}` once the session ended, its key was rotated or turned off or the plan is gone. `Cache-Control: no-store`.
- `POST /api/ingest-nodes/srt-passphrase` — the node asks for a stream key's SRT passphrase before the SRT handshake ends (SWIRL-502). Body `{stream_key}` (never in the URL). 200 `{srt_passphrase}` (null for none) for a key the open would accept; otherwise 403 `Invalid stream key`, counted in the open's per-node miss limit, and over it 429 `{code: "key_miss_limit"}`; 500 on a database error. Opens nothing, doesn't touch `last_used_at`. `Cache-Control: no-store`.
- `POST /api/ingest-nodes/sessions/:id/privacy-scene` — the privacy button's backup path (SWIRL-441, `modules/ingest-nodes/privacy-scene.ts`): the phone could not reach its cloud OBS over obs-websocket and told the ingest node over the stream. Body `{scene_uuid}` (strict, a lower-case 8-4-4-4-12 hex id). The session must be one the calling node opened, open or ended at most 60 s ago (else 404); the user comes from the session row. Runs one `SetCurrentProgramScene` on that user's running cloud OBS, unguarded, also when the auto switcher is off. Answers 200 `{ok:true}` once OBS confirmed; final: 400 bad body, 404 session, 409 OBS not running, 422 OBS does not know the scene; retryable: 500 database error, 502 `obs_unreachable`/`node_error`, 503 `node_busy`, 504 `node_timeout`/`obs_timeout`. The node treats 4xx as final and retries 5xx for 30 s.
- `POST /api/obs-plugin/sessions`, `POST /api/obs-plugin/sessions/:session_id/renew`, `POST /api/obs-plugin/sessions/:session_id/end` — plugin sessions for the StreamWizard OBS plugin (`modules/obs-plugin/`), the plugin-side twin of the live session routes. The plugin signs in with its plugin token, `Authorization: Bearer swlp_<43 base64url characters>`: one token per OBS instance (`obs_plugin_instances`), stored only as its SHA-256, looked up on every call with no cache of valid tokens. No Supabase session, no CORS, and not counted by the 401 IP lockout.
- `GET /api/obs-plugin/feeds` — the plugin's feed picker (plugin token, `modules/obs-plugin/feeds.ts`): `{"feeds":[{"id","name"}]}`, the account's active output keys oldest first as row id and label, never a key. Same 401/403/429 answers as the sessions routes; 120 a minute per IP and 30 a minute per instance.
  - Create answers 201 with `session_id`, `session_secret` (once, never again), `protocol_version`, `ingest`, `expires_at`, `expires_in`, `latency_ms`, `instance` (`id`, `name`) and `account` (`display_name`, a string, empty when the account has no name). Every call gives a new session and revokes the instance's open ones.
  - `401 Invalid plugin token` for a missing, malformed, unknown or revoked token, on all three routes: the token is dead, the plugin deletes it and stops asking. `403` when the account has no Cloud OBS plan (the token stays good). `503` when `LIVE_PLUGIN_INGEST_ENDPOINTS` is empty. `429` with `Retry-After` over a limit. A failed database read is a `500`, never a `401`.
  - Renew extends one of the instance's open sessions in place to now plus `LIVE_PLUGIN_SESSION_LIFETIME_S` and answers `{ session_id, expires_at, expires_in }`; every session that can't be renewed (unknown, another instance's, ended, revoked, expired, no plan) gets the same 404. End answers 204, also for a session that had ended; 404 for a session that is not the instance's.
  - Limits, per rest-api replica: creates 120 a minute per IP and 6 a minute per instance; renewals 10 a minute per instance; renew and end together 120 a minute per IP, apart from the creates' count. The per-IP limits are counted before the token is read. An unknown or revoked token is remembered as dead for 5 seconds, so a loop on it costs one read per 5 seconds. More than 10 new sessions in an hour for one instance is reported to Sentry once per hour (a crash loop, or two holders of one token).
  - A plan that can't be read (database error) is a `500`, never "no plan": the same now holds for the live session renew and both node lookups (`modules/live-sessions/access.ts`), so a database hiccup does not end a running stream.
  - Every answer has `Cache-Control: no-store`. The token, the secret and the `Authorization` header are never logged.
- `GET /api/ingest-nodes/plugin-sessions/:session_id` — an ingest node looks up a plugin session's secret by wire id (node API key). Answers `session_id`, `session_secret`, `protocol_version`, `user_id`, `instance_id`, `output_keys` (every active output key of the account, oldest first, read at each lookup), `feeds` (the same keys in the same order as `{id, output_key}`, `id` being the feed id the plugin picks), `created_at`, `expires_at` and the same `latency_ms` the plugin got. Every session the node may not serve (unknown, malformed, expired, ended, revoked, instance revoked, no Cloud OBS plan) gets the same 404. The same limits as the live session lookup, with their own counters: 30 lookups a second with bursts of 100, 60 misses per 10 minutes, a servable session is always served.

EventSub notifications go through `src/modules/eventsub/registry.ts`, which dispatches to typed handlers in `src/modules/eventsub/handlers/`. All database access goes through `@repo/supabase/queries/*`; every Helix call goes through `@repo/twitch-api`.

## Layout

```
src/
  index.ts        starts the process: env, Sentry handlers, Bun.serve, background jobs, shutdown
  app.ts          createApp(): middleware chain in order, then each module's routes
  routes/         legacy handlers (EventSub webhook, clip sync, backups), mounted from app.ts
  env.ts          parses process.env against schemas/env.ts once at boot (legacy location)
  sentry.ts       preloaded before index.ts
  schemas/        legacy: env and Proxmox webhook schemas
  middleware/     HTTP middleware: user auth, OBS/ingest node auth, Twitch signature check, raw body, security/
  lib/            generic helpers (R2, ws-server, Tailscale keys, node field schemas, node token JWKS)
  jobs/           standalone background loops (asset reconciler, CMS scheduler, token validator)
  modules/
    backups/      PBS/PVE poller, cache, store, config
    discord-live/ go-live posts, live role, role sweeper
    eventsub/     routes.ts (webhook mount), handler registry, handlers/
    obs-nodes/
      routes.ts   every /api/obs-nodes route, /instances included
      schemas.ts  bodies an OBS node sends
      storage-credentials.ts  MinIO STS policies and credential cache
      node/       node-level domain code (claim, me, reconcile, plan limits, users, shared storage)
      instances/  domain code for one of the node's instances (CRUD, secrets, events, storage, stream key), create token, plan sweep
    ingest-nodes/ routes.ts, schemas.ts, domain code (claim, me, sessions, privacy-scene, session-stats, ws-token, live-sessions and plugin-sessions lookups, their shared lookup limits)
    live-sessions/ routes.ts, schemas.ts, StreamWizard Live session create/end, the wire id / secret helpers, access.ts (who may use StreamWizard Live)
    obs-plugin/   routes.ts, the OBS plugin's token (token.ts) and its sessions (create, renew, end)
  dev/            local-only helpers (local-plugin-token.ts)
    streams/      routes.ts (clip sync mount), clip sync, viewer-count poller, stream video lookup
```

The target layout is in [backend-services.md](../../.claude/rules/architecture/backend-services.md): a module's `routes.ts` reads and parses the request, calls plain domain functions (no Hono `Context`), and shapes the response. Zod schemas for a module's input live in its `schemas.ts`; Twitch EventSub schemas come from the shared `@repo/schemas` package. Tests sit next to the file they cover.

## Development notes

**EventSub webhooks are disabled in development** (`NODE_ENV=development`). Twitch requires HTTPS for webhook delivery, which your local HTTP setup can't provide, so the `POST /webhooks/twitch/eventsub` route isn't registered.

EventSub **WebSocket** transport (`packages/twitch-eventsub`) is unaffected and works everywhere.

## Running locally

From the repo root:

```bash
bun dev --filter=@repo/rest-api
```

Listens on port `8080` (override with `PORT`).

`LIVE_INGEST_ENDPOINTS` (optional) lists the ingest addresses `POST /api/live/sessions` hands the phone app, as a JSON array of `{"host", "port"}`. Unset or `[]` makes that route answer 503.

`LIVE_LATENCY_MS` (optional, default `2000`, whole milliseconds `800`–`5000` and at most `LIVE_MAX_LATENCY_MS`, anything else stops boot) is the latency budget of a StreamWizard Live session whose phone sends no `latency_ms` (apps before SWIRL-374, which refuse an answer over 5000). `LIVE_MAX_LATENCY_MS` (optional, default `5000`, whole milliseconds `800`–`10000`) is the highest budget a new session gets: a phone asking for more is capped to it. Ingest builds before SWIRL-374 refuse a session over 5000 ms, so keep it at `5000` until every ingest node runs the new build, then raise it to `10000`. The chosen value is stored per session (`live_sessions.latency_ms`), and the create response and the node lookup both state it as `latency_ms` (`modules/live-sessions/latency.ts`); sessions created before that column get the current `LIVE_LATENCY_MS`. Lowering `LIVE_MAX_LATENCY_MS` does not change open sessions: they keep their stored value until the phone creates a new one. Deploy order: apply the migration `20261205120000_live_session_latency` before deploying this rest-api build, otherwise create and the node lookup fail (the function argument and the column don't exist yet).

`LIVE_SESSION_LIFETIME_S` (optional, default `86400`, whole seconds `60`–`86400`, anything else stops boot) is how long a StreamWizard Live session lasts after it is created or renewed. 86400 is the protocol's upper bound: the ingest node clamps an expiry further ahead and forgets spent session ids after 24 hours.

`LIVE_PLUGIN_INGEST_ENDPOINTS`, `LIVE_PLUGIN_LATENCY_MS` and `LIVE_PLUGIN_SESSION_LIFETIME_S` (all optional) are the same three settings for OBS plugin sessions (`/api/obs-plugin`), with the same shapes and boot rules. `LIVE_PLUGIN_INGEST_ENDPOINTS` lists the ingest's plugin port (not the phone port); unset or `[]` makes `POST /api/obs-plugin/sessions` answer 503. `LIVE_PLUGIN_LATENCY_MS` defaults to `300` (whole milliseconds `100`–`2000`). `LIVE_PLUGIN_SESSION_LIFETIME_S` defaults to `86400` (whole seconds `60`–`86400`).

`LIVE_MIN_APP_VERSION` and `LIVE_PLUGIN_MIN_VERSION` (optional, `x.y.z`, anything else stops boot; unset means no minimum) are the oldest Android app and OBS plugin builds that may open a session (SWIRL-149, versioning policy in streamwizard-live's architecture §4.10). The build is read from the `User-Agent` product token, `streamwizard-live-android/x.y.z` or `streamwizard-obs-plugin/x.y.z`; a missing one counts as `0.0.0`. Below the minimum, `POST /api/live/sessions` and `POST /api/obs-plugin/sessions` answer `426 { error: "Update required", message, min_version }`, and the client shows `message`. Renew and end never check, so raising a minimum never cuts a running stream (`modules/live-sessions/client-version.ts`).

### A plugin token for local tests

Until the device-code login and the cloud token route exist, `src/dev/local-plugin-token.ts` makes a home plugin instance in the **local** Supabase and gives its token out once. It stops unless `SUPABASE_URL` is plain http on localhost / 127.0.0.1 / ::1 and `NODE_ENV` is `development`. From `apps/rest-api`, with the local env file:

```bash
bun --env-file=.env.swirl-local src/dev/local-plugin-token.ts create --user <users.name or e-mail> --out <token file>
```

Without `--out` the token goes to stdout. `list --user <...>` shows a user's instances, `revoke --instance <id>` revokes one (its token gets 401 from then on, its open sessions are revoked).
