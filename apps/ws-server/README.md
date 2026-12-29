# ws-server

The live connection between StreamWizard and your overlay. Someone follows, and this server tells every overlay that wants to know, right away. It's one WebSocket server on [Bun](https://bun.sh).

## How it works

Every streamer has a room. Services put events in, overlays and apps get them out. Everyone who connects has a role, and each role proves who it is in its own way:

| Role | Auth | Who it is |
|------|------|-----------|
| `subscriber` | `overlay_scenes.subscriber_token` *or* Supabase JWT, in `Authorization: Bearer` (native clients, preferred) or `?token=` (browser sources, which can't set WebSocket headers) | An OBS overlay or a signed-in app. Many per user room. |
| `bot` | `Bearer <service token, scope bot>` | `streamwizard-bot` and the auto switcher (`crates/switcher`, service name `obs-auto-switcher`), persistent connections that push events into users' rooms. |
| `consumer` | `Bearer <service token, scope consumer>` | the auto switcher and the workflow engine: every user's events, or only the ones in `types`. |
| `ingest-node` | `Bearer <service token, scope ingest-node>` signed by rest-api, with the node in its `node` claim | one ingest node: live session stats, its health and its bandwidth. |
| `monitor` | service token (scope `monitor`) signed by web-admin, in `?token=` or `Authorization: Bearer` | web-admin's live monitor pages: the sanitized ops feed. |

### Service tokens

Our own services authenticate with 60-second Ed25519 tokens, one per action
(`packages/service-token`). Each service signs with its own
`WS_SERVICE_SIGNING_JWK`; ws-server holds only the public keys, from
`SERVICE_PUBLIC_KEYS` and the older `WS_SERVICE_JWKS`, and checks every action (`broadcast`, `revoke`, `consumer`,
`bot`, `ingest-node`, `ingest-sessions`, `monitor`) against `SERVICE_POLICY`. The same tokens gate `POST /internal/broadcast`
and `POST /internal/revoke`.

There is no shared secret: a service without its own key can't reach these
routes, and an environment with neither of the two answers them with 404.

### Monitor

web-admin's live pages (`/ws/live`, `/ws/rooms`, `/ws/topology`, `/ingest`)
ask web-admin's `mintMonitorTokenAction` for a 60-second `monitor` token
before every dial. The action runs web-admin's admin check first and signs
with web-admin's own `WS_SERVICE_SIGNING_JWK`, so the browser only ever holds
a token. Browsers can't set headers on a WebSocket, so the token goes in
`?token=`; server-side callers can use `Authorization: Bearer` instead.
Generate keys per environment with
`bun packages/service-token/scripts/generate-keys.ts <out-dir>`.

### Ingest nodes

An ingest node gets a 60-second `ingest-node` token from rest-api
(`POST /api/ingest-nodes/me/ws-token`) before every dial and connects with
`role=ingest-node`. It never names a user or its own node: the node comes from
the token, and each `ingest_stats` sample only names a session id. ws-server
turns that into the user, stream key and label through its session registry
(`src/modules/ingest/sessions.ts`), which rest-api fills with
`POST /internal/ingest-sessions` and `POST /internal/ingest-sessions/:id/end`
(scope `ingest-sessions`). Samples for a session the node didn't open, or
that has ended, are dropped. `ingest_stats` comes every second;
`ingest_stats_now` is an extra one the moment the feed's state changes. Both go
through the same checks, each as its own event. When web-admin deletes a node or revokes its key it
calls `POST /internal/ingest-nodes/:id/revoke` (scope `revoke`) to close the
node's socket; the node can't open a new one, because rest-api only signs tokens
for linked nodes and the upgrade checks it again. Once a minute every open node
socket is checked too. When that check can't be read, the sockets stay.

The other way around there is one message besides the answer to a ping. rest-api
calls `POST /internal/ingest-sessions/:id/reset-latency` (same scope) when a
delay that grew by itself should go back to where the session started, and the
session's node gets `{"kind":"reset_latency","session_id":"…"}`
(`src/modules/ingest/node-sockets.ts`). The answer is 404 for a session that
isn't running and 503 when its node isn't connected to this server. 200 only says
the socket took the message: nodes don't answer it, and an older node ignores it.

The Rust ingest also sends `node_health` every 10 s. Each one becomes a
`host_system` point in the `ingest-nodes` bucket (`src/modules/ingest/health.ts`),
which is how the alert `ingest.node_silent` knows the node is up. From then on
each `ingest_stats` of that socket is also an `ingest_stream` point
(`src/modules/ingest/socket.ts`); `ingest_stats_now` never is, and older nodes
write their own. So ws-server's `INFLUXDB_TOKEN` needs write access to `ingest-nodes` next to `ws-server`.

On a miss the registry looks the session up once in `ingest_sessions` (misses
are remembered for 5s, one lookup per id at a time, and each node gets at most
20 lookups per 10s, so junk ids can't load the database). That lookup is what makes
the registry correct, not an optimisation: a restart empties the map while
nodes keep streaming, and with more than one replica a registration only
reaches one of them.

### What an overlay gets

An overlay link gets the events its saved widgets use, and nothing else. A
scene with one chat box gets chat; it never hears about a raid or an AutoMod
hold. Which widget uses what is one list, `@repo/schemas/widgets/overlay-events`:

- **Built-in widgets** get exactly the events in that list.
- **Custom widgets** get every event, except the ones for the streamer and their
  moderators. Those arrive when the widget's code has their full name in it.
- **A widget type this server doesn't know yet** gets everything, so a new widget
  works before ws-server is updated.

It is worked out when the overlay connects, and again within a minute of a
widget being added (`src/modules/rooms/overlay-events.ts`). Someone who connects
with their Supabase JWT gets everything in their own room; that includes the
overlay editor.

### When a connection ends early

Resetting an overlay key, deleting a scene, a ban and deleting an account close
the open sockets right away, through `/internal/revoke`. Once a minute the server
also checks every open socket: overlay links that stopped working and dashboards
whose user signed out are closed with code 4001. Signing out on one device leaves
the others connected.

### Connection URL

```
ws://<host>/ws?role=<subscriber|bot|consumer|ingest-node|monitor>&token=<token>&channels=<comma-separated-event-types>
```

`token` is for `subscriber` and `monitor`; the other roles only accept the `Authorization` header.

`channels` is optional for subscribers: leave it off to receive every event type you may get. A consumer does the same with `types`, and says `dry_run=1` when it only reads along.

Event types are Twitch EventSub strings (`channel.follow`, `channel.subscribe`, `channel.raid`, …) plus our own (`streamwizard.user_state`, `streamwizard.ingest_stats`, `streamwizard.ingest_stats_now`, `streamwizard.obs_scene_changed`, …). Role auth is in [`.claude/rules/architecture/auth-and-security.md`](../../.claude/rules/architecture/auth-and-security.md); message shapes live in `@repo/types`.

## Limits

All the numbers are in [`src/lib/limits.ts`](src/lib/limits.ts).

| What | Limit | What happens past it |
|------|-------|----------------------|
| One message, every role | 256 KB | The connection closes |
| Data waiting for one slow connection | 1 MB | The connection closes |
| Open sockets of one overlay link | 20 | The next one gets a 429 |
| Open subscriber sockets of one user | 100 | The next one gets a 429 |
| Subscriber dials from one address | 120 a minute | A 429 until the minute is over |
| Dials with a missing or wrong token from one address | 20 a minute | A 429 for every dial until the minute is over |

A client that gets a 429 or is closed keeps trying, so it comes back by itself once there is room.

## Internal structure

Organized by domain, following the service layout in [`.claude/rules/architecture/backend-services.md`](../../.claude/rules/architecture/backend-services.md).

```
src/
  index.ts                 Bun.serve, start jobs, shutdown
  app.ts                   fetch (health + module routes, then /ws upgrade) and websocket handlers
  lib/                     env.ts, limits.ts (every limit), small helpers
  middleware/              rate-limit.ts (dials per address), service-auth.ts (service tokens)
  modules/
    connections/           upgrade.ts (handshake + role auth), socket.ts (open/message/close), keepalive.ts
    rooms/                 per-user room membership and fan-out, overlay-events.ts (what an overlay link gets)
    consumers/             trusted firehose consumers
    broadcast/             route-broadcast.ts (one routing path), socket.ts (bot messages), routes.ts (/internal/broadcast)
    revoke/                credential revocation, routes.ts (/internal/revoke, node revoke), jobs.ts (sweep)
    ingest/                sessions.ts (registry), messages.ts, bandwidth.ts, health.ts, socket.ts, node-sockets.ts (messages to a node), routes.ts (/internal/ingest-sessions)
    monitor/               ops monitor feed, sanitizing, jobs.ts (snapshots)
```

## Run it

Copy `.env.example` here as `.env` and fill in the keys ([how](../../CONTRIBUTING.md#4-fill-in-three-keys)). Then, in this folder:

```bash
bun --hot src/index.ts
```

It listens on port `8000`. Set `PORT` to change that. On the team, with Infisical: `bun dev --filter=@repo/ws-server` in the main folder.
