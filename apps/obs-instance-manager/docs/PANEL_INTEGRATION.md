# Panel integration: node linking

This describes the Wings-style "add a node, get an install command, run it,
node links itself" flow for obs-instance-manager. The panel side (the piece
that creates `obs_nodes` rows and issues claim tokens) lives in
`apps/web-admin` and `apps/rest-api` — this doc is the contract they
implement. `scripts/install.sh` speaks this protocol on the node side (`--rest-api-url` / `--token`
flags) and falls back to manual `.env` setup when they're omitted.

## Why a node needs to know who it is

A single obs-instance-manager process now serves exactly one `obs_nodes` row,
identified by the `NODE_ID` env var (see `.env.example`). With one node this
was implicit (`getDefaultNode()` just grabbed the only row); with multiple
nodes each process must be told which row is "self". The panel is what hands
out that `NODE_ID`, along with the rest of the node's `.env`, during linking.

## Flow

1. **Admin creates a node in the panel UI.** Panel inserts a row into
   `obs_nodes` with `status = 'pending'`, the admin-chosen fields (`name`,
   `max_instances`, and optionally `api_url`), and a freshly generated
   **claim token**. Store only a hash of the token (e.g. SHA-256), with an
   expiry (suggest 15–30 minutes, matching Wings' UX) — the same way you'd
   store a password reset token.

   `api_url` is normally left blank: the node fills it in itself as
   `http://<tailscale-ip>:3000` once it has joined Tailscale (step 5). Set it
   by hand only to override that, e.g. with a Cloudflare Tunnel hostname when
   browsers outside the tailnet need to reach the node.
   When set, it is the node's base address: `http://` or `https://`, a host,
   and an optional port and path, with no username, password, query or
   fragment.

   Everything else about the physical node — `gpu_bus_id`, `total_vram_mb`,
   `ram_total_mb`, `cpu_cores`, `gpu_model`, `storage_total_mb`, `hostname`,
   `tailscale_ip` — is left blank at creation time; the node reports these
   facts about itself during claim, since it can't be known until the node
   calls in. (Per-instance
   Docker resource limits — memory/CPU/shm — are **not** node-level fields at
   all; they come from the calling user's subscription plan at instance
   creation time, so there's nothing to collect here for them.)

2. **Panel shows an install command**, e.g.:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/streamwizard/streamwizard/production/apps/obs-instance-manager/scripts/install.sh \
     | sudo bash -s -- --rest-api-url=https://api.example.com --token=<claim-token>
   ```

   Add `--ref=<branch-or-tag>` to install a node from something other than
   `production`. It selects which `docker-compose.yml` / `.env.example` the
   script fetches, and sets `OBS_IMAGE_TAG` in the node's `.env` to `edge`, the
   staging build of the manager. Change that value to run another build. The
   OBS image stays on `:latest` unless `OBS_INSTANCE_IMAGE` is set (README,
   "Updating a node").

3. **Admin runs that command on the new VM.** `install.sh` provisions the
   host (NVIDIA driver if missing — with one automatic reboot and resume —
   plus the container toolkit, Docker, Tailscale, `obs-net` network, ufw, the firewall of the instances,
   `obs` service user, and `/opt/obs-instance-manager` holding the fetched
   `docker-compose.yml`) and then calls:

   ```
   POST {rest-api-url}/api/obs-nodes/claim
   Content-Type: application/json

   {
     "token": "<claim-token>",
     "gpu_bus_id": "PCI:0:16:0",
     "vram_total_mb": 8192,
     "ram_total_mb": 32768,
     "cpu_cores": 8,
     "gpu_model": "NVIDIA GeForce RTX 2070",
     "storage_total_mb": 102400
   }
   ```

   (`gpu_bus_id`/`vram_total_mb`/`gpu_model` from `nvidia-smi`, the bus id
   converted to Xorg's decimal form, `ram_total_mb`
   from `/proc/meminfo`, `cpu_cores` from `nproc`, `storage_total_mb` from
   `df` on the root filesystem.) This lives in `rest-api` rather than the
   Next.js panel app — it's a machine-to-machine endpoint with no Supabase
   session involved, hit by a fresh, untrusted VM with nothing but a
   one-time token, which fits `rest-api`'s existing brute-force protection
   and security middleware better than the cookie/session-oriented routes
   in the web app.

4. **rest-api validates and responds.** Look up the pending node by token
   hash, reject if expired/already claimed/not found (`404`). On success:
   mark the token consumed, fill in `gpu_bus_id` and the self-reported
   hardware fields on the row, slugify the node's `name` into a `hostname`
   (e.g. `"GPU Box 1"` → `gpu-box-1`) and store that too, set
   `status = 'linked'`, and return (actual current shape, see
   `apps/rest-api/src/modules/obs-nodes/node/claim.ts`):

   ```json
   {
     "node_id": "<uuid, the obs_nodes.id>",
     "node_api_key": "<node's long-lived bearer credential>",
     "hostname": "gpu-box-1",
     "tailscale_authkey": "<single-use, tag:obs-node key, or null>",
     "rest_api_url": "https://api.example.com",
     "supabase_url": "https://<project>.supabase.co",
     "S3_ENDPOINT": "...", "S3_BUCKET": "...", "S3_REGION": "..."
   }
   ```

   When the environment has InfluxDB and a token for OBS nodes, the response
   also holds `INFLUXDB_URL`, `INFLUXDB_ORG` and `INFLUXDB_TOKEN`.

5. **Node joins Tailscale** using `tailscale_authkey` (if present), then
   reports its address back on its own authenticated round trip:

   ```
   PATCH {rest-api-url}/api/obs-nodes/me
   Authorization: Bearer <node_api_key>
   Content-Type: application/json

   { "tailscale_ip": "100.64.0.10" }
   ```

   `tailscale_ip` is the node's tailnet IPv4 address (`tailscale ip -4`,
   inside `100.64.0.0/10`); any other value gets a 400. rest-api stores it on
   the row and, if `api_url` is still blank, sets it to
   `http://<tailscale_ip>:3000`. An admin-set `api_url` is
   never overwritten. The node then **writes `.env`** from the claim response
   (including `TAILSCALE_IP`) and **sets its own hostname** to the returned
   `hostname` (`hostnamectl set-hostname`, `/etc/hosts`' `127.0.1.1` line, and
   `tailscale set --hostname`) before bringing the stack up. This is what
   makes a freshly imaged, generically-named VM identify itself correctly —
   matching what the panel already calls it — with no manual rename step.

6. **Admin sets `PANEL_ORIGIN`.** `install.sh` writes `PANEL_ORIGIN=*`, and
   with that the viewer has no controls (see
   [below](#selkies-viewer-in-a-panel-frame)). Put the origins of the web app
   and web-admin in the node's `.env` and recreate the `api` container:
   `docker compose up -d --no-deps api` in `/opt/obs-instance-manager`.

## Automated Tailscale join

A node joins Tailscale first of all so its OBS containers can pull SRT from
an ingest node's tailnet-only output port. It also decides where the node's
own API (port 3000) is reachable: `docker-compose.yml` publishes it on
`127.0.0.1:3000` and `${TAILSCALE_IP}:3000` — never the LAN, never a public
interface — and refuses to start while `TAILSCALE_IP` is blank. ufw allows
the port in on `tailscale0` (loopback is allowed by default). The ufw rule is
belt-and-braces: Docker-published ports bypass ufw, so the bind addresses
are the real control.

The loopback binding is for a Cloudflare Tunnel running on the node
(`cloudflared` origin `http://localhost:3000`): that is how browsers (the Selkies viewer,
obs-websocket) and the panel apps reach the node, and it has no dependency
on Tailscale being up. The admin sets the tunnel hostname as the node's
`api_url`. The Tailscale binding is for tailnet hosts — the alert worker,
web-admin health probes, admins — and is what the auto-filled `api_url`
points at until the admin overrides it.

So a node can join the tailnet without an admin generating and pasting a key,
`/claim` mints one: rest-api holds a Tailscale OAuth client
(`TAILSCALE_OAUTH_CLIENT_ID` / `TAILSCALE_OAUTH_CLIENT_SECRET`, the same one
`/api/ingest-nodes/claim` uses) scoped to `auth_keys` for `tag:obs-node` and
`tag:ingest-node`, and creates a single-use, pre-authorized, 1-hour key tagged
`tag:obs-node` per claim (`apps/rest-api/src/lib/tailscale.ts`). Minting is
non-fatal: if the Tailscale API is unreachable or the OAuth client isn't
scoped for the tag, `/claim` still succeeds and returns
`tailscale_authkey: null`; `install.sh` then warns and tells the admin to run
`tailscale up` by hand, add the ufw rule, set `TAILSCALE_IP` in `.env`, and
call `PATCH /api/obs-nodes/me` themselves.

Tailnet prerequisites (one-off, in the Tailscale admin console):

- `tag:obs-node` in `tagOwners`, with the same owner as `tag:ingest-node`.
- An ACL rule letting admins and the hosts that call nodes reach
  `tag:obs-node:3000`; add `tag:obs-node` to the `ssh` rule too if you rely
  on Tailscale SSH (install.sh runs `tailscale up --ssh`).
- The OAuth client must be allowed to mint keys for `tag:obs-node`. Tailscale
  fixes an OAuth client's tags at creation, so this usually means creating a
  replacement client and rotating both env vars.

## Realtime admin metrics

Every node exposes `GET /admin/metrics/stream` — a WebSocket. Like every
other WebSocket on the node it authenticates with a 30-second single-use
`?ticket=`, minted by `POST /admin/ws-ticket` (see `src/routes/admin.ts`).
That mint route needs a node token with scope `admin:ws-ticket` and
`role: "admin"`; `403` otherwise. On connect the stream pushes a
`MetricsPayload` (same shape as `/metrics/snapshot`, but for **every**
instance on the node, not scoped to one end user) immediately and then
every 3 seconds for as long as the connection stays open.

Because the ticket comes from the admin's own node token rather than a
separate node-wide secret, an admin's browser can open this websocket
**directly** — `ws://{api_url}/admin/metrics/stream?ticket={ticket}` —
the same way an end user's browser connects directly to
`/instances/:id/selkies/` and `/instances/:id/obsws`. (The end user's
`/metrics/stream` is not a WebSocket: it is Server-Sent Events with the node
token in the `Authorization` header.) No panel-side relay or
node-wide credential is needed. `api_url` defaults to the node's tailnet
address (`http://100.64.0.10:3000`, filled in at link time — see "Automated
Tailscale join"), which only works from a machine on the tailnet. For
browsers, the admin overrides `api_url` with the node's Cloudflare Tunnel
hostname in the panel UI (the tunnel's origin is the loopback binding,
`http://localhost:3000`) — it's just "where do I reach this node's API".

## Selkies viewer in a panel frame

The apps (web-streamwizard `/obs-viewer`, web-admin `/obs-desktop`) show an
instance's Selkies viewer in a cross-origin `<iframe>` and draw their own
header and controls around it. Nothing from the container runs on an app's
origin: the Selkies client stays on the node's origin, which holds nothing
but a spent ticket.

**Opening it**

1. `HEAD {api_url}/instances/:id/selkies/` (admins: `/admin/instances/...`)
   until it answers `200`. It needs no ticket; `503` means OBS is still
   starting.
2. Mint a ticket (`POST .../ws-ticket` with `{ "scope": "selkies" }`) and
   set the frame's `src` to `.../selkies/#token=<ticket>`, with
   `allow="clipboard-read; clipboard-write; autoplay; fullscreen"`
   (web-admin leaves `clipboard-read` out). No `sandbox`: Selkies needs
   scripts and its own origin.
3. On every frame `load`, post `{ type: "sw-hello" }` to the node's origin.

**The relay** (`services/proxy/viewer-relay/relay.ts`) pairs only with a
`sw-hello` from the frame's direct parent whose origin is in `PANEL_ORIGIN`
(injected into the page on each request, never fetched). With
`PANEL_ORIGIN=*` or unset it refuses to pair and logs once; the viewer still
works, without the app's controls. Messages (`@repo/obs-node-contract/viewer-relay`):

| Direction | `type` | Fields |
|-----------|--------|--------|
| relay → app | `sw-ready` | `version` (1). Followed by the last `pipelineStatusUpdate` the client sent. |
| relay → app | `viewer-expired` | Sent once when the viewer session is dead. |
| relay → app | `audio-state` | `blocked` (boolean). `true` while the browser's autoplay rule holds the sound back; only a click inside the frame lifts it, a click on the app's page doesn't. |
| relay → app | `pipelineStatusUpdate` | `video?`, `audio?` (booleans) |
| relay → app | `clientRoleUpdate` | `role`. Only sent in Selkies' secure mode, which instances don't run. |
| app → client | `setMute` | `value` (boolean) |
| app → client | `setVolume` | `value` (0 to 1) |
| app → client | `pipelineControl` | `pipeline: "audio"`, `enabled` (boolean) |
| app → client | `setScaleLocally` | `value` (boolean). `true` stretches the desktop to the frame, `false` shows it at one desktop pixel per screen pixel, centred (sharper, cut off when the frame is smaller). The client remembers the last value per node. |

Everything else is dropped in both directions, clipboard text included
(Selkies syncs the clipboard itself inside the frame, with Ctrl+C and
Ctrl+V), and the relay rebuilds each message from the fields above. In a frame the relay also stops
`pointerrawupdate` before Selkies sees it: Chromium gives those events
top-window coordinates, so hover landed below the pointer by the frame's
offset. Selkies then sends motion from `mousemove`, as in Safari. The relay posts to the app with the app's
origin as the target, never `*`. Selkies' `stats` reply can't be relayed: the
client posts it to `window.parent` with its own origin as the target.

**Expiry.** The viewer session dies 2 minutes after the last socket closes, or
after 12 hours. The Selkies client then probes `GET .../api/websockets`, which
answers `401`; the relay catches that, posts `viewer-expired` and from then
on answers the client's API calls with `503` itself, so the client stops
reloading the page. The app mints a new ticket and loads a **new frame** with
it. Changing only the `#token` of the same frame is not enough: the client
reads the token for its socket once per page load.

A dead ticket on the WebSocket upgrade keeps getting HTTP `401` rather than an
accepted socket closed with `4001`: the `4001` would stop the client, but it
also skips the probe the relay watches.

Opened at the top level (no frame), the page shows "Viewer session ended.
Reopen it from your dashboard." on expiry instead of looping.

## Nodes hold no relational state

A node has no database access. All reads and writes go through
`src/clients/streamwizard-api/` (one module per domain: `nodes`, `instances`,
`users`, `subscriptions`), which calls the panel's `/api/obs-nodes/*` endpoints
with the node's own `NODE_API_KEY`, and the node rebuilds its in-memory view at
boot. A node can reach what those node-scoped endpoints expose, nothing else.

## Node and instance settings

`obs_nodes.max_encoder_sessions` starts at `8`, the concurrent-NVENC-session cap
the driver enforces on consumer (GeForce) cards regardless of VRAM headroom. Set
it to `null` (unlimited) by hand for Quadro/RTX-A nodes, which have no such cap.

A new instance goes to the oldest linked node with room that answers `/health`
at that moment. `obs_nodes.maintenance = true` keeps new instances off a node;
the ones on it keep running.

`obs_instances.vnc_password_*` is, despite the name, the Selkies viewer's
basic-auth password. rest-api generates and encrypts it when the node creates
the row; the manager passes it to the container and adds it as the
Authorization header on its own proxy, so the end user never sees it.

The node never holds `TOKEN_ENCRYPTION_KEY` and never sees these encrypted
columns. It sends the plaintext OBS WebSocket password on create and reads
both passwords back, in plaintext and only for its own instances, from
`GET /api/obs-nodes/instances/:id/secrets`.
