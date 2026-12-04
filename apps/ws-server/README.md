# ws-server

The real-time overlay event bus. One Bun WebSocket server that fans Twitch events and IRL GPS out to every overlay that's listening — not just an IRL relay, the single pipe all live overlay data flows through.

## How it works

Three connection roles share one server, each authenticated differently:

| Role | Auth | Who it is |
|------|------|-----------|
| `publisher` | Supabase JWT *or* `overlay_scenes.subscriber_token` | The GPS overlay page sending on-device GPS. One per user room. |
| `subscriber` | `overlay_scenes.subscriber_token` | An OBS overlay. Many per user room. |
| `bot` | `Bearer <service token, scope bot>` | `streamwizard-bot` and `obs-auto-switcher` — persistent connections that push events into users' rooms. |
| `consumer` | `Bearer <service token, scope consumer>` | `obs-auto-switcher` — the firehose of every user's events. |
| `ingest-node` | `Bearer <service token, scope ingest-node>` signed by rest-api, with the node in its `node` claim | one ingest node: live session stats and NIC bandwidth. |
| `monitor` | service token (scope `monitor`) signed by web-admin, in `?token=` or `Authorization: Bearer` | web-admin's live monitor pages: the sanitized ops feed. |
| `minecraft` | `Bearer <per-server key>`; ws-server holds only its SHA-256 (`MINECRAFT_SERVER_KEYS`) | a Minecraft server running the StreamWizard mod: redeems in, game events out. |
| `minecraft-dev` | that server's key in `?token=`; dev only (`MINECRAFT_DEV_CONSOLE=true`, never production) | a browser test console: watches one Minecraft server's frames and sends it triggers. |

### Service tokens

Our own services authenticate with 60-second Ed25519 tokens, one per action
(`packages/service-token`). Each service signs with its own
`WS_SERVICE_SIGNING_JWK`; ws-server holds only the public keys in
`WS_SERVICE_JWKS` and checks every action (`broadcast`, `revoke`, `consumer`,
`bot`, `ingest-node`, `ingest-sessions`, `monitor`) against `SERVICE_POLICY`. The same tokens gate `POST /internal/broadcast`
and `POST /internal/revoke`.

There is no shared secret: a service without its own key can't reach these
routes, and an environment without `WS_SERVICE_JWKS` answers them with 404.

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
that has ended, are dropped. When web-admin deletes a node it calls
`POST /internal/ingest-nodes/:id/revoke` (scope `revoke`) to close the node's
socket; the node can't open a new one, because rest-api only signs tokens for
nodes that still exist.

On a miss the registry looks the session up once in `ingest_sessions` (misses
are remembered for 5s, one lookup per id at a time, and each node gets at most
20 lookups per 10s, so junk ids can't load the database). That lookup is what makes
the registry correct, not an optimisation: a restart empties the map while
nodes keep streaming, and with more than one replica a registration only
reaches one of them.

### Minecraft servers

A Minecraft server running the StreamWizard mod dials
`wss://<host>/ws?role=minecraft` (the mod's `websocket.url`) and sends its key
as `Authorization: Bearer <key>` (`websocket.auth_token`). The mod can't sign
service tokens, so each server gets one long random key. ws-server only holds
its SHA-256, in `MINECRAFT_SERVER_KEYS` as `{"<server id>": "<hex sha256>"}`;
without it the role answers 404. Make a key with `openssl rand -hex 32` and
its hash with `printf %s "$KEY" | sha256sum`. One socket per server id: a newer
one replaces the older.

`src/modules/minecraft/bridge.ts` keeps each server's state from the mod's
messages (actions and online players from `hello`, players in their rift,
running minions, armed traps) and sends `action.trigger` through
`minecraftBridge.trigger()`. It refuses, without sending, an action the
server didn't list, an offline player, and a player inside their rift (their
hideout from redeems), and resolves every sent trigger with its
`action.result`, a timeout or the connection drop. The outcome says how to
settle the redeem (`modules/minecraft/outcome.ts`): `fulfill`, `await_events`
for actions whose effect comes later, `refund`, or `hold` when we can't tell
whether it ran. Nothing retries a trigger. The protocol schemas are in
`@repo/schemas/minecraft/*`.

#### Channel-point rewards

A Minecraft server has one set of channel-point rewards that every streamer
linked to it gets (`minecraft_players` links an account to its player on a
server). The rewards are in `minecraft_channel_point_rewards` (Twitch's Create
Custom Reward fields plus `action` and a `metadata_template` with `{user_id}`,
`{user_login}`, `{user_name}` and `{user_input}` placeholders, see
`@repo/schemas/minecraft/rewards`), and each streamer's copy on their channel
is in `minecraft_channel_point_reward_instances` (Twitch needs one custom
reward per channel). `modules/minecraft/rewards.ts` keeps the copies in step:
a copy is made when the reward first goes into rotation, "in rotation" is
every copy's `is_enabled`, and an edit reaches every channel. Sync pushes all
rewards to all channels, which also gives a newly linked streamer theirs.

When the bot routes `channel.channel_points_custom_reward_redemption.add` for
one of the copies, `modules/minecraft/redemptions.ts` runs the reward on the
player of the channel it was redeemed on and settles that redemption from the
outcome: `FULFILLED` when it ran, `CANCELED` (points back) when it certainly
didn't, left in the queue on a timeout. Deferred actions settle on the mod's
follow-up event with the same `request_id` (`action.fired`,
`control.started`/`extended`/`rejected`, `trap.triggered`/`expired`).

While a streamer is in their rift (their hideout from redeems, where every
trigger is refused) `modules/minecraft/rift-pause.ts` pauses the copies on
their channel (`is_paused`) and unpauses them on `rift.exit`; other channels
are unaffected. Refunds can be said in a streamer's chat by the StreamWizard
bot, with the reason (`minecraft_players.announce_refunds`,
`refund-reasons.ts`).

Rewards rotate in packs per server (`minecraft_reward_packs`): each pack is
live for its own number of minutes, in pack order, then the rotation starts
over, on every channel at once. `modules/minecraft/rotation.ts` puts the live
pack's rewards in rotation and takes every other pack's rewards out (rewards
in no pack are left alone), and announces the switch in the chat of each
streamer with `announce_packs`; `jobs.ts` ticks it every 15 s. The state is in
`minecraft_rotations`, so a restart resumes. Run the timer on one instance
only: two would both switch.

Every Twitch call uses the streamer's own token, which needs
`channel:manage:redemptions` (the `minecraft` scope set; in dev, grant it at
`http://localhost:3000/auth/twitch/grant?feature=minecraft`), and
`TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` to refresh it. Only the client id
that created a copy can change it or settle its redemptions, so dev and prod
copies are separate.

#### The Wizard (`wizard.ask`)

A viewer redeems "Ask the Wizard" with a question. The mod summons a wizard
next to the streamer. He ponders, and the mod answers `ok`.
`modules/minecraft/wizard/director.ts` sees that on the bridge tap and runs
the visit:

1. `brain.ts` asks Claude (`WIZARD_MODEL`, default `claude-sonnet-5-5`) what
   he says. The answer is short, English and in character, with an optional
   spell and a mood. The viewer's question goes in as data and is never
   repeated back.
2. The answer goes to the mod as `wizard.perform`.
3. `tts.ts` streams his voice from ElevenLabs (`WIZARD_VOICE_ID`, model
   `WIZARD_VOICE_MODEL`, default `eleven_v4_turbo`).
   ElevenLabs sends 24 kHz PCM; we turn it into 48 kHz `audio.chunk` frames
   followed by `audio.end`. The mod plays them through Simple Voice Chat with
   lip-sync.
4. The mod casts the spell, he vanishes, and the mod sends `wizard.done`,
   which settles the redeem.

When he can't answer, he gives up with `give_up` and the redeem is refunded.
That happens when:

- `WIZARD_ENABLED=false`
- there is no `ANTHROPIC_API_KEY`
- the server has used up `WIZARD_HOURLY_LIMIT` answers (default 30 per hour)
- the brain fails

Without `ELEVENLABS_API_KEY` he answers in chat only.

Three rules are enforced in code, not left to the prompt:

- **Fair play** (`wizard/fairness.ts`). The server is a survival world shared
  by streamers, so he may not give anyone an edge. What the brain decided is
  filtered before it goes to the mod. Only these get through: words, sounds
  and the sky; a little plain food (8 pieces per give, 16 per visit); short
  mild effects; a few harmless creatures; a sting of two hearts. No gear, no
  valuables, no `locate` or `seed`, no teleports, no loot crates. What is
  refused goes back to the brain as a failed result. The prompt lists the
  same limits from the same constants.
- **Temper** (`wizard/director.ts`). Every answer reports his temper toward
  whoever he answers: calm, irritated, angry or furious. An `attack` only
  goes through when he is furious at someone he was already angry at in an
  earlier line, so a warning always comes first. It lasts 5 seconds at most.
- **Memory** (`wizard/notes.ts`, table `minecraft_wizard_notes`). When a
  visit ends, one more brain call rewrites his notes on each player he dealt
  with (600 characters at most per player). The next time he meets that
  player, the note goes into the prompt as `<memory>`, with how often they
  met and how long ago.

#### Dev console (`role=minecraft-dev`)

For testing a server by hand: a browser page dials
`ws://localhost:8000/ws?role=minecraft-dev&token=<that server's key>`, sees
every frame to and from the server and the bridge's state, and sends triggers
through `minecraftBridge.trigger()`, so they hit the same checks a redeem
would. The protocol is at the top of `src/modules/minecraft/dev-console.ts`.
It answers 404 unless `MINECRAFT_DEV_CONSOLE=true` and `NODE_ENV` isn't
`production`; turn it on for one run with
`MINECRAFT_DEV_CONSOLE=true bun run dev`. The page lives in the minecraft repo
(`ws-console/index.html`).

### Connection URL

```
ws://<host>/ws?role=<publisher|subscriber|bot>&token=<token>&channels=<comma-separated-event-types>
```

`channels` is optional for subscribers — leave it off to receive every event type.

Event types are Twitch EventSub strings (`channel.follow`, `channel.subscribe`, `channel.raid`, …) plus internal ones (`streamwizard.geo`, `streamwizard.status`). Role auth is in [`.claude/rules/architecture/auth-and-security.md`](../../.claude/rules/architecture/auth-and-security.md); message shapes live in `@repo/types`.

## Internal structure

Organized by domain, following the service layout in [`.claude/rules/architecture/backend-services.md`](../../.claude/rules/architecture/backend-services.md).

```
src/
  index.ts                 Bun.serve, start jobs, shutdown
  app.ts                   fetch (health + module routes, then /ws upgrade) and websocket handlers
  middleware/              rate-limit.ts (pre-auth upgrade limiter), service-auth.ts (service tokens)
  modules/
    connections/           upgrade.ts (handshake + role auth), socket.ts (open/message/close), keepalive.ts
    rooms/                 per-user room membership and fan-out
    consumers/             trusted firehose consumers
    broadcast/             route-broadcast.ts (one routing path), socket.ts (bot messages), routes.ts (/internal/broadcast)
    revoke/                credential revocation, routes.ts (/internal/revoke, node revoke), jobs.ts (sweep)
    ingest/                sessions.ts (registry), messages.ts, bandwidth.ts, socket.ts, routes.ts (/internal/ingest-sessions)
    monitor/               ops monitor feed, sanitizing, jobs.ts (snapshots)
    minecraft/             server-auth.ts (per-server keys), bridge.ts (sockets, state, trigger/result), state.ts, outcome.ts, socket.ts, dev-console.ts (role=minecraft-dev)
```

## Running locally

From the repo root:

```bash
bun dev --filter=@repo/ws-server
```

Listens on port `8000` (override with `PORT`).
