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
Discord triggers: discord-bot ──► workflow-events queue
Discord steps ──► Discord's REST API, with our bot's token; a role is asked for in `discord_role_grants` and rest-api puts it on
overlay steps ──► ws-server /internal/broadcast ──► the Workflow player in the streamer's overlay (`workflow.overlay`),
                                                    or another element (`workflow.overlay_state`, stored in `overlay_item_live_states` first)
workflow-maintenance worker ──► daily retention purge, hourly orphaned-run cleanup and plan limits,
                                every minute the "On a schedule" workflows that are due,
                                the timers that get their turn ──► chat-timers queue ──► the message in Twitch chat,
                                and the viewer queues of streams that are over
next ones taken from the viewer queue (a step, or the Queue tab) ──► queue-turns queue ──► "It's your turn" in Twitch chat, and the `queue.turn` trigger
```

- **Runs are pinned to a version.** The run row stores the workflow version
  it started on; every step reads that revision, so an edit never changes a
  run in progress.
- **One step per job.** Waits are delayed jobs, retries use BullMQ backoff,
  and a crash re-runs only the step that was in progress (step log rows are
  upserted on `(run_id, seq)`).
- **The places are shared between streamers** (`modules/runs/places.ts`). Each
  engine runs `WORKER_CONCURRENCY` steps at once, and the places of all engines
  count together. A streamer gets another one only while more are free than
  they already have, and an eighth is kept for streamers with nothing running:
  of 20 places, a streamer who is alone gets 9, and the next busy one 4. So
  many or slow steps of one streamer don't hold up the others. The price: when
  a streamer's own slow steps fill their share, their next step waits until one
  ends, also while other places are free. A higher `WORKER_CONCURRENCY` or
  another engine gives everyone more.
- **A step without a place** waits as a delayed job, which doesn't count as a
  try. As soon as there is room, any engine calls one back: the oldest of the
  streamer whose turn it is. Streamers with the fewest places go first, and take
  turns when they have as many. Who has a place and who waits is noted in Redis
  (`place-table.ts`). An engine that stops leaves its places free at once, one
  that crashed after 10 seconds. A job that nobody calls comes back by itself
  within a minute, to be looked at again.
- **Job ids are deterministic** (`@repo/workflows/queues`), so a repeated
  event or step is a no-op instead of a second run.
- **Limits:** steps per run and runs per minute come from
  `workflow_plan_limits` (cached 60 s). Chat, the streamer's Discord server
  and all other events each have their own runs per minute, as many as the
  others get, so none can use up another's.
  The counters and the loop guard (ids of chat messages we sent, chain depth)
  live in Redis.
- **Chat triggers** check "who can use this" (`@repo/workflows/audience`)
  and the cooldowns before a run is made. A message that doesn't pass is
  dropped without a history row; badge facts come first, follow age and sub
  tier from Helix only when a rule needs them (cached 10 min).
- **Discord triggers** have only the cooldowns, counted per Discord account:
  who may use a command is set in Discord itself.
- **Whose Discord server it is** is decided in one place,
  `modules/steps/discord/servers.ts`, every time a step runs: the server has to
  be one of the streamer's active ones, and Discord says which server the
  channel or role is in. A message can be edited, deleted or given a thread
  only by the workflow that sent it.
- **Discord roles:** "Give a role" checks the role and asks for it
  (`requestWorkflowRole`); rest-api's job puts it on within about 20 seconds and
  keeps it. "Take a role off" ends what was asked first, then does it itself.
- **"The same person" in a wait** can be on the other platform: a chatter who
  has to press a button in Discord. The link they made themselves says who they
  are there (`modules/waits/match.ts`). When it can't be known, or the step has
  no message with that button, the run goes on as if the time ran out and the
  history says why.
- **Nothing happens twice after a lost answer:** when a call to Twitch breaks
  off (they have a 15 s limit), the retry first checks whether it did happen:
  polls and predictions at Twitch, chat among the messages the bot saw. Steps
  that can't be checked aren't tried again, and the history says so. A Discord
  message goes with a nonce, the same on every try, for 3 minutes at most
  (Discord forgets it after that); an event is looked up in the server; a thread
  or a forum post isn't tried again. Every step notes that it sends before it
  does (`once.ts` in `twitch/` and `discord/`), so this also holds when the
  engine stops halfway.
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
- **The daily purge** removes old run history and old workflow versions, and
  viewer values nobody touched for a year.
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
    camera/          turns a camera's live stats into camera events for workflows
    schedules/       the once-a-minute tick for "On a schedule" workflows
    state/           saved channel and viewer values (`@repo/user-state`)
    runs/            step executor, its worker and the places streamers share
    steps/           one handler per catalog action (command/, discord/, flow/, obs/, overlay/, queue/, quote/, state/, timer/, twitch/)
    waits/           what a run waits for, and moving it on when it happens
    definitions/     cached revisions and active triggers
    counts/          run and step totals for PostHog
    limits/          plan limits, per-minute run cap, loop guard
    maintenance/     retention, orphaned-run and plan-limit jobs
    timers/          messages the bot says by itself while a channel is live
    queue/           telling chat and workflows whose turn it is in the viewer queue
    health/          GET /health
  scripts/           send-test-event.ts
```

## Running it

- Redis must run with `appendonly yes` and `maxmemory-policy noeviction`.
  `infra/workflow-engine/docker-compose.yml` runs Redis and the engine
  together (build context the repo root). On the server the engine is an app in
  Dokploy, and Redis is `docker-compose.dokploy.yml` in the same folder: see
  "Workflow engine" in [the deploy guide](../../docs/dokploy-deploy.md).
- `bun run dev` uses the folder `/workflow-engine` of dev in Infisical.
- Several replicas can run side by side: every job is claimed by one worker.
- A restart skips no schedule: the last minute that was handled is kept in Redis,
  and the first tick after a start does the ones after it, up to 5 minutes back.

### Local test stack

`bun run stack:dev` starts this engine with all the other apps:
[`infra/dev-stack`](../../infra/dev-stack/README.md). There the engine uses the
Twitch bot's dev settings, plus a local ws-server key of its own that `up.sh` makes
in `.secrets/`. Redis runs with AOF and noeviction, and the bot queues real Twitch
events into it.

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
| `DISCORD_BOT_TOKEN` | Our Discord bot's token, for the steps in a streamer's Discord server. Optional: without it those steps fail with a clear reason ("Post to Discord" doesn't need it) |
| `WS_SERVER_URL` | ws-server, for overlay steps, test-run progress and the control feed; optional (off without it) |
| `WS_SERVICE_SIGNING_JWK` | The engine's own ws-server service key (scopes `broadcast`, `consumer`). Required in production; elsewhere those parts are off without it |
| `INFISICAL_KMS_URL`, `KMS_KEY_ID`, `KMS_CLIENT_ID`, `KMS_CLIENT_SECRET` | The same service key in Infisical KMS, in place of `WS_SERVICE_SIGNING_JWK` ([`@repo/service-token`](../../packages/service-token)) |
| `ASSET_CDN_URL` | The media library's CDN, optional. When set, a workflow's pictures must be the owner's own files there, or it won't run |
| `WORKER_CONCURRENCY` | Jobs per queue per process (default 20). One streamer gets about half of them for steps at most |
| `INFLUXDB_URL`, `INFLUXDB_TOKEN`, `INFLUXDB_ORG` | Metrics (bucket `workflow-engine`), optional |
| `POSTHOG_KEY`, `POSTHOG_HOST`, `POSTHOG_OPT_OUT_USER_IDS` | Run counts to PostHog, optional; only sent when `NODE_ENV` (or `APP_ENV`) is `staging` or `production` |
| `SENTRY_DSN_WORKFLOW_ENGINE` or `SENTRY_DSN`, `SENTRY_RELEASE` | Sentry, optional |
