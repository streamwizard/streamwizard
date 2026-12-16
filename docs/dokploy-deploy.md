# Dokploy deployment settings

All app Dockerfiles in this monorepo expect the **Docker build context to be the
repository root** (`.`), because they install the whole Bun workspace and copy
shared `packages/`. If an app's context is scoped to its own folder, `bun install`
fails to resolve the `@repo/*` workspace packages:

```
error: Workspace dependency "@repo/supabase" not found
Searched in "./*"
```

## Required settings per app

Two different Dokploy fields, on two different tabs, control the build root.
Both must point at the repository root, **not** the app folder:

| Tab            | Field               | Value                          |
| -------------- | ------------------- | ------------------------------ |
| Git / Provider | **Build Path**      | `/`                            |
| Build          | **Docker Context Path** | `.`                        |
| Build          | **Docker File**     | `apps/<app-name>/Dockerfile`   |

> ⚠️ The most common mistake: **Build Path** (Git/Provider tab) is left pointing
> at `/apps/<app-name>`. When that happens, Dokploy resolves the build context
> *and* the Dockerfile path inside the app folder, so `packages/` is never sent
> to the build and `bun install` fails with "Workspace dependency not found".
> Setting Docker Context Path alone does not fix it — check Build Path too.

Examples:

| App              | Docker File                          |
| ---------------- | ------------------------------------ |
| discord-bot      | `apps/discord-bot/Dockerfile`        |
| rest-api         | `apps/rest-api/Dockerfile`           |
| streamwizard-bot | `apps/streamwizard-bot/Dockerfile`   |
| ws-server        | `apps/ws-server/Dockerfile`          |
| web-overlay      | `apps/web-overlay/Dockerfile`        |
| web-streamwizard | `apps/web-streamwizard/Dockerfile`   |

The Dockerfile path is relative to the context root, so it keeps the
`apps/<app-name>/` prefix even though the context is `.`.

## How to confirm the context is correct

In the build log, check the context transfer near the top:

- ✅ Correct (repo root): `transferring context: <several> MB` and the
  `.dockerignore` load shows a few hundred bytes (the repo-root `.dockerignore`).
- ❌ Wrong (app folder): `transferring context: ~68 kB` and `.dockerignore`
  shows `2B` — the context is the app directory and `packages/` is missing.

## How many copies each app may run

Run every backend service as **one** copy unless this table says otherwise.
Dokploy may run old and new side by side for a few seconds during a deploy;
the apps below survive that, but not a second copy that stays.

| App | Copies | Why |
| --- | --- | --- |
| web-streamwizard, web-admin, web-overlay | Several | No state between requests. In-process caches and rate limits are per copy, so N copies allow N times each limit. |
| streamwizard-bot | Several, split by shard | Each copy needs its own `EVENTSUB_SHARD_IDS` out of `EVENTSUB_SHARD_COUNT`. A Twitch conduit shard follows the newest websocket, so two copies with the same shards keep taking it from each other and one goes silent. |
| rest-api | One | Its jobs (viewer counts, token checks, live-role sweep, backups, CMS schedule, asset reconcile) start in every copy, and the EventSub duplicate check is in memory. |
| ws-server | One | Overlay rooms live in memory: an event that reaches one copy never reaches overlays connected to the other. |
| discord-bot | One | Each copy would get every Discord event (activity counted twice, welcomes sent twice). At startup it frees all `platform_events` leases, so a second copy can post a log event twice. Several copies need Discord sharding first. |
| switcher (Rust, streamwizard-live repo) | One | Not deployed yet (2026-12-16): it must go out in the same release that drops the old `obs-auto-switcher` app, whose Dockerfile is gone. Timers live in memory; two copies would race conflicting scene switches. |
| alert-worker | One | A database lock stops two passes from overlapping, but two copies tick twice as often, so rules with `forTicks` fire sooner than set. |

Change this table in the same PR that makes an app safe for more copies.
