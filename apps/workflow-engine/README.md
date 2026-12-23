# workflow-engine

Runs streamers' workflows: takes events off the queue, finds the workflows
they trigger, and runs each workflow's steps one job at a time. Built on
BullMQ (Redis) for queues, retries and delays; Supabase holds the
definitions, run history, step log and plan limits.

## How it fits together

```
streamwizard-bot (EventSub) ──► workflow-events queue
web app (Try it, replay, saves) ──► ws-server /internal/broadcast ──► control feed (consumer socket) ──► workflow-events queue / cache
workflow-events worker (intake) ──► finds triggers, applies audience, cooldown, loop and rate limits, writes the run row, queues step 1
workflow-steps worker (executor) ──► runs one step, logs it, queues the next (or a delayed wait)
overlay steps ──► ws-server /internal/broadcast ──► the Workflow player in the streamer's overlay (`workflow.overlay`),
                                                    or another element (`workflow.overlay_state`, stored in `overlay_item_live_states` first)
workflow-maintenance worker ──► daily retention purge and orphaned-run cleanup, hourly plan limits
```

- **Runs are pinned to a version.** The run row stores the workflow version
  it started on; every step reads that revision, so an edit never changes a
  run in progress.
- **One step per job.** Waits are delayed jobs, retries use BullMQ backoff,
  and a crash re-runs only the step that was in progress (step log rows are
  upserted on `(run_id, seq)`).
- **Job ids are deterministic** (`@repo/workflows/queues`), so a repeated
  event or step is a no-op instead of a second run.
- **Limits:** steps per run and runs per minute come from
  `workflow_plan_limits` (cached 60 s). Chat has its own runs per minute, as
  many as all other events together get, so neither can use up the other's.
  The counters and the loop guard (ids of chat messages we sent, chain depth)
  live in Redis.
- **Chat triggers** check "who can use this" (`@repo/workflows/audience`)
  and the cooldowns before a run is made. A message that doesn't pass is
  dropped without a history row; badge facts come first, follow age and sub
  tier from Helix only when a rule needs them (cached 10 min).
- **Nothing happens twice after a lost answer:** when a call to Twitch breaks
  off (they have a 15 s limit), the retry first checks whether it did happen:
  polls and predictions at Twitch, chat among the messages the bot saw. Steps
  that can't be checked aren't tried again, and the history says so.
- **Loop guard:** chat from the bot's own account is ignored, and so is every
  message the engine sent as the broadcaster (remembered for 5 minutes; what
  they type themselves still counts); a
  chat run started within 5 s of our last send counts one level deeper, and
  past `MAX_CHAIN_DEPTH` the run is skipped with one history line.
- **Scopes are checked at run time:** a step whose Twitch scopes the streamer
  hasn't granted is skipped with "Reconnect Twitch to use this step."
- **Runs are counted for analytics** (`modules/counts`): how runs and steps
  ended, and runs that never started, added up per five minutes and sent to
  PostHog. Test runs aren't counted.
- **Test runs** (Try it, replay) come in over the control feed, only for a
  workflow the user owns, skip the audience and cooldown checks, and push
  their progress to the user's room as `workflow.run` messages.

## Internal structure

Organized by domain, following [`backend-services.md`](../../.claude/rules/architecture/backend-services.md).

```
src/
  index.ts           process handlers, metrics, /health server, shutdown
  app.ts             wiring: queues, intake, executor, workers, HTTP app
  lib/               env, Redis connections, queue options
  modules/
    intake/          event → matching workflows → run rows and first steps
    audience/        follow-age and sub-tier lookups for "who can use this"
    control/         ws-server consumer feed: Try it, replay, definition changes
    runs/            step executor and its worker
    steps/           one handler per catalog action (twitch/, flow/, overlay/)
    definitions/     cached revisions and active triggers
    counts/          run and step totals for PostHog
    limits/          plan limits, per-minute run cap, loop guard
    maintenance/     retention, orphaned-run and plan-limit jobs
    health/          GET /health
  scripts/           send-test-event.ts
```

## Running it

- Redis must run with `appendonly yes` and `maxmemory-policy noeviction`.
  `infra/workflow-engine/docker-compose.yml` runs Redis and the engine
  together (build context the repo root). On the server it is
  `docker-compose.dokploy.yml` in the same folder: see "Workflow engine" in
  [the deploy guide](../../docs/dokploy-deploy.md).
- `bun run dev` runs under Doppler config `dev_workflow_engine`.
- Several replicas can run side by side: every job is claimed by one worker.
- A restart skips no schedule: the last minute that was handled is kept in Redis,
  and the first tick after a start does the ones after it, up to 5 minutes back.

### Local test stack

`infra/dev-stack/up.sh` builds and starts the apps from this checkout in
Docker: web app, overlays, rest-api, ws-server, bot and this engine, with
Redis (AOF, noeviction) and a local InfluxDB. Supabase stays the local
Supabase on the host. Every app gets its own Doppler dev config; the engine
uses the bot's, plus a local ws-server key of its own that `up.sh` makes in
`.secrets/` and adds to ws-server's key list. The bot queues real Twitch
events into the stack's Redis. The script's header lists the ports and options.

### Test event

`bun run send-test-event -- --user <user uuid> --broadcaster <twitch id>`
(in the stack: `infra/dev-stack/up.sh run --rm send-test-event --user ... --broadcaster ...`)
saves a "raid → no-op" workflow for the user (or uses `--workflow <id>`),
queues a fake raid and prints the finished run with its step log.
Add `--chat !swtest` to save "!swtest → the bot replies" instead and wait up to
5 minutes for someone to type it in the real chat, or `--redemption` to wait
for a real channel point redemption. Those two test the bot → engine path.

## Env

| Var | Purpose |
|-----|---------|
| `PORT` | HTTP port for `/health` (default 8040) |
| `REDIS_URL` | `redis://:password@host:6379` |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Service-role Supabase client |
| `TOKEN_ENCRYPTION_KEY` | Decrypts streamers' Twitch tokens (`@repo/twitch-api`) and the Cloud OBS nodes' command keys (`@repo/obs-command`) |
| `TOKEN_ENCRYPTION_KEYS`, `TOKEN_ENCRYPTION_KEY_ID` | Only while the key is being changed, see [`@repo/supabase`](../../packages/supabase/README.md) |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | Twitch app credentials |
| `WS_SERVER_URL` | ws-server, for overlay steps, test-run progress and the control feed; optional (off without it) |
| `WS_SERVICE_SIGNING_JWK` | The engine's own ws-server service key (scopes `broadcast`, `consumer`). Required in production; elsewhere those parts are off without it |
| `WORKER_CONCURRENCY` | Jobs per queue per process (default 20) |
| `INFLUXDB_URL`, `INFLUXDB_TOKEN`, `INFLUXDB_ORG` | Metrics (bucket `workflow-engine`), optional |
| `POSTHOG_KEY`, `POSTHOG_HOST`, `POSTHOG_OPT_OUT_USER_IDS` | Run counts to PostHog, optional; only sent when `NODE_ENV` (or `APP_ENV`) is `staging` or `production` |
| `SENTRY_DSN_WORKFLOW_ENGINE` or `SENTRY_DSN`, `SENTRY_RELEASE` | Sentry, optional |
