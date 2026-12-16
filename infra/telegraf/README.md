# Telegraf — Supabase platform metrics

Scrapes one Supabase project's privileged-metrics endpoint and writes it into
the `supabase-platform` bucket of that environment's InfluxDB org, next to the
app metrics. Deploy it once
per environment: once with the prod Doppler config, and once with staging if
you want staging metrics too. web-admin's Supabase platform panels and alert
rules 25–28 read this data.

**Being replaced.** [host/](host/README.md) is one Telegraf for the whole
Dokploy host: host and container metrics plus this Supabase scrape. The files
in the repo root stay until the old Dokploy application is deleted.

Lived in its own `streamwizard/telegraf` repo from July to December 2026
(before that `docker/monitor-vps/telegraf`, removed in b8eca793).

## Deploy in Dokploy

1. New **Application**, source = the `streamwizard` repo, branch `main`.
2. Build type **Dockerfile**, Dockerfile path `infra/telegraf/Dockerfile`,
   build context `infra/telegraf`.
3. Under **Environment**, set one var: `DOPPLER_TOKEN`, a service token for
   the `streamwizard` project's `prd` config (or `stg` for staging).
4. No ports, no domain, no volumes needed.

Don't bind-mount `telegraf.conf` or the scrape script. They're baked into the
image. A missing bind-mount source makes Docker create an empty root-owned
directory in its place.

## Secrets it reads

All of these already exist in the root `prd` and `stg` Doppler configs.
Nothing new to add.

| Key | Used for |
| --- | --- |
| `INFLUXDB_URL`, `INFLUXDB_TOKEN` | InfluxDB connection |
| `INFLUXDB_ORG` | target org (`streamwizard-prod` / `streamwizard-staging`); the bucket is always `supabase-platform` |
| `SUPABASE_URL` | the metrics URL is built from it: `$SUPABASE_URL/customer/v1/privileged/metrics` |
| `SUPABASE_SECRET_KEY` | Basic auth password (the username is always `service_role`) |
| `SUPABASE_METRICS_URL` | optional override, only needed if `SUPABASE_URL` is ever a custom domain |

## Check it works

- Container logs: no `E!` lines after the first 60 s tick.
- In InfluxDB: `_measurement == "prometheus"` with `_field == "pg_up"` shows
  up in the environment's bucket.

## Run locally

```bash
docker build -t sw-telegraf infra/telegraf
docker run --rm -e DOPPLER_TOKEN="$(doppler configure get token --plain)" \
  sw-telegraf telegraf --test   # print one scrape, write nothing
```

Without Doppler, pass the keys above directly with `--env-file .env`
(see `.env.example`) and override the entrypoint:
`--entrypoint /entrypoint.sh`.
