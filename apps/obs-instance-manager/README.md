# obs-instance-manager

Runs on every cloud OBS server. It starts, stops and watches the OBS containers of our users.

Each container runs a headless OBS Studio instance (Xvfb, NVIDIA GPU, Selkies viewer) and is owned by a single StreamWizard user. This program also streams per-container and host resource metrics in real time over SSE.

Instance containers publish no ports to the host at all: the Selkies viewer
and the OBS websocket are reached by proxying through this API itself
(`/instances/:id/selkies/`, `/instances/:id/obsws`) over a Docker-internal
network. The only port a node exposes is the API's own (`3000`), bound to
loopback and to the node's Tailscale address, never the LAN or a public
interface. Browsers and the panel apps reach it through a Cloudflare Tunnel
running on the node (`cloudflared` origin `http://localhost:3000`, hostname
set as the node's `api_url` in web-admin); tailnet hosts such as the alert
worker reach it over Tailscale. Tailscale is also what lets the OBS
containers pull SRT from an ingest node.

## Setting up a new node

`scripts/install.sh` provisions a fresh Ubuntu host end to end (Docker, the
NVIDIA Container Toolkit, Tailscale, the `obs-net` Docker network, ufw rules,
the [firewall of the instances](#instance-networks), and a dedicated `obs`
service account):

```bash
sudo bash scripts/install.sh --start
```

A node never gets a copy of this source. The installer fetches just
`docker-compose.yml`, `.env.example` and two scripts from GitHub into
`/opt/obs-instance-manager` and pulls the prebuilt API image from GHCR
(`ghcr.io/streamwizard/obs-instance-manager`), which CI builds
(see `.github/workflows/obs-node-images.yml`): `:latest` from the `production`
branch, `:edge` from `staging`. Pass `--ref=staging` to install a staging node:
it fetches the files from that branch and sets the manager image to `:edge`.

By default it only opens SSH to your auto-detected LAN network (override with
`--ssh-cidr`), allows the API port in on `tailscale0` only, and expects you
to fill in `.env` by hand afterward: `NODE_ID`, `NODE_API_KEY`,
`REST_API_URL`, `GPU_BUSID` (see [GPU bus id](#gpu-bus-id)), `S3_ENDPOINT`,
`S3_BUCKET`, `S3_REGION` and `TAILSCALE_IP`. `--start` refuses to start the
stack while one of these is blank. Pass `--tailscale-authkey`
to have it join the tailnet for you in this manual mode. To link the node to
the panel instead (the claim handshake in `docs/PANEL_INTEGRATION.md`), pass
`--rest-api-url` and `--token`: the script links itself, joins
Tailscale with a key the panel mints, and reports its Tailscale IP back so
the panel knows where to reach it. It refuses `--start` until the node has a
Tailscale IP, since `docker-compose.yml` binds the API to that address. It
also points systemd-resolved at Cloudflare DNS and, on request, gives the
primary NIC a static address via netplan: pass `--static-ip=10.0.0.5/24`
(and `--gateway=` if the current default route isn't right), or answer the
question it asks on the terminal (`--no-prompt` skips it for unattended
runs). The static address is applied as the very last step because a changed
address drops your SSH session. Run `scripts/install.sh --help` for all
options.

This requires GPU passthrough already configured at the hypervisor level (the
script checks `lspci` and exits if no NVIDIA GPU is visible). The NVIDIA
driver itself is installed when missing: `ubuntu-drivers install` picks the
recommended package (override with `--nvidia-driver=nvidia-driver-550`, or
`--skip-nvidia-driver` to fail instead). The kernel module only loads after
a reboot, so the box reboots once and the install resumes by itself through
a oneshot systemd unit with the same arguments; follow it with
`tail -f /var/log/streamwizard-install.log`. Secure Boot must be off, since
an unattended run can't enrol a MOK key for the module.

### After linking a node

The claim flow writes `PANEL_ORIGIN=*` to `.env`. Replace it with the origins
of the web app and web-admin that use this node (see
[Environment variables](#environment-variables)) and recreate the `api`
container, or both apps show the Selkies viewer without its controls:

```bash
sudo -u obs bash -c 'cd /opt/obs-instance-manager && docker compose up -d --no-deps api'
```

### Updating a node

A node runs two images, and they update separately.

**The manager** (`obs-instance-manager`) can be updated while people
stream. Their OBS containers keep running; the viewer and the OBS websocket
drop until the new manager is up:

```bash
sudo -u obs bash -c 'cd /opt/obs-instance-manager && docker compose pull api && docker compose up -d --no-deps api'
```

It runs the tag in `OBS_IMAGE_TAG`: blank is `:latest` (production), `edge` is
what `--ref=staging` installs. To pin the manager to one build, set the
variable in `/opt/obs-instance-manager/.env` to a tag CI published (e.g.
`OBS_IMAGE_TAG=sha-abc1234`) and run the command above. To follow releases
again, make it blank, or `edge` on a staging node.

**The OBS image** (`obs-cloud-container`) is used by every instance and by
`gpu-xserver`, the X server they all render through. `OBS_IMAGE_TAG` does not
apply to it:

- Both use `OBS_INSTANCE_IMAGE`. Blank is
  `ghcr.io/streamwizard/obs-cloud-container:latest` (production);
  `--ref=staging` installs `:edge`. To hold a node on one build, set it in
  `.env` to the full image name with a `sha-` tag, then recreate the `api`
  container. A staging node installed before this setting covered
  `gpu-xserver` needs two things, when no instance on it is running: the new
  `docker-compose.yml` (no image update brings it), and the line
  `OBS_INSTANCE_IMAGE=ghcr.io/streamwizard/obs-cloud-container:edge` in `.env`.
- The manager pulls it every time it creates or starts an instance, so
  instances get a new release without anyone updating the node.
- `gpu-xserver` keeps its image until compose recreates it.

> **Recreating `gpu-xserver` stops every stream on the node.** OBS crashes in
> every running instance when its X server goes away. A `docker compose up -d`
> without a service name recreates `gpu-xserver` as soon as the node has a
> newer build of its image or `OBS_INSTANCE_IMAGE` changed, and starting an
> instance is enough to download a newer build. The manager restarts the
> crashed instances only when it saw both the X server and the instances stop,
> and the same command can restart the manager too.

So update the whole stack only when no instance on the node is running:

```bash
sudo -u obs bash -c 'cd /opt/obs-instance-manager && docker compose pull && docker compose up -d'
```

A plain restart or host reboot keeps the images `api` and `gpu-xserver` already run.

**The [firewall of the instances](#instance-networks)** is a host rule, so no
image update brings it. On a node installed before it existed, or for a newer
version of the rules, update the manager first and then run:

```bash
cd /opt/obs-instance-manager
sudo curl -fsSLO https://raw.githubusercontent.com/streamwizard/streamwizard/production/apps/obs-instance-manager/scripts/instance-firewall.sh
sudo bash instance-firewall.sh install
```

This interrupts nobody. An instance that was already running keeps its old
network, which the rules don't match, until its next stop and start.

### Removing a node

`scripts/uninstall.sh` reverses `install.sh`: it stops the stack, removes the
OBS containers/images, the `obs-net` network and the instance firewall, deletes `/data/obs-configs`,
`/data/obs-plugins` and `/opt/obs-instance-manager`, and removes the `obs`
service account. The installer drops a copy at
`/opt/obs-instance-manager/uninstall.sh`, so teardown needs no network access.

```bash
sudo bash scripts/uninstall.sh
```

By default it leaves Docker, the NVIDIA Container Toolkit, Tailscale, and ufw
installed (other things on the host may depend on them). Pass
`--purge-docker`, `--purge-nvidia-toolkit`, `--purge-tailscale`,
`--remove-ufw-rule`, `--remove-dns`, and/or `--disable-ufw` (or `--all` for
all six) to fully reset a host back to a pre-`install.sh` state, useful when
testing the installer itself. `--remove-static-ip` (never part of `--all`,
since the address may change under your SSH session) drops the netplan file
`--static-ip` wrote. Run `scripts/uninstall.sh --help` for all options; it
always asks for confirmation first unless `--yes` is given.

## Prerequisites

- [Bun](https://bun.sh) (v1.3+), only needed for local dev outside Docker
- Docker, with the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) installed and the `nvidia` runtime registered with the Docker daemon
- `nvidia-smi` available on the host running this API (used directly via the CLI for GPU metrics)
- [cAdvisor](https://github.com/google/cadvisor) running on the host, used for per-container CPU/RAM metrics (see below)

`scripts/install.sh` handles all of the above.

## Running everything with Docker Compose

The included `docker-compose.yml` pulls the prebuilt API image and runs it alongside cAdvisor: this is the recommended way to run on the host.

```bash
cp .env.example .env
# fill in .env: NODE_ID, NODE_API_KEY, REST_API_URL, GPU_BUSID, S3_ENDPOINT,
# S3_BUCKET, S3_REGION and TAILSCALE_IP
docker compose up -d
```

In a checkout, `docker-compose.override.yml` sits next to `docker-compose.yml`
and adds `build: .` back to the `api` service, so `docker compose up -d --build`
still builds from local source for development. Compose merges that file
automatically and only ever finds it in a checkout: nodes receive just
`docker-compose.yml`, so they always run the prebuilt image.

This starts:

- **`api`**: the REST API, from `ghcr.io/streamwizard/obs-instance-manager` (built from the included `Dockerfile`), with the host's Docker socket mounted (so it can manage sibling OBS containers) and GPU access passed through (`gpus: all`) for `nvidia-smi`. It joins both the internal-only `internal` network (to reach cAdvisor) and `obs-net` (to reach the instance containers it creates).
- **`cadvisor`**: used for per-container CPU/RAM metrics. It sits on an internal-only `internal` Docker network shared with `api` and has no port published to the host: only the `api` container can reach it, at `http://cadvisor:8080` (already wired up via the `CADVISOR_URL` env var in the compose file).

Requirements on the host: Docker with the NVIDIA Container Toolkit installed (so `gpus: all` and `nvidia-smi` work inside the `api` container), `nvidia-smi`-capable drivers installed on the host itself, and the `obs-net` Docker network created (`docker network create obs-net`: `scripts/install.sh` does this for you).

GPU/VRAM metrics are unaffected by any of this: cAdvisor has no per-process GPU support, so VRAM-per-container still comes from cross-referencing `nvidia-smi --query-compute-apps` PIDs against each container's process list (via Docker `top`), run directly inside the `api` container.

## Running the whole stack on a dev box (WSL2 + Docker Desktop)

Runs the manager against the local StreamWizard stack (local Supabase,
rest-api, web panel) with instance containers that use the box's NVIDIA GPU
directly. Every setting below defaults to the production value.

> **The instance image for this is not in this repo.** These steps need an
> `obs-cloud-container-local:selkies` image that understands `OBS_GL_MODE`.
> `infra/obs-cloud-container` builds `obs-cloud-container:latest`, which always
> renders through `gpu-xserver` and exits when that isn't there.

WSL2 has no NVIDIA DRM driver, so the shared `gpu-xserver` (real Xorg +
VirtualGL) cannot run. Instances get the GPU directly instead and OBS renders
through Mesa's d3d12 driver (`/dev/dxg`); NVENC works as usual. The Selkies
viewer stream is CPU x264, as in production.

1. Tag your local instance image `obs-cloud-container-local:selkies`, or set
   `OBS_INSTANCE_IMAGE` in `.env.local` (written in step 3) to its name.
   `scripts/local/up.sh` stops when Docker doesn't have it.
2. Start local Supabase and rest-api
   (`supabase start`, `cd apps/rest-api && bun run dev`).
3. Link this box as a node and write `.env.local`:
   `scripts/local/register-node.sh --park-other-nodes`.
4. Start the manager: `scripts/local/up.sh` (API on `http://localhost:3100`).
   `scripts/local/up.sh logs -f api` follows its logs.

| Variable | Production default | Local | Meaning |
|---|---|---|---|
| `OBS_INSTANCE_IMAGE` | `ghcr.io/streamwizard/obs-cloud-container:latest` | `obs-cloud-container-local:selkies` | Instance image. |
| `OBS_GPU_MODE` | `xserver` | `direct` | `xserver`: VirtualGL on `gpu-xserver`, bwrap jail. `direct`: GPU handed to the container, no jail privileges. |
| `OBS_GL_MODE` | (n/a) | `d3d12` | Direct mode only: `d3d12` (WSL2 GPU, mounts `OBS_WSL_LIB_DIR`, default `/usr/lib/wsl`) or `software`. |
| `SELKIES_*` | | | Forwarded to every instance's Selkies, overriding the defaults in `src/clients/instance-spec.ts`. `SELKIES_BASIC_AUTH_PASSWORD` is ignored: each instance gets its own. |
| `ALLOW_MISSING_STREAM_KEY` | `false` | `true` | Boot without a Twitch stream key instead of refusing. Never on a real node. |

## Running without Docker Compose

If you'd rather run the API directly with Bun and cAdvisor as a separate container:

```bash
docker run \
  --volume=/:/rootfs:ro \
  --volume=/var/run:/var/run:ro \
  --volume=/sys:/sys:ro \
  --volume=/var/lib/docker/:/var/lib/docker:ro \
  --volume=/dev/disk/:/dev/disk:ro \
  --publish=8080:8080 \
  --detach=true \
  --name=cadvisor \
  gcr.io/cadvisor/cadvisor:v0.55.1@sha256:3de2bd5203120b866d74a9b283b2ffb8ec382fbf9dc321814700c6ea6f44ec57
```

Set `CADVISOR_URL` (default `http://localhost:8080`) if it's reachable somewhere other than localhost.

## Setup

```bash
bun install
cp .env.example .env
# fill in .env: NODE_ID, NODE_API_KEY, REST_API_URL, S3_ENDPOINT, S3_BUCKET
# and S3_REGION
```

## Database schema

The `obs_nodes` and `obs_instances` tables come from `supabase/migrations/20260623000000_obs_instances.sql` at the repo root. Migrations run by hand only on the local database; CI runs them on staging and production.

RLS is on for both. `obs_nodes` is service-role only; owners can read their own `obs_instances` rows, without the columns that hold credentials, and only the server changes or deletes them. There is no default node: a host gets its `obs_nodes` row when it is added in web-admin, and fills in its own `gpu_bus_id` when it claims it.

For multi-node setups, see `docs/PANEL_INTEGRATION.md`: it documents the
node-claim handshake.

### GPU bus id

`gpu_bus_id` and `GPU_BUSID` in `.env` hold the GPU's address the way Xorg wants it: `PCI:<bus>:<device>:<function>` in decimal. `nvidia-smi` prints it in hex as `<domain>:<bus>:<device>.<function>`, so convert it:

```bash
nvidia-smi --query-gpu=pci.bus_id --format=csv,noheader
# 00000000:0A:10.0  ->  PCI:10:16:0
```

`install.sh` does this for you when it links the node to a panel. In a manual setup, fill in `GPU_BUSID` yourself: while it is blank, `gpu-xserver` looks for the GPU at `PCI:0:16:0`.

## Running the dev server

```bash
bun run start
```

The server listens on `PORT` (default `3000`) and logs the port on startup.

## Environment variables

| Variable | Description |
|---|---|
| `NODE_ID` | The `obs_nodes.id` row this process represents. Required: every instance-manager process serves exactly one node. |
| `NODE_API_KEY` | This node's key for authenticating to `streamwizard-api` (issued by the panel at claim time). To replace it, use **Key** on web-admin's `/obs?tab=manage`: it gives a command that changes this line and restarts only the `api` container |
| `REST_API_URL` | Base URL of the panel's `streamwizard-api` |
| `S3_ENDPOINT` | Endpoint of the bucket with OBS configs and plugins. Required: the manager doesn't start without it. No keys: temporary credentials come from rest-api |
| `S3_BUCKET`, `S3_REGION` | That bucket and its region |
| `GPU_BUSID` | Read by `docker-compose.yml` for `gpu-xserver`, not the app. See [GPU bus id](#gpu-bus-id) |
| `TAILSCALE_IP` | Read by `docker-compose.yml`, not the app: the address the API port is bound to, next to loopback |
| `PORT` | Port the API listens on (default `3000`) |
| `OBS_IMAGE_TAG` | Read by `docker-compose.yml`, not the app. The tag of the manager image: blank is `:latest`, `sha-<short>` pins one build. It does not change the OBS image |
| `OBS_INSTANCE_IMAGE` | Full name of the image instances and `gpu-xserver` run (default `ghcr.io/streamwizard/obs-cloud-container:latest`), pulled every time an instance is created or started |
| `OBS_INSTANCE_PIDS_LIMIT` | Most processes and threads one instance may have at a time (Docker's `PidsLimit`), a whole number above 0. Applies to containers created after the manager starts with it set. Default: not set, which leaves Docker's default of no limit |
| `OBS_SETTINGS_LIMIT_MB` | Room for one instance's settings folder (OBS and browser storage), on top of its media quota (default `2048`). See [Disk space](#disk-space) |
| `OBS_DISK_RESERVE_MB` | Free space the node keeps. Below it, instances over their limit are stopped (default `10240`) |
| `CADVISOR_URL` | Base URL of the cAdvisor instance used for container CPU/RAM metrics (default `http://localhost:8080`) |
| `OBS_NETWORK` | Base name of the Docker networks: each instance gets its own bridge network `<OBS_NETWORK>-<instanceId>`, joined by this manager, so instances cannot reach each other. The manager also stays on `<OBS_NETWORK>` itself (default `obs-net`) |
| `OBS_CONFIG_BASE` | Folder on the host with each instance's local config and media (default `/data/obs-configs`). See [Saved OBS config](#saved-obs-config) |
| `PLUGINS_PATH` | Folder on the host with the OBS plugins (default `/data/obs-plugins`) |
| `OBS_TEMPLATES_PREFIX`, `OBS_DEFAULT_TEMPLATE` | Where the config templates are in the bucket (default `obs-templates/`) and which one is used when none is named (default `default`) |
| `OBS_WEBSOCKET_PORT` | OBS websocket port written into a config that has none (default `4455`) |
| `INFLUXDB_URL`, `INFLUXDB_TOKEN`, `INFLUXDB_ORG` | Where node and instance metrics are written. All three must be set, or no metrics are written |
| `NODE_CACHE_TTL_MS`, `NODE_CACHE_ERROR_BACKOFF_MS`, `INSTANCE_CACHE_TTL_MS`, `INSTANCE_CACHE_ERROR_BACKOFF_MS` | How long the node's own row and its instance list are cached. Leave unset (see `.env.example`) |
| `DEBUG` | Debug log scopes. Default: none |
| `SENTRY_DSN` | Where errors go: crashed instances, Docker calls that fail, and everything else logged as an error, with the node's id. Default: nowhere |
| `APP_ENV` | `production`, `staging` or `development`: the environment those errors are filed under. Needed with `SENTRY_DSN`; without it Sentry stays off and the log says so |
| `OBS_SHARED_CONTAINERS` | Comma-separated containers joined to every instance network, so the OBS plugin can reach them (e.g. `net,ingest`). Default empty |
| `OIM_CONTAINER_ID` | This manager's container id or name, joined to every instance network. Default: the hostname (the container's short id in Docker) |
| `PANEL_ORIGIN` | Comma-separated origin(s) of the StreamWizard apps that call this node from a browser, e.g. `https://streamwizard.org,https://admin.streamwizard.org`. Used for CORS, and as the only origins that may frame the Selkies viewer and pair with its relay. Default `*`: CORS stays open, but the viewer relay refuses to pair, so the apps show the viewer without their controls. Set it on every node |

### Crash recovery

The manager keeps `obs_instances` in line with what the containers do (`src/services/docker/`):

- **While it runs** it follows Docker's event stream. A container that exits with 0 or 143 is marked `stopped`, any other exit `error`, and its config is saved to S3. After a dropped stream it asks Docker for everything since the last event.
- **Every minute** it compares the `running` rows with Docker, so a death that couldn't be saved (rest-api was down) is still handled.
- **When `gpu-xserver` dies**, instances that crash within 15 seconds of it are started again 25 seconds after it is back. One that doesn't start is tried 5 times, 30 seconds apart.
- **At boot** it starts every instance again whose row says `running` but whose container is gone or exited, for example after a node reboot. If `gpu-xserver` has just started too, it waits for that first. A container that exited with 0 (OBS was closed from the inside) is marked `stopped` instead.

Each of these writes an `obs_instance_event` point (`crash`, `stopped`, `auto_restarted`, `restart_failed`) that the alert rules read.

### Instance networks

Each instance container is on its own bridge network, `<OBS_NETWORK>-<instanceId>`, so one instance cannot reach another's ports. The manager and the `OBS_SHARED_CONTAINERS` join every instance network. They rejoin at boot, and again whenever one of them is restarted.

On the node, the interface of such a network is called `br-obs-<first 8 characters of the instance id>`. `scripts/instance-firewall.sh` puts rules on those interfaces; the installer runs it. From an instance:

- **Open:** the public internet, DNS (port 53, whichever resolver the node uses), the ingest on the tailnet (UDP 9000 and 9010 for SRT, 7001 for the plugin), and the containers on its own network.
- **Closed:** every other private address (LAN, tailnet, link-local, other containers) and the node itself. A browser source with such an address stays empty.

The rules are in their own nftables table, `streamwizard_obs`. Docker, ufw and Tailscale don't touch it, so a Docker restart changes nothing. The unit `streamwizard-obs-firewall` loads it at every boot before Docker starts.

```bash
sudo nft list table inet streamwizard_obs                              # what is loaded
sudo bash /opt/obs-instance-manager/instance-firewall.sh remove        # take it off
sudo python3 scripts/instance-firewall.test.py                         # from a checkout: test the rules with real packets
```

An ingest on another address or port needs a change at the top of the rules, in `instance-firewall.sh`: OBS can't pull its feed otherwise. The same goes for a `REST_API_URL` on a private address, which the plugin in the instance calls.

### Saved OBS config

An instance's config and media live in S3 and are copied to `OBS_CONFIG_BASE/<instanceId>` while it runs. A pull downloads the plan template and then the user's files to `.pull-<instanceId>`, and renames that to `<instanceId>` only when everything is there. So `<instanceId>` always holds a complete config, and only that dir is ever pushed back (every 5 minutes, at a stop, after a crash, and before the next pull if it was left behind). A dir is renamed to `.removed-<instanceId>` before it is deleted. Both dot dirs are safe to delete when no start or stop is running.

A request to S3 fails when connecting takes 10 seconds, or when nothing moves for 60 seconds. A large file over a slow line may take as long as it needs (`src/clients/s3-timeouts.ts`). A request that got no answer is tried three times, so a start can take about three minutes to fail.

A pull also writes `.sync-manifest.json`. A dir with an `obs-studio/` but no readable manifest came from something else: a start that was cut off, or a blank dir Docker made for a container started by hand. It is never pushed or booted from. An autosave skips it with a warning, and the next start or stop moves it to `.set-aside-<instanceId>`, without the stream key. Only the newest one is kept, until the instance is deleted. Nothing reads it: look there by hand if a user misses changes, and copy files back into the instance's S3 folder while it is stopped.

### Video settings

The profile (resolution, frame rate, encoder) comes from the plan's template at every start and is never saved. While OBS runs, the manager compares resolution and frame rate with what OBS started with, every minute (`src/services/obs/plan-video.ts`). Raised settings are put back when the user isn't live. During a stream they stay, with a warning in the log, and are put back after it. Lower settings stay.

### Disk space

Every instance on a node writes to the same disk. An instance may use its media quota (`storage_quota_mb`) plus `OBS_SETTINGS_LIMIT_MB`. The manager checks this, not the file system (`src/services/storage/disk-check.ts`):

- **Every 15 seconds** it reads the free space. Below `OBS_DISK_RESERVE_MB`, or with fewer than 5% of the inodes free, it measures the instance folders and stops the ones over their limit, the biggest excess first, until enough space comes back. A stop saves the config to S3 and deletes the folder. The other instances keep running.
- **Every 5 minutes** it measures them anyway and logs a warning for each one over its limit. An instance over its limit on a node with enough space is not stopped.

A stop writes an `obs_instance_event` point `stopped` with reason `disk_limit`. When the disk is short and nobody is over the limit, nothing is stopped: the `obs.disk_full` alert is the signal to clean up. Set the reserve with room for what instances write between two checks.

### Instances deleted while the node was down

Every hour the node compares its containers and config dirs with rest-api's list of its instances (`src/services/instances/orphan-sweep.ts`). One that has been missing from that list for a whole day is removed, the container and all its dirs. When rest-api doesn't answer nothing is removed, and neither when it knows none of several instances here: that is logged as an error, because then the node is likelier talking to the wrong environment.

## API reference

All `/instances`, `/metrics` and `/admin` REST routes require `Authorization: Bearer <node token>`. A node token is a 60-second Ed25519 JWT that web-admin or web-streamwizard signs for one call: `aud` is this node's id, `scope` is the one action it allows (`instances:control`, `files`, `ws-ticket`, `admin:instances`, ...) and `iid` names the instance on any route with an `:id`. The node verifies it with the public keys it gets from `GET /api/obs-nodes/me` (one key set per environment, so a new node needs no extra config). Each key carries `svc` (`web-admin`, `web-streamwizard` or `rest-api`), and a token is refused when its role or scope is not one that signer may issue (`packages/node-token/src/policy.ts`): only web-admin signs admin tokens, and rest-api only `instances:control`, `instances:delete` and `obs:command`. A token for another node, another scope or another instance is refused (`401`/`403`). `/admin` routes also need `role: "admin"` in the token and the admin role in `user_roles`.

A Supabase session JWT is not accepted: every call needs a node token.

WebSocket upgrades (obs-websocket, the admin metrics stream) can't send headers, so they use a 30-second single-use `?ticket=` from the matching `POST .../ws-ticket` route instead. The Selkies viewer carries its ticket in the URL fragment (see below).

### `GET /health`

- **Auth:** none
- **Response:** `{ "ok": true, "timestamp": "<ISO 8601>" }`

### `GET /instances`

- **Auth:** required
- **Response:** array of the user's instances, each with a live `docker_status` field (`running` / `stopped` / `not_found`) merged in.

### `GET /instances/:id`

- **Auth:** required
- **Response:** the instance (only if owned by the caller) with a live `docker_status` field. `404` if not found or not owned by the caller.

### `POST /instances`

- **Auth:** required
- **Body:** `{ "subscription_id": string, "obs_ws_password": string, "template"?: string }`. `subscription_id` is the uuid of the user's Cloud OBS subscription. The resolution and the limits come from its plan, and the plan's own config template wins over `template`.
- **Behavior:** loads this node's config (`NODE_ID`), checks `max_instances` and `max_encoder_sessions`, creates and starts the Docker container on its own `obs-net-<instanceId>` network (no host ports published), and persists the instance row. When the saved OBS config can't be loaded, no container is created: the row is marked `error` and the call answers `500`. The instance can be started later.
- **Response:** `201` with the full instance row. `400` for a wrong body or a subscription that doesn't exist or isn't active. `409` when the node is full, or, with a `code`, when the user hasn't connected Twitch: no row is left behind then.

### `POST /instances/:id/ws-ticket`

- **Auth:** required (scope `ws-ticket`)
- **Body:** `{ "scope": "obsws" | "selkies" }`
- **Response:** `{ "ticket": string, "expires_in": number }`, a single-use ticket for one of the two routes below. `400` for another scope, `404` if not found/owned, `429` with too many requests.

### `GET /instances/:id/obsws`

- **Auth:** a ws-ticket with scope `obsws` (`?ticket=`), minted by `POST /instances/:id/ws-ticket`
- **Behavior:** upgrades to a WebSocket and bridges it 1:1 to the instance's internal OBS websocket port (`4455`) over the instance network, for OBS Studio scene/source control. It's never published to the host.
- Closes with code `4404` immediately after upgrading if the instance isn't found or isn't owned by the caller.

### `GET /instances/:id/selkies/`

- **Auth:** a ws-ticket with scope `selkies` (2-minute TTL), minted by `POST /instances/:id/ws-ticket`, in the URL fragment: the panel frames `/instances/:id/selkies/#token=<ticket>` in an `<iframe>` on its own viewer page. Browsers never send the fragment to a server.
- **Behavior:**
  - Static client files (anything outside `/api/`, GET or HEAD) load without the ticket. OIM serves them from its own copy of the Selkies web client, extracted from the Selkies release at image build time (`Dockerfile`, `VIEWER_WEB_ROOT`), never from the container. Keep `SELKIES_VERSION` in step with the instance image.
  - The page itself (`/`) is OIM's own entry page (`services/proxy/viewer-relay/`), not the one in the Selkies release: the Selkies core client without its dashboard, plus a relay script (`sw-relay.js`) for the app that frames it. It answers `503` with a retrying "OBS is starting" page until Selkies in the container is healthy; panels probe it with `HEAD` (no ticket) and mint only once it answers `200`. When `PANEL_ORIGIN` names origins, only those may frame it (`frame-ancestors`). See [the relay protocol](docs/PANEL_INTEGRATION.md#selkies-viewer-in-a-panel-frame).
  - `/api/*` and the WebSocket go to the container's port `8080` over the instance network. They need the ticket, which the Selkies client sends as `Authorization: Bearer` on fetches (or in its own `selkies_token` cookie where it can't set a header) and as the `selkies.token.<base64url>` WebSocket subprotocol. The first use spends the ticket and opens a viewer session (`services/auth/selkies-viewer-sessions.ts`) that lives while a socket is open plus 2 minutes after the last one closes; after 12 hours it closes the ones that are open and accepts no new one. Every WebSocket connect checks instance ownership again (the admin role on the admin route).
  - HTTP answers from the container get `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`, so they are never run as a page.
  - Incoming cookies and `Authorization` are never forwarded; the proxy adds the instance's own Selkies basic auth (rest-api's per-instance `vnc_password`), so the browser never sees it.
  - `/admin/instances/:id/selkies/` is the same for admins.

### `POST /instances/:id/start`

- **Auth:** required
- **Behavior:** pulls the saved OBS config, creates and starts the container and sets `status` to `running`. A start never falls back to a blank config: when the saved one can't be loaded, the row is marked `error` and nothing boots.
- **Response:** the updated instance row. `400` when it is already running. `403` with code `plan_required` when the Cloud OBS plan isn't active, `503` when the plan can't be checked. `404` if not found/owned. `409` while another operation on the instance runs, or, with a `code`, when the user hasn't connected Twitch. `500` when the start failed.

The node also checks the plans of running instances every 5 minutes and stops the ones whose owner no longer has a plan that may run them (`src/services/instances/plan-sweep.ts`).

### `POST /instances/:id/stop`

- **Auth:** required
- **Behavior:** stops the container (10s grace period) and sets `status` to `stopped`.
- **Response:** the updated instance row. `404` if not found/owned.

### `DELETE /instances/:id`

- **Auth:** required
- **Behavior:** stops and force-removes the container, removes the local config and the instance's S3 folders, then deletes the instance row. If Docker can't remove the container nothing is erased and the row stays, so the delete can be repeated.
- **Response:** `{ "success": true }`. `404` if not found/owned, `500` if the container is still there.

### `/instances/:id/files`

The media files of a running instance (`src/routes/files.ts`). All need the scope `files`. They answer `404` when the instance isn't the caller's and `409` while it isn't running.

| Route | What it does |
|---|---|
| `GET /instances/:id/files` | Lists the files: `{ files, used_bytes, quota_bytes }` |
| `GET /instances/:id/files/download?path=` | Downloads one file |
| `POST /instances/:id/files?path=` | Uploads one file, sent as the raw body. The path can also come in the `x-file-path` header. Held to the per-file limit and the instance's quota instead of the 10 MB body limit |
| `PATCH /instances/:id/files/rename` | Renames: `{ "from", "to" }` |
| `DELETE /instances/:id/files` | Deletes: `{ "path" }` |

### `/admin` routes

Each needs `role: "admin"` in the token and the admin role. They work on any instance on the node (`src/routes/admin.ts`).

| Route | What it does |
|---|---|
| `POST /admin/ws-ticket` | Ticket for the metrics stream: `{ "scope": "metrics" }` |
| `POST /admin/instances/:id/ws-ticket` | Ticket for `obsws` or `selkies`, like the user route |
| `POST /admin/instances/:id/start`, `.../stop` | Start or stop an instance |
| `DELETE /admin/instances/:id` | Delete an instance |
| `GET /admin/instances/:id/obsws` | OBS websocket, opened with a ticket |
| `/admin/instances/:id/selkies/` | Selkies viewer, opened with a ticket |

`GET /admin/metrics/stream` is described below.

### `/obs` routes

OBS control for the auto switcher and the StreamWizard Live app (`src/routes/obs.ts`). The body and answers of the command route are in `@repo/obs-node-contract/command`.

| Route | Auth | What it does |
|---|---|---|
| `POST /obs/instances/:id/command` | This node's `obs_command` key. Node tokens get `403` | Runs a list of allowed OBS requests |
| `POST /obs/instances/:id/ws-ticket` | A node token from rest-api with scope `obs:command`, for this user and instance | Mints a ticket for the socket below |
| `GET /obs/instances/:id/ws?ticket=` | That ticket | OBS websocket limited to an allowlist. The node logs in to OBS itself |

### `GET /metrics/snapshot`

- **Auth:** required
- **Behavior:** one-shot metrics collection across all of the caller's running instances plus the host.
- **Response:** a `MetricsPayload`:

```json
{
  "timestamp": "2024-01-01T00:00:00.000Z",
  "host": {
    "gpu_name": "string",
    "vram_used_mb": 0,
    "vram_total_mb": 0,
    "gpu_util_pct": 0,
    "mem_controller_util_pct": 0,
    "nvenc_avg_fps": 0,
    "gpu_temp_c": 0,
    "cpu_pct": 0,
    "ram_used_mb": 0,
    "ram_total_mb": 0
  },
  "containers": {
    "<instance_id>": {
      "cpu_pct": 0,
      "ram_used_mb": 0,
      "ram_limit_mb": 0,
      "vram_used_mb": 0
    }
  }
}
```

### `GET /metrics/stream`

- **Auth:** required, in the `Authorization` header
- **Behavior:** Server-Sent Events stream. Sends one `metrics` event immediately on connect, then every 3 seconds for as long as the client stays connected. Each event's `data` is a JSON-encoded `MetricsPayload` (same shape as `/metrics/snapshot`).

### `GET /admin/metrics/stream`

- **Auth:** a single-use `?ticket=` from `POST /admin/ws-ticket` (scope `metrics`), which itself needs an `admin:ws-ticket` node token and the `admin` role in `user_roles`.
- **Behavior:** WebSocket. Pushes a `MetricsPayload` immediately on connect and then every 3 seconds, covering **every** instance on this node (not scoped to one user): this is what a panel's admin Nodes page consumes. Since the ticket is minted per admin, the admin's browser can connect directly, no server-side relay needed.
