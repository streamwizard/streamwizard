## 11. OBS plugin

One StreamWizard OBS plugin that provides a StreamWizard source, the stats
from `streamwizard-obs-stats-plugin` (merged in). No outage logic and no
scene switching: the auto switcher owns both (§14, SWIRL-272, SWIRL-407).
It runs only in our cloud OBS (a home plugin is on hold, §14). The cloud
OBS image does not contain it: the plugin arrives at start through the OBS
config template.

### 11.1 Connection model

```
Cloud OBS                                         Rust ingest
┌───────────────────────────────┐                ┌─────────────────────┐
│ StreamWizard plugin           │                │                     │
│  ├─ Source "Cam A" (feed A)  ─┤                │                     │
│  ├─ Source "Cam B" (feed B)  ─┼══ 1 connection ═══ subscriptions     │
│  └─ connection manager       ─┤   (persistent)  │  feed A: live ──► data
│                               │◄── "feed A live"│  feed B: offline   │
└───────────────────────────────┘                └─────────────────────┘
```

- **One** persistent connection per OBS instance, shared by all sources.
- The plugin dials out to the ingest server, so OBS needs no inbound ports.
- Sources subscribe to feeds; the server pushes feed state changes.
- Idle traffic is a heartbeat only. No polling, no reconnect spam.
- When a feed goes live, media flows immediately: no reconnect delay.

Details (SWIRL-26):

- The plugin dials out over UDP to the ingest's plugin port
  `SWL_PLUGIN_LISTEN` (default `127.0.0.1:7001`, §5.2), separate from the
  phone port.
- Each source is a **slot** (u8, at most 64 per connection) subscribed to
  an output key or to a **feed id** of the account (SWIRL-228: a uuid, not
  a secret, so scene files hold the feed id and no key). The ingest
  resolves a feed id to its output key through the lookup's `feeds`, again
  at every re-check: a renamed feed keeps working, a deleted feed or
  another account's feed id is an unknown key. Dev sessions have no
  feeds. Subscriptions are state: the plugin sends its full set in
  `SUBSCRIBE_SET` with a version, resent until a `FEED_STATE` echoes it;
  the server pushes `FEED_STATE` (live / offline / unknown key per slot)
  on every change and with every heartbeat reply (§4.4).
- Heartbeat: a `PROBE` every 5 s; the server forgets the connection after
  30 s without authentic packets. Reconnecting is just sending again (the
  set is resent until echoed). A probe without an answer is repeated every
  second, and after 5 s of silence the plugin gives the session up and
  looks for a new one (SWIRL-172, §11.4).
- Media of a live slot is `DATA` with `feed_id` = slot, the frames the
  session releases from its jitter buffer. A new subscription on a live
  feed requests a keyframe from the phone.
- When the plugin loses a video frame on the ingest → OBS link, or its
  decoder fails (`swirl_client_request_keyframe`), it sends
  `KEYFRAME_REQUEST` for that slot. The ingest passes it to the phone like
  a new subscriber's request, so the picture recovers after about one
  round trip (the phone's keyframe through the ingest's and the plugin's
  jitter buffers) instead of at the next GOP (SWIRL-27).

### 11.2 Transport

Reuses the `protocol` crate with a single link and the ingest server as the
sender. Cloud OBS and ingest nodes are not necessarily in the same
datacenter, so NACK retransmit and encryption still apply. Same code as
phone → server, so there is no second protocol to maintain.

Authorization and session keys come from the backend; no passwords are
stored in OBS:

- **Cloud OBS:** obs-instance-manager issues an instance token when it starts
  the instance. The plugin exchanges it with the backend for session keys.
- **Home OBS** (*on hold*, cloud OBS only since 2026-11-26): device-code login. The plugin shows a code, the streamer
  confirms it on the StreamWizard website, and the plugin receives a token.
- Tokens are scoped per OBS instance and can be revoked individually.

A plugin connection is its own kind of session: its own `session_id` and
32-byte secret and its own HKDF labels (`Role::PluginClient` /
`Role::PluginServer`, §4.3), so phone and plugin keys never open each
other's packets. On it the server sends `DATA`, the plugin `ACK`s and
`NACK`s (§4.4); one reliability `Sender` per connection on the server.

**Credentials, now (SWIRL-26, dev only):** the local test harness creates
a fresh random `session_id` and secret per run and gives them to the
ingest (`SWL_PLUGIN_DEV_SESSIONS`, local only) and to the plugin. Both
files also carry the connection's `latency_ms` (SWIRL-133), written from
one value (`SWL_PLUGIN_SESSION_LATENCY_MS`, default 300), so the two ends
use one budget; `SWL_PLUGIN_LATENCY_MS` and the C config's `latency_ms`
are only fallbacks (a C config value that contradicts the file is
refused). The real exchange (SWIRL-146) returns `latency_ms` with the
session the same way. One-shot:
restarting the plugin with the same secret would restart its counter at 0
and reuse nonces (§4.3), so it is one secret per plugin process run. The
same holds for the ingest (SWIRL-172): the ingest's file gives each entry
a `created_at`, a restarted ingest refuses entries created before it
started, and it reads the file again when an unknown plugin session id
sends (at most once per second, §5.3). So after an ingest restart the
plugin needs a new session too, and `plugin-test-stack.sh session` writes
one without restarting the ingest.
**The real exchange (SWIRL-146; cloud half
built and checked end to end, SWIRL-226).** Full plan, with the device-code steps and limits:
research note `swirl-146-plugin-authorization`. Built: the
rest-api part (SWIRL-219: the tables, the three plugin routes and the
ingest lookup) and the
ingest's lookup, re-check and connection end (SWIRL-222, §5.3 "Plugin
connections"). Checked together on 2026-11-27 in a test rig against the
local rest-api, with the `feed-client` `watch` example as the plugin: a
session from `POST /api/obs-plugin/sessions` was looked up and got a fake
phone's media; after its instance was revoked the ingest ended the
connection 6 s later (the next re-check; the bound is 35 s) and answered
nothing more. The plugin uses the exchange since SWIRL-223 part 2 (below:
"Plugin client, built"). Checked end to end in a rig OBS against the
local rest-api (`scripts/obs-plugin/rig-exchange-test.sh`, 2026-11-27):
live without a dev connection file; after `docker restart` of the ingest
during a stream a new session 5.5 s later and the source live again after
6.5 s, in the same OBS process; latency 2369 ms before and 2368 ms after;
every client on its own session id; no token or session secret in the OBS
log, config directory, scene collection or environment; after a revoke
one 401 (32 s after it) and no further request. The rig needs a UDP relay
inside the OBS container, because the local rest-api answers one fixed
ingest address (`127.0.0.1:7001`).
**Checked end to end with a cloud OBS (SWIRL-226, 2026-11-28).**
obs-instance-manager, rest-api (SWIRL-221, SWIRL-227) and a
rig ingest, all local; a fake phone of the rig user (1 s keyframes). The
manager created the instance and its container got its own token; OBS
held only `SWL_API_URL`, `SWL_PLUGIN_TOKEN_FILE` (`/dev/shm/swl`, 0400
app) and the dev-only `SWL_PLUGIN_ALLOW_HTTP` in its environment; no
token in any log or the OBS config. (1) A new StreamWizard source got a
session from the token and went live. (2) `docker restart` of the OBS
container: the old session was ended at exit, a new one came from the
same token (one `obs_plugin_instances` row, no new token) and the source
was live again. (3) `docker restart` of the ingest during the stream: the
plugin *lost* 5.0 s after it, a new session 5.1 s, live 5.9 s, picture
back 6.9 s, in the same OBS process; latency 2394.1 ms before, 2393.2 ms
after. (4) The manager's revoke route (`DELETE …/plugin-token`) while
OBS ran: the ingest ended the connection 9.9 s later (`revoked`, at its
next re-check), the plugin got its one 401 at 15.0 s and asked nothing
more in the 30 s after. Not checked: the production bwrap path (needs the
GPU image) and a real cloud node. Dev-only pieces of the run: plain http
to the rest-api (`SWL_PLUGIN_ALLOW_HTTP=1` baked into a scratch image),
the OBS container attached to the rig network by hand, and the rest-api
answering `ingest:7001`. Found on the way: an OBS container restarted
outside the manager is kept as *stopped* by it, so a later delete leaves
the container running (production sets no restart policy, so only a
hand restart does this). The contract every part builds against:

**The home half is on hold** (the plugin runs only in
our cloud OBS, §14 "Where the plugin runs"): the device-code login, the
website pages, token storage on a home PC and the login inside OBS
(SWIRL-220, SWIRL-225, the home parts of SWIRL-224 and SWIRL-226). The
bullets marked *on hold* stay as the design for when a home plugin comes
back; only the cloud path is built now (SWIRL-219, 221, 222, 223).

- **Plugin token:** `swlp_` + 32 random bytes as base64url, one per OBS
  instance, returned once, stored only as its SHA-256
  (`obs_plugin_instances`, the unit of revocation). Cloud:
  obs-instance-manager gets a new one for every new container. Home (*on
  hold*): from a device-code login.
- **Plugin session** (`plugin_sessions`, shaped like `live_sessions`,
  secret encrypted at rest): 24 h, renewed in place by the plugin 1 h
  before the end (the SWIRL-140 rules); one open session per instance, a
  new one revokes the instance's open ones; revoking an instance revokes
  its sessions in the same statement.
- **Plugin, with its token** (`Authorization: Bearer`):
  `POST /api/obs-plugin/sessions` → `session_id`, `session_secret`,
  `protocol_version`, `ingest`, `expires_at`, `expires_in`, `latency_ms`,
  `instance`, `account` (encodings as §4.2). 401 = the token is dead (the
  plugin deletes it and stops asking), 403 = the account has no access,
  429 with `Retry-After`. `POST …/sessions/:id/renew`, `POST
  …/sessions/:id/end`. No route gives an existing session's secret to a
  token holder. *On hold:* `DELETE /api/obs-plugin/instance` (log out).
  As built (SWIRL-219): `instance` is `{id, name}`, `account` is
  `{display_name}` (always a string, empty when the account has no name).
  A dead token gets 401 on all three routes; a session that is not this
  instance's open one gets 404 on renew and end. A rest-api or database
  error is a 5xx, never a 401 or a 403, so the plugin keeps its token and
  tries again. `GET /api/obs-plugin/feeds` (SWIRL-227, the feed picker) →
  `{"feeds":[{"id","name"}]}` of the account, no keys; the same 401, 403
  and 429 as the session routes, `Cache-Control: no-store`. Limits a
  minute: per instance 6 creates, 10 renews, 10 ends and 30 feed lists;
  per IP (an IPv6 /64 counts as one) 120 calls with a token that doesn't
  work, for create, for renew and end together, and for feeds. An OBS that
  is new to rest-api and calls from an IP without calls left waits 10 s at
  most; its `Retry-After` says so. rest-api remembers a dead token for 5 s
  (a valid one is read from the database at every call, so a revoke bites
  at once).
- **Device-code login** (*on hold*; no login needed): `POST
  /api/obs-plugin/device-codes` → `device_code`, `user_code`,
  `verification_uri`, `verification_uri_complete`, `expires_in` (600),
  `interval` (5); `POST /api/obs-plugin/device-codes/token` → the token
  once, else 400 with `authorization_pending`, `slow_down`,
  `access_denied` or `expired_token`.
- **Website user** (*on hold*): `GET /api/obs-plugin/device-codes/:user_code`,
  `POST …/approve`, `POST …/deny`; `GET`, `DELETE` and `PATCH` on
  `/api/obs-plugin/instances[/:id]` (list, revoke, rename).
- **obs-instance-manager** (its node key): `POST` and `DELETE
  /api/obs-nodes/instances/:id/plugin-token`; deleting the instance
  removes the token and sessions (FK cascade).
- **As built (SWIRL-221):** `POST …/plugin-token` → `201 {"token":"swlp_…"}` with `Cache-Control: no-store`; `DELETE` → 204, also with no row or a revoked row. Another node, an unknown or a malformed id: one `404 {"error":"Instance not found"}`; a database error is a 500. Two SQL functions (service role only, migration `20270227100200_obs_plugin_sessions.sql`) do it in one transaction: `issue_cloud_plugin_token` (new `token_hash` on a live row, or delete a revoked row and insert a new one, or insert) and `revoke_cloud_plugin_token`. Revoking an OBS node's key in web-admin revokes the tokens of its instances, and `POST` gives none on a key that no longer works (404). obs-instance-manager asks for a token right before it creates a container (not for an adopted one), copies it in as `/run/swl-plugin-token` (root 0400) with `putArchive` before start, so it is not in `docker inspect` (SWIRL-442), passes `SWL_API_URL` (its own `REST_API_URL`), and revokes on stop; a failed issue starts the instance without a token. On every start the container entrypoint copies the file to `/dev/shm/swl/plugin-token` (0400 app, tmpfs) and binds it read-only into the jail at `/run/swl/plugin-token` as `SWL_PLUGIN_TOKEN_FILE`. The input file stays in the container's own layer (root 0400) until the manager removes the container (on stop, or on the next start or delete after an out-of-band exit), so a `docker restart` gets the same token and a new session (SWIRL-463).
- **Ingest** (its node key): `GET
  /api/ingest-nodes/plugin-sessions/:session_id` → `session_id`,
  `session_secret`, `protocol_version`, `user_id`, `instance_id`,
  `output_keys` (the account's), `feeds` (`[{"id","output_key"}]`, the
  account's feeds, SWIRL-227; a missing field is no feeds), `created_at`,
  `expires_at`, `latency_ms`, `client_build` (the plugin's build
  `"x.y.z"` stored at session create, or null; SWIRL-327: missing, null
  or unreadable is 0.0.0 and never fails the lookup, §4.10); one 404 with
  `revoked: true` for every dead case (§4.2); misses are counted as in
  SWIRL-180 with their own counters, and the request limit is 60/s, burst
  200: a node with `max_plugin_conns` plugins does 34 re-checks a second. As
  built (SWIRL-219): `output_keys`
  is every active output key of the account, oldest first, read at every
  lookup. A plan or database read that fails is a 5xx, not a 404 (also for
  the phone lookup since SWIRL-219), so the ingest keeps the connection
  as for any failed re-check.
- **Settings in rest-api:** `LIVE_PLUGIN_SESSION_LIFETIME_S` (86400,
  60..=86400), `LIVE_PLUGIN_LATENCY_MS` (300, 100..=2000),
  `LIVE_PLUGIN_INGEST_ENDPOINTS` (fallback only, see the next item),
  `LIVE_PLUGIN_MIN_VERSION` (unset by default; an older plugin gets 426
  when it opens a session, §4.10).
- **One node per account (SWIRL-418):** phone and plugin sessions store
  `node_id`, and each follows the node of the account's other open session,
  because the ingest only meets plugin and feed on one node (the plugin
  dials only the first endpoint). The plugin gets the node's `plugin_host`/
  `plugin_port` (`ingest_nodes`; a host that isn't 1-253 visible ASCII
  characters counts as none); no node with that address means the env
  list and no node. A node looks up only sessions bound to itself or to no
  node. A renew is a 404 when the plugin's node no longer
  takes plugins, or it is unbound while such a node exists: the plugin then
  makes a new, bound session at expiry. Not yet: load-based pick and a
  fallback node (SC2).
- **Tables, as built (SWIRL-219):** a cloud row of `obs_plugin_instances`
  must have its OBS instance's owner (foreign key on id and owner), there
  is one row per OBS instance, and a revoked row stays revoked. So a new
  token for a cloud OBS is either a new `token_hash` on its live row (its
  open sessions are revoked by a trigger) or, after a revoke, delete the
  row and insert a new one. `create_plugin_session`,
  `renew_plugin_session`, `revoke_obs_plugin_instance` and
  `purge_old_plugin_sessions` (daily, 7 days) are the only writers.
- **Local test token (SWIRL-219), dev only:**
  `apps/rest-api/src/dev/local-plugin-token.ts` makes a
  home instance in the local Supabase and gives its token out once
  (`bun run local-plugin-token create --user <name> --out <file>`, also
  `list` and `revoke`). It refuses anything but the local Supabase.
- **Ingest** (built, SWIRL-222, §5.3 "Plugin connections"): an unknown
  plugin session id is looked up like a phone session (dev file first
  when set); `created_at` at or after the
  process start; an id is derived once per process; a connection ends at
  `expires_at` or when a re-check answers 404; re-check every 30 s (not
  while idle), so a revoked instance loses its media within 35 s and its
  plugin knows within about 41 s. A failed re-check keeps the connection.
- **Plugin:** HTTPS in a new crate `crates/plugin-auth` (`ureq`,
  `rustls` with `ring`, the system's trust store), on a worker thread;
  the session secret never crosses into C. Token: a file named by
  `SWL_PLUGIN_TOKEN_FILE` that the plugin only reads (cloud). *On hold:*
  storage on a home PC (Windows Credential Manager, Linux a 0600 file).
- **Plugin client, built (SWIRL-223 part 1 and 2):** `plugin_auth::Client` with `create_session`,
  `renew_session`, `end_session`. What it expects from the rest-api, on
  top of the bullets above: create answers **201**, renew **200**, end
  **204** (any other 2xx is "unexpected status"); `instance.id` is a JSON
  string; `expires_in` is 1..=86400; `latency_ms` 100..=2000; 1 to 8
  ingest endpoints; `Retry-After` in whole seconds (capped at 1 h); the
  answer is at most 64 KiB. Its own rules: base URL from `SWL_API_URL`
  (no built-in address: without it "not configured"); HTTPS only, plain
  http only to a literal loopback IP (`localhost` does not count) or with
  `SWL_PLUGIN_ALLOW_HTTP=1`, which gives a warning (dev only: for a
  local rest-api on plain http, never set in production); no redirects; no proxy
  from the environment; 3 s to connect, 10 s in all. The token file is
  read at each call, must be a regular file without any permission bit
  for group or others (0600 or 0400), and hold `swlp_` + 43 base64url
  characters. Token, answer and secret are in zeroizing buffers; errors
  are a status code or a fixed text. A 401 tells the token source to
  forget the token (the file source does nothing: the file is the
  entrypoint's).
  Part 2: `plugin_auth::Worker` owns the client on one thread
  (`swl-auth`) and the shim uses it through the C API (§11.4). Without
  the dev connection file the plugin asks for a session when it needs a
  client (the first start, a failure, a loss), and the core starts the
  client from it; the secret and the token never reach C. Waits before
  the next request, held by the core: transport error, 5xx or a bad
  answer 2 s, doubling to 30 s, back to 2 s after a success; 429 its
  `Retry-After`, else 10 s; 403 60 s, the token kept; 401 10 s, and the
  refused token is never sent again on any route (an in-memory SHA-256
  fingerprint): a different token in the file is tried, so a replaced
  token recovers by itself. The churn guard: while the ingest is down,
  every new client is lost after about 5 s, and each new session would
  revoke the last and run into the limit of 6 a minute. So after a
  create the next one waits 5 s, then 10, 20, 40 and 60 s, as long as
  each session's client was never connected for 30 s; a session whose
  client stays connected 30 s ends the guard. Renewal is the phone's
  rule (§6), written again for the worker (`crates/sender` is not
  linked): due at t + E − min(1 h, E/2), only while the client is
  connected, the next one from the new `expires_in`, a 404 stops it, a
  401 makes the state "unauthorized", other errors retry after 5, 10, 20,
  40, then every 60 s, never past the expiry. At OBS exit the newest
  session is ended (1 s at most); a session that a newer one replaced is
  not.

**Restart after a failure (SWIRL-130):** a plugin client whose thread
fails cannot continue (its counter is gone with it), so a new client
needs a new session. The rule is enforced in the core, not by the
callers: every client the C API starts goes through one check that
refuses a `session_id` or a secret any earlier client of the process
used, also a stopped or failed one (`crates/ffi/src/used_credentials.rs`;
it keeps the session id and a domain-separated SHA-256 fingerprint of the
secret, never the secret). With the dev file that means: after a failure
the plugin waits for a new `plugin-test-stack.sh session`. Without the
dev file the exchange is the shim's credential source
(`new_credentials()` in `plugin-main.c`, SWIRL-223): the failed client is
stopped first, then a new session is asked for and a client started from
it when it is ready.

**Restart after a lost connection (SWIRL-172).** An ingest restart
forgets the session (and refuses it, §4.3), so the ingest goes silent
for the plugin. The client then reports *lost* (`SWIRL_CONN_LOST`, §11.4)
and the shim looks for new credentials through the same
`new_credentials()` and the same backoff. Make before break: the lost
client keeps running and probing while it looks; if it hears the ingest
again first, the search stops and no session is spent. Only once new
credentials exist is it stopped and replaced. With the dev file: after
the restart, `plugin-test-stack.sh session`; the source is live again a
few seconds later. With the exchange (SWIRL-223) a new session revokes
the lost client's own, so the shim checks once more, right before it
asks, that the client is still lost; if it came back, nothing is asked
for and nothing is spent. Once a session was asked for it is always
used: when it is ready the old client is stopped and replaced, even if it
came back in between (`replaced client stats` in the log).

Third-party SRT/SRTLA feeds (IRL Pro, Moblin, BELABOX) are delivered to OBS
through the same plugin connection: the server demuxes them into frames and
treats them like any other feed. Every feed then uses one path into OBS, and
SRT Media Sources (and their reconnect spam) are no longer needed wherever
the plugin is installed.

