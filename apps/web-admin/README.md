# web-admin

The dashboard we use to run StreamWizard. It's for the team, not for streamers. If you're new here, you probably don't need this one.

## What's in it

- **Health:** the database, the API, Twitch events, live connections, alerts and backups.
- **Servers:** cloud OBS and ingest servers, apps and virtual machines.
- **People:** users, plans and access, and the diagnostics they send from the Live app.
- **Content:** the blog, the guides, the Discord server and the widget library.

The graphs use [`@repo/metrics`](../../packages/metrics) for the numbers, and [React Flow](https://reactflow.dev) to draw the maps. How sign-in and each page work is in [docs/web-admin.md](../../docs/web-admin.md).

## Environment

Every variable is in [`src/lib/env.ts`](./src/lib/env.ts). `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (optional) also has to reach the Docker build: it keeps server action ids the same, so a tab that was already open still works after a deploy. Setup is in [`docs/dokploy-deploy.md`](../../docs/dokploy-deploy.md).

## Run it

It needs more keys than the other apps, InfluxDB included. On the team, with Doppler, in the main folder:

```bash
bun dev:admin
```

Open [localhost:3003](http://localhost:3003).

## Test it

`bun run test` runs the unit tests. The editor also has browser tests, which need a local Supabase: [e2e](./e2e/README.md).
