# alert-worker

Checks every few seconds if StreamWizard is healthy, and sends us a message when it isn't.

The rules themselves are in [`@repo/alerting`](../../packages/alerting). This app only runs them on a timer. When a rule fires, it saves the alert in the database and sends it to Discord, Telegram or both. The result of every health check goes to InfluxDB (`probe_result`: up or not, ready or not when the service says so, status and time it took).

## Run it

Copy `.env.example` here as `.env`, fill in Supabase and InfluxDB, then:

```bash
bun --hot src/index.ts
```

It answers on [localhost:8020/health](http://localhost:8020/health): `lastPassAt` is when the last check finished and `lastPassOk` whether it worked. web-admin shows both on `/alerts`. When no check finishes for 5 minutes the answer is a 503. On the team, with Infisical: `bun run dev`.

## Settings

All of them are in [`src/lib/env.ts`](./src/lib/env.ts). The ones you need:

| Variable | What it is |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | The database |
| `INFLUXDB_URL`, `INFLUXDB_TOKEN`, `INFLUXDB_ORG` | Where the metrics are |
| `ALERT_ENV` | `prod`, `staging` or `dev` |
| `TICK_SECONDS` | Seconds between two checks. Default 15 |

Discord, Telegram and the services to check are optional. Leave them out and that part is skipped.
