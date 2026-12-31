# @repo/metrics

Writes numbers about our services to InfluxDB, and reads them back for the admin graphs. How many requests, how fast, how many errors.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/metrics` | Write: `trackHttpRequest`, `markExpectedAnswer` (a 4xx or 5xx that is no error), `trackWsMessage`, `trackJobRun` and friends. Read: `runFluxQuery` and the ready-made queries. Reading is for servers only |
| `@repo/metrics/apps-model` | Types and helpers for the app pages, safe in the browser |
| `@repo/metrics/traefik-model` | The same for the traffic pages |

Without these settings, writing is switched off and the app runs as normal. Bucket names are in `src/buckets.ts`.

## Settings

| Variable | What it is |
|---|---|
| `INFLUXDB_URL` | Address of InfluxDB |
| `INFLUXDB_TOKEN` | Its token (secret) |
| `INFLUXDB_ORG` | Its organization, one per environment |

## Who uses it

Our servers write. `web-admin` and `@repo/alerting` read. `@repo/alerting` also writes the result of each health check (`probe_result`).
