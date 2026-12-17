# workflow-engine

Runs streamers' workflows: takes events off the queue, finds the workflows
they trigger, and runs each workflow's steps one job at a time. Built on
BullMQ (Redis) for queues, retries and delays; Supabase holds the
definitions, run history, step log and plan limits.

## How it fits together

```
producer (test script now; the bot from SW-555) ──► workflow-events queue
workflow-events worker (intake) ──► finds triggers, applies limits, writes the run row, queues step 1
workflow-steps worker (executor) ──► runs one step, logs it, queues the next (or a delayed wait)
workflow-maintenance worker ──► daily retention purge and orphaned-run cleanup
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
  `workflow_plan_limits` (cached 60 s); the per-minute counter and the loop
  guard (ids of chat messages we sent, chain depth) live in Redis.

## Internal structure

Organized by domain, following [`backend-services.md`](../../.claude/rules/architecture/backend-services.md).

```
src/
  index.ts           process handlers, metrics, /health server, shutdown
  app.ts             wiring: queues, intake, executor, workers, HTTP app
  lib/               env, Redis connections, queue options
  modules/
    intake/          event → matching workflows → run rows and first steps
    runs/            step executor and its worker
    steps/           one handler per catalog action (twitch/, flow/)
    definitions/     cached revisions and active triggers
    limits/          plan limits, per-minute run cap, loop guard
    maintenance/     retention and orphaned-run jobs
    health/          GET /health
  scripts/           send-test-event.ts
```

## Running it

- Redis must run with `appendonly yes` and `maxmemory-policy noeviction`.
  `infra/workflow-engine/docker-compose.yml` runs Redis and the engine
  together (Dokploy compose deploy, build context the repo root).
- `bun run dev` runs under Doppler config `dev_workflow_engine`.
- Several replicas can run side by side: every job is claimed by one worker.

### Local test stack

`infra/workflow-engine/docker-compose.dev.yml` runs Redis, a local InfluxDB
(org `streamwizard-dev`, bucket `workflow-engine`) and the engine from source
with hot reload. Supabase stays the local Supabase on the host. Secrets come
from Doppler, including `WF_SUPABASE_URL` (root `dev` config: how the
container reaches local Supabase on the host); the file's header has the
commands. Published on 127.0.0.1: engine 8040,
Redis 6381, InfluxDB 8087, RedisInsight 5540 (`--profile tools`).

### Test event

`bun run send-test-event -- --user <user uuid> --broadcaster <twitch id>`
saves a "raid → no-op" workflow for the user (or uses `--workflow <id>`),
queues a fake raid and prints the finished run with its step log.

## Env

| Var | Purpose |
|-----|---------|
| `PORT` | HTTP port for `/health` (default 8040) |
| `REDIS_URL` | `redis://:password@host:6379` |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Service-role Supabase client |
| `TOKEN_ENCRYPTION_KEY` | Decrypts streamers' Twitch tokens (`@repo/twitch-api`) |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | Twitch app credentials |
| `WORKER_CONCURRENCY` | Jobs per queue per process (default 20) |
| `INFLUXDB_URL`, `INFLUXDB_TOKEN`, `INFLUXDB_ORG` | Metrics (bucket `workflow-engine`), optional |
| `SENTRY_DSN_WORKFLOW_ENGINE` or `SENTRY_DSN`, `SENTRY_RELEASE` | Sentry, optional |
