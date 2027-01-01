# Telegraf on the Dokploy host

The one Telegraf for StreamWizard's web server. It collects:

- the host itself: CPU, memory, disk, network
- every container on it, tagged with its app and environment
- request traffic per app, from Traefik
- the Supabase platform metrics of the prod project

Everything goes to the prod InfluxDB org. web-admin's Apps page, its Supabase
panels and the alert rules read this data.

It replaces the Supabase-only Telegraf in the repo root. See
"Moving from the old Telegraf" below.

## What it collects

Host and containers every 30 seconds, Supabase every 60 seconds.

| Measurement | Bucket | What |
| --- | --- | --- |
| `server_cpu`, `server_mem`, `server_swap`, `server_system` | `webserver` | Host CPU, memory, swap, load and uptime |
| `server_disk`, `server_diskio` | `webserver` | Root filesystem usage, disk read and write counters |
| `server_net` | `webserver` | Host network counters per interface |
| `server_vmstat` | `webserver` | `oom_kill`: processes the kernel killed for memory, host-wide |
| `docker_container_cpu`, `_mem`, `_net`, `_blkio` | `webserver` | Usage per running container |
| `docker_container_status` | `webserver` | State, exit code, OOM flag, start and finish time, also for stopped containers |
| `docker_container_health` | `webserver` | Health status, only for images with a `HEALTHCHECK` |
| `docker_swarm` | `webserver` | Desired and running task count per service |
| `docker` | `webserver` | Engine totals: containers running, stopped, images |
| `traefik` | `webserver` | Requests, response time, bytes and status codes per app. See "Traefik request metrics" |
| `prometheus` | `supabase-platform` | Supabase's own metrics, metric name as the field key |

Container tags:

- `service`: swarm service name, or the container name for compose and plain
  containers. Does not change on a deploy.
- `app`: the monorepo app (`rest-api`, `web-overlay`, ...), a short name for
  shared infra, or the service name for anything else.
- `env`: `prod`, `staging`, `shared` or `other`.

Only `docker_container_status` and `docker_container_health` keep
`container_name`. A deploy replaces the container, and a per-container tag on
the usage measurements would start a new set of series each time.

Staging containers run on the same host, so they are collected too, with
`env=staging`, in the same bucket. Supabase metrics are prod only.

## Traefik request metrics

Telegraf scrapes Traefik's Prometheus endpoint at
`http://dokploy-traefik:8080/metrics`. Port 8080 is Traefik's internal port.
It is not published, so only containers on `dokploy-network` reach it.

Traefik only serves that endpoint when its static config has this block.
In Dokploy: **Web Server → Traefik → File System → `traefik.yml`**:

```yaml
metrics:
  prometheus: {}
```

A static config change needs a Traefik restart (**Web Server → Traefik →
Reload**). Every site behind Traefik drops for a few seconds, and open
WebSockets reconnect. Until it is done, Telegraf logs one scrape error per
30 seconds and everything else keeps working.

All of it lands in one measurement, `traefik`. The Prometheus metric name is
the field, Traefik's labels are tags:

| Field | Tags | What |
| --- | --- | --- |
| `traefik_service_requests_total` | `service`, `app`, `env`, `code`, `method`, `protocol` | Requests |
| `traefik_service_request_duration_seconds_bucket` | same, plus `le` | Response time histogram (0.1, 0.3, 1.2, 5 s). The alert rule `app.slow` needs the 1.2 s step |
| `traefik_service_request_duration_seconds_sum`, `_count` | same | For the average response time |
| `traefik_service_requests_bytes_total`, `traefik_service_responses_bytes_total` | same | Bytes in and out |
| `traefik_entrypoint_requests_total` | `entrypoint`, `code`, `method`, `protocol` | All requests, including the ones no router matched |
| `traefik_open_connections` | `entrypoint`, `protocol` | Open connections right now |

The values are counters since Traefik started. Take the derivative for a
rate; a Traefik restart resets them to zero.

`app` and `env` come from the same table as for containers. For a Dokploy
application the `service` tag is the swarm service name, the same value the
container metrics carry. Only apps with a domain show up here: bots and
workers have no web traffic.

## The app map

`apps.star` holds the table from service name to app and environment.
Dokploy's names carry neither, and a recreated application gets a new random
suffix. A service that is missing from the table shows up as `env=other`.
After adding or recreating an app in Dokploy, update its row and redeploy.

The Redis of the workflow engine is a compose stack per environment. It is known
by its compose service name, and the label `org.streamwizard.env` says which
environment it belongs to (`infra/workflow-engine/docker-compose.dokploy.yml`).

Find the current names with `docker service ls` on the host.

## Secrets

One value is set in Dokploy: `DOPPLER_TOKEN`, a service token for the
`streamwizard` project's `prd` config. `doppler run` reads these keys from it:

| Key | Used for |
| --- | --- |
| `INFLUXDB_URL`, `INFLUXDB_ORG` | InfluxDB connection |
| `INFLUXDB_TELEGRAF_TOKEN` | write token for `webserver` and `supabase-platform` |
| `SUPABASE_URL` | the metrics URL is built from it: `$SUPABASE_URL/customer/v1/privileged/metrics` |
| `SUPABASE_SECRET_KEY` | Basic auth password (the username is always `service_role`) |

`INFLUXDB_TELEGRAF_TOKEN` is the only new key.

## Deploy in Dokploy

1. Make the bucket and the token:
   `scripts/influx-setup.sh prod`. It prints a `streamwizard-prod-telegraf`
   token.
2. Put that token in Doppler's `prd` config as `INFLUXDB_TELEGRAF_TOKEN`.
3. New **Compose** service in Dokploy, source = the `streamwizard` repo,
   branch `main`, compose path `infra/telegraf/host/docker-compose.yml`.
4. Under **Environment**:

   | Key | Value |
   | --- | --- |
   | `DOPPLER_TOKEN` | service token for the `prd` config |
   | `DOCKER_GID` | only if `getent group docker` on the host is not `988` |

5. Deploy. No domain, no ports.

## Moving from the old Telegraf

The Dokploy application `streamwizard-telegraf-fc3qxa` runs the Supabase-only
Telegraf from the repo root, for prod.

1. Deploy this one and check that `pg_up` keeps arriving in the prod org's
   `supabase-platform` bucket. Both can run at the same time: they write the
   same series at the same timestamps, so nothing is counted twice.
2. Delete the old application in Dokploy.
3. Remove `Dockerfile`, `telegraf.conf` and `scrape-supabase.sh` from
   `infra/telegraf/`, and its row from `apps.star`.

## What it mounts, and why

- `/var/run/docker.sock` (read-only mount): container stats and state. Access
  to this socket is root on the host, whatever the mount flag says. Treat this
  container like a root process.
- `/` at `/hostfs` (read-only): host `/proc` and `/sys` for CPU, memory and
  disk, and the root filesystem for disk usage.

The container runs as the `telegraf` user with the host's docker group, so it
only reads what is world-readable on the host.

## Check it works

- Container logs: no `E!` lines after the first 60 s.
- Bucket `webserver`: `server_cpu`, and `docker_container_mem` with
  `env == "prod"` and `env == "staging"`.
- Bucket `supabase-platform`: `_field == "pg_up"`.
- A container with `env == "other"` whose name starts with `streamwizard-` or
  `app-` is missing from `apps.star`.

A failed Supabase scrape logs nothing. It shows as `pg_up` no longer
arriving, which alert rule `supabase.scrape_silent` picks up.

## Run locally

```bash
docker build -t sw-host-telegraf infra/telegraf/host
docker run --rm --memory 256m --init \
  --user "telegraf:$(stat -c %g /var/run/docker.sock)" \
  -e DOPPLER_PROJECT=streamwizard -e DOPPLER_CONFIG=dev \
  -e DOPPLER_TOKEN="$(doppler configure get token --plain)" \
  -e INFLUXDB_TELEGRAF_TOKEN=unused \
  -e HOST_PROC=/hostfs/proc -e HOST_SYS=/hostfs/sys -e HOST_MOUNT_PREFIX=/hostfs \
  -v /:/hostfs:ro -v /var/run/docker.sock:/var/run/docker.sock:ro \
  sw-host-telegraf telegraf --test   # print one gather, write nothing
```

A personal CLI token is not tied to a config, so `DOPPLER_PROJECT` and
`DOPPLER_CONFIG` pick one.

On a machine that is not a swarm manager, `--test` prints one
`getting service list failed` error. That is the `docker_swarm` measurement
and is expected there.
