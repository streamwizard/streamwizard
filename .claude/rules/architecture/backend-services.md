---
paths:
  - "apps/rest-api/**"
  - "apps/ws-server/**"
  - "apps/streamwizard-bot/**"
  - "apps/discord-bot/**"
  - "apps/alert-worker/**"
  - "apps/workflow-engine/**"
  - "apps/obs-instance-manager/**"
  - "infra/obs-cloud-container/**"
---

# Backend services

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md); this page has the detail.

## Backend services

### Service folder layout (all Bun apps)

Every Bun service (rest-api, ws-server, streamwizard-bot, discord-bot, alert-worker, workflow-engine) is organized **by domain first, then by layer inside each domain**. This follows [Node.js Best Practices 1.1 and 1.2](https://github.com/goldbergyoni/nodebestpractices#1-project-architecture-practices) and [Hono's best practices](https://hono.dev/guides/best-practices):

```
src/
  index.ts             starts the process only: process handlers, start server and jobs, shutdown. No logic.
  app.ts               builds the Hono app / WS server and mounts each module's routes, or wires a worker's
                       parts without starting them (importable in tests). discord-bot's lives in http/app.ts.
  sentry.ts
  lib/env.ts           env schema (rest-api's src/env.ts is a legacy exception)
  modules/<domain>/    one folder per business domain: eventsub/, ingest-nodes/, rooms/, ...
    routes.ts          HTTP entry point: a Hono sub-app mounted with app.route()
                       (ws-server: a (req, pathname) => Response | null function).
                       Parses and validates input, calls the domain, returns the response.
    socket.ts          WebSocket entry point: this domain's message handlers. Same job as routes.ts.
    <feature>.ts       domain logic: plain values in, plain values out
    schemas.ts         Zod schemas for this domain's input
    jobs.ts            pollers/sweepers and timers that belong to this domain
    *.test.ts          next to the file they cover
  middleware/          cross-cutting HTTP guards only: auth, rate limits, security headers
  lib/                 generic helpers with no domain (secret-compare, r2 client)
  scripts/             one-off CLI scripts run from a package.json script
  dev/                 scripts for your own computer only, which refuse any other database (rest-api)
  types/<domain>.ts    exported app-wide types (see types.md; shared contracts go in @repo/types)
```

The three layers, per domain:

| Layer | Where | Job |
|-------|-------|-----|
| Entry point | `modules/<domain>/routes.ts`, `socket.ts` or job runners | Adapt the request to plain values, validate, call the domain, shape the response. |
| Domain | `modules/<domain>/*.ts` | Business logic. Knows nothing about HTTP or WebSockets. |
| Data access | `@repo/supabase/queries/*` (shared) | All database calls. |

Rules:

- **Group by domain, not by technical role.** No app-wide `routes/`, `controllers/`, `services/` or `jobs/` folders; a domain's routes and jobs live in its module.
- **Never pass Hono `Context` or `Request`/`Response` into domain code.** Read what you need in `routes.ts` and pass plain values, so the logic is testable and reusable from jobs and other transports. (In ws-server the connection registries hold sockets by design; that's their domain.)
- **A large domain may split into sub-folders** (`modules/obs-nodes/node/`, `modules/obs-nodes/instances/`, `modules/eventsub/handlers/`). The module still has one `routes.ts` at its root that mounts the sub-folders' code; sub-folders hold domain files and tests, and follow the same layering.
- **Context variables are declared by the middleware that sets them**, in a `declare module "hono" { interface ContextVariableMap { ... } }` block in that middleware file, so handlers read `c.var.x` without casts. Only read a variable on routes that mount its middleware; the type is global and does not prove the middleware ran.
- **Routes use `app.route()` with per-domain sub-apps, handlers written inline.** No Rails-style controller classes (they break Hono's type inference). If a handler must be shared, use `factory.createHandlers()` from `hono/factory`.
- **Modules talk through exported functions of their feature files.** Another module may import exported functions from `modules/<other>/<feature>.ts` (eventsub calling `postGoLive` from `discord-live/posts.ts`), but never its `routes.ts`, `socket.ts`, `jobs.ts`, `schemas.ts`, test files or unexported helpers, and no `index.ts` barrels. If two modules need the same helper, it moves to `lib/` (generic) or a package (shared across apps).
- **Jobs are factories with injected deps.** A poller or sweeper exports `createX(deps)` returning `{ start, stop }` (tests drive it with fake deps) and one live instance built from the real deps, or `null` when its env is not set. `index.ts` starts each live instance; nothing starts itself on import. In rest-api a pass on a timer is a `createIntervalJob()` (`lib/interval-job.ts`): it never runs two passes at once, reports a pass that fails, and its `stop()` waits for the running one. It also says that the job is on and counts the passes that worked, so the alert `job.stopped` covers a new job by itself. Don't write `setInterval` jobs by hand. A pass that works through a list checks the job's abort signal between items, so it ends quickly on a deploy. Put it in the domain's `jobs.ts`, or in a file named for the job (`poller.ts`, `role-sweeper.ts`) when a module has more than one.
- **No new files at the `src/` root** besides `index.ts`, `app.ts` and `sentry.ts`. Exported types go in `src/types/` ([types.md](types.md)).
- **A new domain gets a new `modules/<domain>/` folder**, even if it starts with one file.
- **File names are kebab-case.** Exception: discord-bot `events/` files are camelCase. A top-level `events/<name>.ts` is named after the discord.js event it listens to (`guildMemberAdd.ts`). A second listener for the same event goes in a subfolder named for its feature and is named after what it records (`events/server-log/memberBanned.ts` for `GuildBanAdd`). Commands in `commands/` stay kebab-case.
- **Framework folders are allowed when the framework needs them:** discord-bot's `commands/`, `events/`, `handlers/` (auto-discovery) and `http/` (its Hono app, `routes/` and `middleware/`). One-off CLI scripts run from a `package.json` script go in `src/scripts/` (discord-bot `deploy-commands.ts`); ambient module augmentations go in `src/types/*.d.ts`. Domain logic those commands, events and routes call still goes in `modules/`.

**Current state:** ws-server follows this layout and is the reference for a non-Hono server. ws-server still keeps its keepalive timer in `connections/keepalive.ts`. In rest-api, `src/app.ts` builds the app and `modules/obs-nodes` and `modules/ingest-nodes` are the Hono reference: one `routes.ts`, a `schemas.ts`, and domain functions that take plain values. rest-api still keeps app-wide `routes/` (eventsub, clip sync and backups handlers, which still take `Context`), `jobs/` and `schemas/` (env, Proxmox webhook) folders, and `src/env.ts`; `lib/platform-events.ts` and `lib/user-state.ts` each belong to one module. streamwizard-bot still has `functions/`, an app-wide `handlers/`, domain code in `lib/` and `overlay-ws-client.ts` at the `src/` root, and its `index.ts` holds the shard wiring and health server. discord-bot keeps its older domains in `lib/` (`tickets/` with sub-areas, `voice/`, `announcements/`, `log-channel/`, `server-log/`, `activity/`, `setup/`, plus loose `welcome.ts`, `account.ts`, `permissions.ts` and the `built-*` message builder files); newer ones are in `modules/`. alert-worker's loop lives in `src/worker/`. New code follows the layout above: don't add files to rest-api's `routes/`, `jobs/` or `schemas/`. Move existing files when you are already working on them, or in a dedicated restructure PR per app.

### Startup, shutdown and health

- **Sentry starts before anything else** through `bun --preload ./src/sentry.ts` in both the `dev` and `start` scripts. The first lines of `index.ts` register `uncaughtException` → `reportFatal` and `unhandledRejection` → `Sentry.captureException`. Imports are evaluated before those lines run, so keep work that can throw out of module scope.
- **A failed startup is reported:** catch it around `main()`, `captureException`, `await flushSentry()`, `process.exit(1)`.
- **SIGINT and SIGTERM run one `shutdown`:** stop the HTTP/WS server, disconnect clients, stop each job (a loop finishes its in-flight pass first), flush anything buffered (`flushTracking()`, log groups, counters), then `await flushSentry()` and `process.exit(0)`. Every `start*()` job has a matching `stop*()` that `shutdown` calls.
- **Every service serves `GET /health` on its own port**, liveness only: it answers while the process runs and never checks Supabase, Discord, Twitch or another service, so an outage elsewhere can't make the orchestrator restart it in a loop. The answer names the commit it runs (`commit` from `@repo/sentry/commit`), which `check-deploy.yml` compares after a release. The Dockerfile `HEALTHCHECK` curls it; each service has the address in its `health` script in `package.json`, with the same default port as its env schema. A worker may answer 503 only when its own loop stopped finishing passes.
- **rest-api registers every job in the one `jobs` list in `index.ts`.** A job that is null without its settings goes in as `onlyWith(job, name, settings)`, so the log and web-admin's API page say that it is off and what it needs. That list starts them, and `createShutdown()` (`lib/shutdown.ts`) stops them. Shutdown waits at most 5 seconds for open requests, running passes and background work, reports to Sentry what it cut off (`shutdown.unfinished`), then flushes for at most 2 seconds each. Docker kills a container 10 seconds after SIGTERM unless the service sets another stop grace period, so keep the sum under that.
- **Work nobody awaits goes through `backgroundWork.run(context, promise, extra)`** in rest-api (`lib/background-work.ts`), for example a webhook handler that goes on after the response. It reports a failure with its context, and shutdown waits for it. A bare `void promise` is lost on a deploy without a trace. Work that takes long checks `backgroundWork.stopping` between steps and leaves its rows in a state that can be picked up again.
- **A loop that works, waits and works again uses `startWorkLoop`** (`@repo/work-loop`): `stop()` lets the pass in progress finish and doesn't wait out the interval, `wake()` starts the next pass early. rest-api's fixed-interval jobs use its own `createIntervalJob`.

### REST API (`apps/rest-api`)

Hono. `src/app.ts` builds the app (middleware order and route mounting); `src/index.ts` only starts the server and jobs. Domains in `src/modules/`: eventsub, streams, obs-nodes, ingest-nodes, live-sessions (`/api/live` for the StreamWizard Live phone app: `live-sessions/access.ts` has the checks of who may start a stream and who may go on with one), live-diagnostics (`/api/live/diagnostics` takes the logs someone sends from the Live app, refuses a file that holds a secret, and removes them after 30 days), discord-live, backups, auto-switcher (`/internal/auto-switcher` for the switcher service, `/api/auto-switcher` for the signed-in user), cms (checking and publishing a scheduled post or planned update that is due, cleanup of unfinished image uploads, replaced image files and ended preview links, daily count of how posts are read, monthly message about old ones; the scheduler that calls it is still in `src/jobs/`), cms-drafts (`/api/cms-drafts` for an admin's AI agent: read posts, check a text, add a draft, propose a change; its key is checked in `middleware/agent-key-auth.ts`), social-stats (StreamWizard's own YouTube stats, pulled every 6 h; one sub-folder per platform), discord-tickets (deletes the image copies of tickets whose conversation was purged), accounts (`/api/account` for the signed-in user of the phone app: is the account set up, and deleting it; and the deletions rest-api runs by itself: after a Twitch disconnect, inactivity or a ban; every one of those asks again right before it deletes), analytics-retention (deletes PostHog profiles nobody used for 12 months), background-jobs (`/internal/jobs` for web-admin), obs-plugin (`/api/obs-plugin` for the StreamWizard plugin in OBS), email-preferences (the PostHog webhook for an email unsubscribe), secrets (moves stored secrets onto the current token key), workflows (hands stream online and offline to the workflow engine). Some handlers still sit in the legacy `src/routes/` and pollers in `src/jobs/` (see Current state above). Shared node field schemas (`claimToken`, `parseUuid`, ...) used by both node modules are in `src/lib/node-schemas.ts`. Use the existing `src/middleware/` for auth; do not hand-roll it in a route.

`modules/discord-servers` holds the jobs for streamers' Discord servers (alerts, clips, recaps, roles, schedule, statistics, clean-up), and `modules/discord-live` the go-live posts and live role of our own server: [Discord servers](./discord-servers.md).

### Twitch bot and EventSub

`apps/streamwizard-bot` handles EventSub events and chat, then forwards overlay events to ws-server. `stream.online` and `stream.offline` arrive only through the rest-api webhook. Its registry looks up whose channel an event is for once and gives the handler the `userId`; pass that on to every step instead of looking it up again from the channel id. What happens while a stream is live goes through `modules/streams/live-stream-watcher.ts`: one record per stream, and small functions for the steps of a round. A step takes its database from the round (`round.db`), which stops it once the stream is over. Twitch can deliver a message twice: `processTwitchEvent` claims its id in `twitch_event_messages` first and handles only the first delivery (chat isn't claimed: what handles it ignores ids it has seen, with its own `createSeenMessages` from `lib/seen-messages.ts`). Transport code belongs in `@repo/twitch-eventsub`, Helix calls in `@repo/twitch-api`.

### WebSocket service (`apps/ws-server`)

Roles: `subscriber` (overlay browser sources), `bot`, `consumer`, `ingest-node` and `monitor`. Bot, consumer, ingest-node and monitor connections, and the `/internal/*` HTTP routes, authenticate with service tokens checked against `WS_SERVICE_JWKS` (a monitor token is signed by web-admin for an admin's browser). Message and event types live in `@repo/types`, and every frame and `/internal/*` body is parsed with the schemas in `@repo/schemas/ws-server` (a bad frame is dropped, counted and logged once; a bad body gets a plain 400); the server-to-server HTTP client for the internal endpoints is `@repo/ws-client`. Treat `src/modules/connections/` (upgrade and socket lifecycle) and `@repo/types` as the source of truth for roles and message shapes. Each module owns its HTTP routes (`routes.ts`), its socket messages (`socket.ts`) and its timers (`jobs.ts`); `src/app.ts` mounts the routes. What a connection, a user or an address may ask of it is in `src/lib/limits.ts`: the message size counts for every role, so check the bots' largest frame before lowering it.

### Discord bot (`apps/discord-bot`)

Files in `src/commands/` and `src/events/` are auto-discovered by `src/handlers/`; adding a file registers it. The bot gives every server its own slash commands (`modules/commands/`). Run `bun run deploy-commands` only after changing one that also works in a direct message: `/link`, `/clips`, `/ping` or `/status`. `src/http/` exposes internal routes for trusted callers. What the bot does in streamers' servers is in `src/modules/`, see [Discord servers](./discord-servers.md).

### OBS instance manager (`apps/obs-instance-manager`)

Runs on each OBS node, not on Dokploy. It has no database access: it asks rest-api (`/api/obs-nodes/*`) with its node key, and accepts only node tokens. It starts the image from `infra/obs-cloud-container`, one container per instance. Both images come from `obs-node-images.yml`: `edge` from staging, `latest` from production. The manager changes version only when someone pulls it on the node; the OBS image is pulled every time an instance is created or started (`OBS_INSTANCE_IMAGE`, default `latest`). The Selkies version in both Dockerfiles must match. What it exchanges with our apps is in `@repo/obs-node-contract`. A command batch for OBS (`services/obs/obs-command.ts`) has one 5 s deadline, waiting its turn included, below its callers' own timeouts (a caller with less time left sends `budget_ms`): they get an answer, and a request that got none comes back as `timeout` because OBS may still have done it.

It does not follow this page yet in two places: environment reads are spread over the code, and routes sit in `src/routes/` with logic in `src/services/`.

### Alert worker

An independent long-running Bun service. It runs `@repo/alerting`; rule and notification state goes through `queries/alerts/`. Only good data closes an alert: a rule that reads the state of something names the entities it had no data about (`withoutData`), and their alerts stay open. What is gone for good is closed on the admin's alerts page. What still has to be sent is saved before the first message goes out and each message that arrived is ticked off, so a restart sends only the rest; one pass sends for 45 seconds at most.

## Observability

- Errors go to Sentry through each app's `src/sentry.ts` (built on `@repo/sentry`), preloaded with `bun --preload` so it initialises before any other module loads, or the Next `sentry.*.config.ts` and `instrumentation*.ts` files. rest-api is the exception: `@sentry/hono`'s `sentry(app, …)` middleware in `app.ts` initialises the SDK and must be the only init, so rest-api's `sentry.ts` only re-exports the SDK, and errors thrown while its modules load are not captured.
- Product events go through `@repo/posthog`; metrics through `@repo/metrics`. A service turns its metrics on with `initMetrics(<its bucket>)`. web-admin has no bucket and never calls it; the one thing it writes is `cms_event` (`trackCmsEvent`), which names rest-api's bucket itself. That measurement counts failed saves, conflicts, failed schedules and missed cache refreshes, without the admin or the post. The other measurement with a fixed bucket is `live_api_error` (`trackLiveApiError`): one point per failed `/api/live` call of a signed-in user, with codes only.
- rest-api and ws-server count their own HTTP requests (`http_request`, rules `api.*`). The web apps don't: a Next.js proxy runs before the answer exists, so it can't know the status or the time. Traefik counts theirs, for the rules `app.errors` and `app.slow`; the probes and `app.down` say whether they are up. Only add a service to `EXPECTED_HTTP_SERVICES` (`@repo/alerting`) when it writes `http_request`.
- Operational events that admins or Discord log channels should see go through the platform events queue (`queries/platform/events`).
