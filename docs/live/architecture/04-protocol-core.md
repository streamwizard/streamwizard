## 4. Protocol

A custom UDP protocol between phone and ingest server. Goals: bonding we
control, full observability, encrypted and authenticated, and metadata timed
to the video.

### 4.1 Concepts

- **Session:** one stream. It outlives connections: links can come and go and
  the session continues. Identified by a 64-bit `session_id`.
- **Link:** one network path (5G SIM 1, LTE SIM 2, Wi-Fi, relay via second
  phone, USB tether). Identified by `link_id` inside authenticated packets,
  **not** by source IP/port, so carrier NAT rebinding doesn't break a link.
  The ingest sends to a link's new address only after a `PROBE` sent there
  is answered from there (SWIRL-509, §5.3 *Links*).
  The ingest takes at most 8 links per session (the sender's `MAX_LINKS`);
  an authentic packet on a further `link_id` is dropped and counted as
  `ignored` (SWIRL-503).
- **Feed:** one media source in the session (`feed_id`). The MVP has one
  feed; multi-cam adds more. Present in the protocol from day 1.

### 4.2 Session setup

1. The phone authenticates against rest-api over HTTPS and requests a
   stream session for a stream key.
2. rest-api returns `session_id`, a random 256-bit `session_secret` and the
   ingest endpoint(s). The ingest server gets the same session data from
   rest-api (node lookup).
3. Each link sends `LINK_HELLO`. A valid AEAD tag proves the sender holds
   the secret; no separate handshake on the UDP path.
4. Resuming after an outage is just sending again. No new handshake or
   authorization (see 6).

Endpoints (SWIRL-46, in rest-api):

- `GET /api/live/keys` (SWIRL-400): the signed-in user's active ingest
  keys as `{ keys: [{ id, label }] }`, never the key value. 30/min per user.
- `POST /api/live/sessions` with the user's Supabase access token and
  `{ "stream_key_id"?: uuid }` (SWIRL-400: the phone never holds the raw
  key). Without an id the account's only active key is used; no key gives
  422 `no_key`, several give 422 `key_required` (the app's Network tab
  picks one and saves the id). Returns `session_id` (the 64-bit wire id as 16
  lowercase hex characters, because JSON numbers can't hold a u64),
  `session_secret` (32 random bytes, base64url without padding),
  `protocol_version`, `ingest` (`[{host, port}]`), `expires_at`,
  `expires_in` (whole seconds until `expires_at`, SWIRL-140, so the phone
  times its renewal on its own monotonic clock), `stream_key_id` (the key
  the session uses), `latency_ms` (the session's latency budget, §4.5) and,
  only with auto-grow, `latency_max_ms` (§4.5), with `Cache-Control: no-store`. An
  unknown or inactive key id, a key id of another account, or an account that
  may not stream (no Cloud OBS plan, banned, being deleted, or `past_due`
  without a running stream) all get the same 403. Rate limited per user,
  stream key and IP (429 with `Retry-After`). An app build below
  `LIVE_MIN_APP_VERSION` gets 426 with a "please update" `message` the app
  shows (SWIRL-149, §4.10).
  Two more optional fields say which stream asks (SW-882): `stream_id`, a
  random UUID the app makes when a person goes live and sends with every
  session of that stream, and `recovering: true` when the app asks by itself
  (refused with 400 without a `stream_id`). While another stream has the
  key's open session, a recovering request gets 409 with code
  `live_elsewhere` and changes nothing (§6). A request without them works as
  before.
- `POST /api/live/sessions/:session_id/end` ends the session (owner only).
- `POST /api/live/sessions/:session_id/renew` (SWIRL-140, owner only)
  moves `expires_at` to now + the session lifetime and returns
  `session_id`, `expires_at` and `expires_in` (`Cache-Control: no-store`).
  Only a session that the node lookup would still return can be renewed,
  and with a `past_due` plan only while a stream is running;
  every other case gets the same 404. Rate limited per user (10 a minute,
  429 with `Retry-After`). The expiry slides: it is never more than one
  lifetime ahead of now. The policy that calls it is in §6.
- `LIVE_SESSION_LIFETIME_S` (rest-api setting, default 86400, 60..=86400,
  anything else stops boot) is the lifetime for create and renew. The
  upper bound is a protocol rule (§4.3, "Session renewal"); short values
  are for tests.
- `GET /api/ingest-nodes/live-sessions/:session_id` with the node API key
  returns the session and its secret to the ingest, with `created_at`
  (RFC 3339, UTC, millisecond precision; SWIRL-132, for the restart rule in
  §4.3) and the same `latency_ms` as the create answer (SWIRL-133). Unknown,
  expired, ended and revoked sessions, an inactive key and a lost plan
  (`past_due` is not lost) all get the same 404 with
  `{"error", "revoked": true}`. The ingest acts only on that body; any other
  404 (a proxy without a backend, a rest-api without the route) is a failed
  lookup to it, like a 5xx. rest-api counts a
  node's lookups of ids it has no session for and reports a node with more
  than 60 in 10 min (per replica); the answer stays the 404, because the id
  can be a running session that was deleted. The route also has a per-node
  request limit for load (30/s, burst 100, 429 with `Retry-After: 1`) that
  real use never reaches.
- `latency_ms` is the session's own value (SWIRL-374): the app's choice from
  the create request (800..=10000 ms, capped at `LIVE_MAX_LATENCY_MS`,
  default 5000, §4.10), stored in the `latency_ms` column. A request without
  it gets `LIVE_LATENCY_MS` (default 2000; anything outside the range stops
  boot).

Sessions live in the `live_sessions` table, with the secret encrypted at rest
(`TOKEN_ENCRYPTION_KEY`). A session expires 24 h after it was created or
last renewed; a running stream renews it (§6), so a stream has no length
limit (SWIRL-140; before it, a stream stopped at 24 h). A new session for a
stream key revokes the key's open ones (unless it is refused with
`live_elsewhere`, above), and rotating or deactivating the key
revokes them too. The phone keeps the secret in memory only. The secret is
the input key material for HKDF (§4.3); the endpoint does no derivation.

Ingest region choice (SWIRL-313). Regions live in the `ingest_regions`
table (slug `id`, `label`, `sort`, `active`); a node belongs to one through
`ingest_nodes.region_id` and announces its live UDP port in
`ingest_nodes.live_port`. A **live node** is linked and ready, not in
`maintenance`, has a host (`public_hostname`, else `public_ip`), a
`live_port` and an active region.

- `GET /api/live/regions` (user token; accounts without Live access get
  the same 403 as create) returns the regions that have a live
  node, ordered by `sort` then `id`, each with one `ping` target
  (`{host, port}`, for SWIRL-314), and `default` (the first one, null when
  none).
- `POST /api/live/sessions` takes an optional `region`. rest-api picks a
  random live node in it (no load check yet); a missing or unknown region
  gets the default region, never an error. The answer says which `region`
  was used.
- With no live nodes in the DB, the endpoints come from
  `LIVE_INGEST_ENDPOINTS` in rest-api's env (dev rigs) and `region` is null.
- The app keeps the choice (Auto or a region id) across restarts. Auto
  pings each region's ping target with the echo of §4.4 (SWIRL-314) and
  sends the fastest; when no region answers, it sends none. When
  the answer's `region` differs from a saved choice, the app resets it to
  Auto.

### 4.3 Crypto

Implemented in `crates/protocol` (SWIRL-14) with RustCrypto
`chacha20poly1305`, `hkdf` and `sha2`. No custom crypto.

- AEAD: **ChaCha20-Poly1305** (RFC 8439).
- Keys: one per direction, HKDF-SHA256 (RFC 5869) over the 32-byte
  `session_secret`, no salt (the secret is fresh random per session),
  32-byte output each. The info string is an ASCII label followed by
  `session_id` as 8 bytes big-endian:

  | Direction | info |
  |---|---|
  | phone → server | `"swl/1 phone->server"` ‖ session_id |
  | server → phone | `"swl/1 server->phone"` ‖ session_id |
  | plugin → server | `"swl/1 plugin->server"` ‖ session_id |
  | server → plugin | `"swl/1 server->plugin"` ‖ session_id |

  The phone seals with phone → server and opens with server → phone; the
  server the other way round. A datagram sent back to its sender fails
  the tag. A plugin connection (§11.2, SWIRL-26) is its own kind of
  session with its own labels: `Role::PluginClient` (OBS) seals
  plugin → server and opens server → plugin, `Role::PluginServer` (ingest)
  the reverse. Only a role and its peer interoperate: a phone key never
  opens a plugin packet and vice versa, even with the same secret and
  `session_id`. Nonce, counter and replay rules are the same for both
  kinds.
- Nonce (96 bits) = 4 zero bytes ‖ `tx_counter` (u64 big-endian).
- AAD = the 20 clear-header bytes exactly as on the wire. The receiver uses
  the bytes it received, not a re-encoding of the decoded header, so flag
  bits that v1 ignores are still authenticated.
- `tx_counter` is a **per-direction transmit counter**, one for all links of
  that direction. The sender assigns it when it seals; the caller can't pick
  one. Every transmission gets a new counter, including retransmits and
  duplicate sends of the same media packet on a second link.

  This matters: sending the same media packet on two links with the same
  nonce but a different header (`link_id` in AAD) would reuse a Poly1305
  one-time key and allow forgeries.

  The counter also orders transmissions: the receiver uses it to tell an
  original from a retransmit (§4.5, SWIRL-96). For that to be exact, the
  sender seals an original when it schedules it, in `seq` order, not when
  a per-link queue lets it out. A late-sealed original is not unsafe; it
  only costs a reorder sample.
- Counter end: counters start at 0 and the last one used is `u64::MAX - 1`.
  After that sealing fails (`CounterExhausted`) and the session needs a new
  one; the counter never wraps. In practice this is never reached. Skipping
  counters is harmless; only reuse is unsafe.
- **A session secret must never be reused after its counter state is lost**
  (for example an app restart): the counter would start at 0 again and
  repeat nonces. The app keeps the secret in memory only and requests a new
  session each time. The same holds for the OBS plugin: **one secret per
  plugin process run**. Restarting the plugin with the same secret would
  restart its counter at 0. The dev credentials of SWIRL-26 (§11.2) are
  therefore one-shot: a fresh random `session_id` and secret per run.

  The rule holds for the **ingest side** too (SWIRL-128). Its server keys
  hold the server → phone counter and the phone → server replay window;
  deriving them again for a session that is still in use would reuse
  server → phone nonces, accept every captured phone datagram again
  (fresh window), and make the phone's window reject every server packet
  (`ACK`, `NACK`, `FEEDBACK`) until the new counter passes the old one,
  so nothing gets repaired for about as long as the stream had run. So
  the ingest derives a phone session's keys **at most once per
  `session_id` per process**, in one place (the key ring, §5.3): an idle
  session's keys are **parked** with their counter and window and reused
  when it returns; once a session's keys are gone (expired, revoked,
  failed, evicted) the id is never derived again and the phone needs a
  new session. Dev plugin connections keep their keys for the process;
  a looked-up plugin connection keeps them until it ends, and then its
  id is spent and never derived again (SWIRL-222, §5.3).

  **Ingest restart** (SWIRL-132). A restart loses all key state while
  the phone keeps sending on its session. So the ingest records its
  process start (wall clock, when `ingest serve` binds, before the
  socket exists) and derives only sessions whose `created_at` (§4.2) is
  **at or after** it; an older session may have been used by the
  previous process. A lookup without `created_at` (older rest-api) is
  refused too (fails closed, logged with the field name). A refused
  session is treated like a spent id (no keys, negative cache, spent in
  the key ring until its `expires_at`, logged once,
  `sessions_before_start`); it gets no answer, and the phone requests a
  new session (§6). Nothing is persisted and the wire is unchanged.
  There is no tolerance margin: the database and node clocks must be NTP
  synced (§5.3). If a session created just after the restart is refused,
  the phone's recovery requests one more.

  The same rule holds for the dev plugin sessions (SWIRL-172): each
  entry of `SWL_PLUGIN_DEV_SESSIONS` has a `created_at`, and only
  entries created at or after the recorded process start get keys.

  **Session renewal** (SWIRL-140). A renewed session keeps its id,
  secret, keys, counters and replay window; only `expires_at` moves
  (§4.2, §6). Renewal must never let an id that the ingest has spent be
  derived again. Three rules keep it so:
  1. rest-api renews only to now + the lifetime, at most 24 h
     (`LIVE_SESSION_LIFETIME_S` ≤ 86400), and only sessions that are
     still valid;
  2. the phone renews only while its sender is connected, so a session
     the ingest stopped answering is not renewed (recovery replaces it);
  3. the key ring keeps a spent id for at least 24 h + 5 min **after it
     was spent** (not only after it was derived), and the ingest clamps
     any looked-up `expires_at` to at most 24 h ahead.

  So a spent session can be valid at rest-api for at most 24 h plus a
  renewal already in flight (3 s + a 10 s request timeout) after it was
  spent. The key ring outlasts that. The 5 min margin also covers clock
  skew between the database and the node.
- Receive checks, cheap ones first:
  1. clear header decodes (version, type, length);
  2. `session_id` is this session's;
  3. length holds header + tag and at most `MAX_BODY_LEN` of body;
  4. replay window: below the window is dropped as too old, a counter
     already seen as a replay (no state change yet);
  5. tag verifies (decrypts in place);
  6. only then the counter is recorded in the window, so forged packets
     never move or fill it;
  7. the body decodes.
- Replay window: a sliding bitmap over the last **16384** counters
  (`REPLAY_WINDOW`, 2 KiB per session and direction) below the highest
  accepted one. Newer counters move the window; counters inside it are
  accepted once in any order, so reordering across links is fine. 16384
  is about 12 s at 1360 datagrams/s (8 Mbit/s video, audio and 60 % FEC),
  beyond the largest latency budget (10 s, §4.5).
- Keys are zeroized when dropped and never appear in `Debug` output, logs
  or errors.

### 4.4 Packet format (v1)

Implemented in `crates/protocol` (SWIRL-13). All integers are big-endian.
Every datagram is:

```
| clear header (20 B) | body (encrypted) | tag (16 B) |
```

The clear header is authenticated as AAD and is needed to route and
decrypt. The body is encrypted. Everything beyond routing stays encrypted.
The server decrypts every packet, so all of it is visible in server-side
traces; outsiders see nothing useful.

**Clear header** (20 B):

| Field | Size | Note |
|---|---|---|
| version | 1 B | `1`. Any other value: decode error. `0xFF` is reserved for the region ping echo (below) and is never a version |
| type | 1 B | packet type, see below. Unknown value: decode error |
| link_id | 1 B | |
| flags | 1 B | v1 defines no bits. Written as 0, ignored on decode |
| session_id | 8 B | |
| tx_counter | 8 B | per-direction transmit counter, the AEAD nonce |

Because unknown flag bits are ignored, the receiver uses the header bytes
as received as AAD, not a re-encoding of the decoded header.

**Packet types:**

| Value | Type | Direction | Body |
|---|---|---|---|
| 1 | `LINK_HELLO` | phone → server | link announcement |
| 2 | `DATA` | phone → server | media header + media bytes |
| 3 | `ACK` | both | cumulative + selective ACK of `seq` |
| 4 | `NACK` | both | missing `seq` ranges |
| 5 | `PROBE` | both | RTT, keepalive, clock offset |
| 6 | `FEEDBACK` | server → phone | bitrate target, keyframe request, link stats |
| 7 | `METADATA` | phone → server | timed data (GPS, speed, battery, heart rate) |
| 8 | `CONTROL` | both | commands (§7.1) |
| 9 | `RETURN_DATA` | server → phone | return feed, same layout as `DATA` |
| 10 | `FEC_REPAIR` | phone → server | Reed-Solomon repair shard over a block of `DATA` (§4.5) |

The directions are those of a phone session. On a plugin connection
(§11.2) the server is the media sender: `DATA` goes server → plugin
(`feed_id` = the plugin's subscription slot), `ACK` and `NACK` for it go
plugin → server, `PROBE` and `CONTROL` both ways. `LINK_HELLO`,
`FEEDBACK`, `METADATA` and `RETURN_DATA` are not used there yet.

Value 0 is reserved for packet types, frame types and link kinds, so a
zeroed buffer never decodes.

**Region ping echo** (SWIRL-314, `crates/protocol/src/echo.rs`). The only
datagram the live UDP port answers without a session: the app pings each
region's ping target (§4.2) with it to pick Auto's region. No crypto, no
header, exactly 16 B each way:

| Datagram | Bytes |
|---|---|
| request | `FF 53 57 4C 50 49 4E 47` (`0xFF` "SWLPING"), nonce 8 B |
| reply | `FF 53 57 4C 50 4F 4E 47` (`0xFF` "SWLPONG"), the request's nonce |

- The first byte `0xFF` is never a protocol version, so a session decoder
  rejects both and no echo is ever a session packet. Only an exact
  request is one: any other length or magic goes on as a session
  datagram and is dropped as `malformed` (charged like any).
- **No amplification:** the reply is exactly as long as the request. A
  reply is not a request, so two ingests cannot be made to answer each
  other forever.
- **Before everything else:** the ingest answers it before the clear
  header, the invalid-packet budget, any session or key ring lookup, and
  the lookup budget, and never charges or spends either budget (§5.3).
  Its only state is the echo limiter's bounded per-source table.
- **Rate limits** (`EchoLimits`, `ratelimit.rs`): per source (IPv4
  address, IPv6 /64, as the invalid-packet budget) burst 20, 5/s; then
  the node, burst 200, 200/s. Over either, or with a full send buffer, the request is
  dropped unanswered (`echo_dropped`; answered: `echo_replies`). A source
  over its own budget takes no node token.
- Without a ping answer, Auto uses the default region. The uplink is not
  touched: session datagrams never meet the echo budget.
- **The app** (Auto only, `RegionPing.kt`): the whole choice ends after
  1.5 s, and a region that has not answered by then does not count. It
  pings on the network the stream's first link will use (Wi-Fi, Ethernet,
  then cellular, waiting for the link requests as the first link does;
  the default network when the links are not started yet, for a session
  got before Go Live, or when a VPN refuses the bind). Per region the host
  is resolved once on that network, then 3 echoes go out at once, each
  with its own nonce and socket and a 1 s timeout. A region needs at
  least 2 answers; the lowest median of its answers wins. No region
  qualifies, a failed region list, or fewer than two regions with a ping
  target: no region is sent (the server default). A mid-stream new
  session (SWIRL-132) does not ping: it asks for the region the old
  session got.
- **Rollout:** ingests must answer the echo before an app that pings
  ships. Otherwise every multi-region stream start waits out the 1.5 s
  deadline and gets the default region.

**Media header** (`DATA`, `RETURN_DATA`, 23 B, 27 B with a `pts_offset`),
followed by the media bytes:

| Field | Size | Note |
|---|---|---|
| seq | 4 B | per session and direction, wrapping. `ACK`/`NACK` refer to it. A retransmit keeps its `seq` |
| feed_id | 1 B | media source (§4.1) |
| capture_ts | 8 B | microseconds. On the phone link the phone's capture clock (`CLOCK_BOOTTIME`); the server converts it with the clock sync (§4.8). On a plugin connection the ingest's release time on the connection clock (§5.3), with the original recoverable through `CLOCK_MAP` (below). With a `pts_offset` the frame's decode time |
| frame_type | 1 B | bits 0–6: 1 video key, 2 video delta, 3 video config (parameter sets), 4 audio, 5 audio config. Bit 7 (`PTS_OFFSET_FLAG`, SWIRL-174): a `pts_offset` follows `frag_count` |
| priority | 1 B | scheduler hint, higher is more important |
| frame_seq | 4 B | frame number per feed, wrapping |
| frag_index | 2 B | `0..frag_count` |
| frag_count | 2 B | `1..=3676` (`MAX_FRAG_COUNT`) |
| pts_offset | 4 B, only with bit 7 | presentation time − `capture_ts`, µs, `1..=1 000 000` (`MAX_PTS_OFFSET_US`). Absent means 0; 0 is never written (the flag with 0 is a decode error). The same in every fragment of a frame |

**`pts_offset`** (SWIRL-174): video with B-frames goes in decode order,
`capture_ts` its decode time (rising, so the jitter buffer's "one release
per `frame_seq`, never back in time" holds) and presentation time =
`capture_ts` + `pts_offset`; the receiver's decoder gets DTS = `capture_ts`
and PTS = `capture_ts` + `pts_offset`. Only the ingest sends it, only on a
plugin connection (an SRT sender's B-frames, §5.3), and only to a plugin
whose `SUBSCRIBE_SET` has `CAP_PTS_OFFSET` (below). Why bit 7 of
`frame_type` and not a clear-header flag: a decoder without SWIRL-174 reads
0x81/0x82 as an unknown frame type and drops the packet (§4.10), while it
would ignore a header flag and read the 4 bytes as media. A fragment with
it carries 4 bytes less media (1137 B); a frame that would need more than
`MAX_FRAG_COUNT` such fragments (over ~3.99 MiB) is not sent. Not on
FEC-protected frames (FEC is phone → server; phones send none).
The media bytes are **elementary-stream frames** (video NAL units, audio
frames), fragmented across datagrams. They must not be empty. The phone does
not mux MPEG-TS; the server builds MPEG-TS (or hands frames to the OBS
plugin) from the received frames. This gives the scheduler exact frame types
and boundaries for prioritization and avoids TS overhead on the cellular links.

**Payload rules** (SWIRL-19; the contract for the Android encoder,
SWIRL-16/17). The ingest records and later muxes exactly this:

| Frame type | Media bytes |
|---|---|
| video key / delta | One complete **Annex B access unit** in decode order, start codes included. It may carry parameter sets in-band. A keyframe is a random access point (H.264 IDR, HEVC IRAP) |
| video config | The **Annex B parameter sets** only: H.264 SPS + PPS, HEVC VPS + SPS + PPS. The codec is detected from the first NAL unit: H.264 `nal_unit_type` 7, HEVC type 32 or 33 |
| audio | One raw **AAC-LC access unit** (1024 samples), no ADTS header |
| audio config | The **AudioSpecificConfig** (ISO 14496-3, 2+ bytes): AAC object types 1–4, a sampling frequency index (no explicit rate), channel configuration 1–7 |

- `VIDEO_CONFIG` goes before the first keyframe **and again before every
  keyframe** (same `capture_ts`), `AUDIO_CONFIG` before the first audio
  frame and again with every `VIDEO_CONFIG`. They are a few dozen bytes;
  resending them lets the receiver start at any keyframe, e.g. after packets
  lost at stream start (§5.3) or a session looked up again after an idle
  timeout.
- No B-frames from phones in v1: decode order is presentation order,
  `capture_ts` is the presentation time of the frame and `pts_offset` is
  absent. (The ingest's plugin connections carry B-frames of SRT senders
  with `pts_offset`, above.)
- Audio `capture_ts` is the capture time of the first sample an access unit
  decodes to, when the stream is decoded from its first access unit without
  trimming priming (the ffmpeg/OBS behaviour for raw AAC and MPEG-TS). The
  phone accounts for the encoder delay (SWIRL-17, §3.4), so the receiver uses
  `capture_ts` as the PTS directly. The first access units carry priming and
  are stamped before the first captured sample.
- One feed may carry both audio and video. The sender hands frames to the
  protocol in capture order (§4.5), so `frame_seq` order is capture order.

**Other bodies:**

| Type | Layout | Rules |
|---|---|---|
| `LINK_HELLO` (19 B) | link_kind u8, version major u16, minor u16, patch u16, send_ts u64, first_seq u32 | link_kind: 1 Wi-Fi, 2 cellular, 3 Ethernet, 4 relay (§9), 255 other. send_ts on the sender's clock (µs). first_seq: the sender's first media `seq` of the session, the same on every link; the receiver tracks gaps from it (§4.5). Added in SWIRL-95 (was 15 B); the protocol version stays 1 because nothing with the old layout was deployed |
| `ACK` | next_expected u32, count u8, count × (start u32, count u16) | Every `seq` before `next_expected` arrived or was given up by the receiver (§4.5); `next_expected` did not arrive. Ranges list received seqs after it: ascending, with a gap between ranges, within 2^31 of `next_expected`. Max 32 ranges |
| `NACK` | count u8, count × (start u32, count u16) | 1 to 64 ranges, any order. Range count ≥ 1 |
| `PROBE` (21 B) | probe_id u32, is_reply u8, send_ts u64, echo_ts u64 | is_reply is 0 or 1. A reply copies probe_id, echoes the request's send_ts in echo_ts and puts its own clock in send_ts |
| `FEEDBACK` | target_bitrate_kbps u32, flags u8, count u8, count × (link_id u8, rtt_us u32, loss u16, recv_rate_kbps u32), [fec_parity_pct u8], [latency_ms u16] | Flag bit 0: keyframe request. Flag bit 1: `fec_parity_pct` follows the links (FEC parity in %, 0 = off, 0..=100; SWIRL-281). Flag bit 2: `latency_ms` follows that, the ingest's current delay budget in ms (auto-grow only, to a build that has it; §4.5, §4.10, SWIRL-391). Other bits written as 0, ignored on decode. target_bitrate_kbps 0: no target in this message (keep the current bitrate). loss in 0.01 % (0..=10000). Max 16 links |
| `FEC_REPAIR` (12 B + shard) | first_seq u32, count u16, index u8, parity_count u8, scheme u8, shard_len u16, flags u8, shard | Repair `index` of `parity_count` (m, 1..=64) for the `DATA` bodies of seqs `first_seq .. first_seq + count` (k, 1..=64). scheme 1: RS over GF(2^16), Leopard layout of `reed-solomon-simd`; flags 0. Each protected body becomes a shard: its length u16, the body, zero padding to `shard_len` (even, ≥ 2). Protected frames are cut at `FEC_FRAGMENT_PAYLOAD`, so a full shard (2 + 23 + 1127 = 1152 B) fits a body of `MAX_BODY_LEN`. Sealed like any packet with its own counter, never resent. Anything else is a decode error |
| `METADATA` | feed_id u8, capture_ts u64, kind u8, payload | kind: 1 GPS, 2 speed, 3 battery, 4 heart rate. kind is a plain byte, so new kinds need no version bump. Payload may be empty |
| `CONTROL` | command u16, payload | Commands are defined by the features that use them (below). Payload may be empty |

**`CONTROL` commands** (`crates/protocol` `plugin`, SWIRL-26). The command
number is a plain u16, so new commands need no version bump. `0x01xx` is
the plugin connection's range, `0x00xx` the phone session's.
`SESSION_END` (SWIRL-137, `crates/protocol` `body`) is the one event: the
phone sends 3 copies on every link, 20 ms apart, each a fresh
authenticated packet; the first one ends the session. `GONE` (SWIRL-284)
is advisory: one copy per NACK, and a lost one is replaced by the next
NACK's. `SUBSCRIBE_SET` and `FEED_STATE` carry
**state, not events**: every message holds the full set, so loss and
duplicates repair themselves. `KEYFRAME_REQUEST` (SWIRL-27) is idempotent
and repeated until answered. `CLOCK_MAP` (SWIRL-101) carries state too:
the current mapping per slot, repeated by the server, so loss repairs
itself without ACKs.

| Command | Direction | Payload | Rules |
|---|---|---|---|
| `0x0001 SESSION_END` | phone → server | empty | The streamer stopped: the ingest ends the session at once (reason `stopped`, keys spent, §5.3) instead of waiting for the idle timeout. Sent by `Sender::stop` (and `Sender::end`, which the app calls before it releases its networks). Copies after the first are dropped as replays or as a spent id. The server ignores a payload |
| `0x0002 GONE` | phone → server | a `NACK` body: range_count u8, count × (start u32, count u16) | NACKed seqs the phone will not resend (video of a broken chain, packets dropped un-ACKed; §4.5). The ingest gives up those still missing instead of NACKing them until their deadline. Sent only when that list is not empty. A seq an earlier NACK already queued for resend may still arrive once (taken as late, harmless). Same rules as `NACK` (1..=64 ranges); the phone sends the first 64 if there are more. Malformed: ignored |
| `0x0003 LATENCY_RESET` | phone → server | seen_ms u16 | "Back to normal delay" (auto-grow, §4.5, SWIRL-391): the ingest sets the start budget again. seen_ms: the `FEEDBACK` `latency_ms` the sender last got when asked (the delay the button acted on); a sender that never got one sends nothing. 3 copies on every link, 20 ms apart, all with the same seen_ms. The ingest resets only while its budget (ms) is ≥ seen_ms, so a late copy after a newer grow is ignored; a reset at the start budget does nothing. Any other payload length: ignored |
| `0x0004 PRIVACY` | phone → server | change u32, on u8 (0 or 1), scene uuid 16 bytes only when on | The privacy button's backup (SWIRL-441, §17.8): switch the streamer's cloud OBS to this scene. 3 copies on every link 20 ms apart, then one per second for 30 s, no answer. `change` counts up per sender; the ingest acts only on one higher than the last it saw, so copies and late ones are ignored. When the phone comes back from an outage while privacy is on, it sends the same scene under a new number. On: the ingest posts it to rest-api. Off: it stops its retries. Any other length or `on` value: ignored. Additive: an older ingest ignores it |
| `0x0101 SUBSCRIBE_SET` | plugin → server | version u32, part u8, part_count u8, count u8, count × (slot u8, key_len u8, key), [caps u8] | caps (SWIRL-174): one byte after the entries when not 0 (never written as 0: a decode error), the same in every part of a version (else the version is dropped like other disagreeing parts); absent = 0, a plugin before SWIRL-174. Bit 0 `CAP_PTS_OFFSET`: the plugin takes `DATA` with a `pts_offset`; other bits are written as 0 and ignored. The full desired set of `(slot, output key)` subscriptions, idempotent. version ≥ 1, +1 per change, never reused within a connection. part_count 1..=8, part < part_count. At most 64 subscriptions in total, slots strictly ascending within a part and across parts in part order; a part has at least one entry unless the set has a single part (the empty set is one empty part). Key 1..=128 bytes of printable ASCII without spaces (`0x21..=0x7E`; today's keys are 64 hex characters). The key may also be a feed id of the account (a uuid), which the server resolves to its output key (SWIRL-228, §11.1). No other trailing bytes. Needs an ingest with SWIRL-174 (an older one rejects a part with caps; the ingest deploys first, §4.10) |
| `0x0102 FEED_STATE` | server → plugin | version u32, count u8, count × (slot u8, state u8) | version = the `SUBSCRIBE_SET` version the server has applied (0: none yet), one entry per slot of that set. state: 1 live, 2 offline, 3 unknown key, 4 degraded, 5 down, 6 recovering (4..=6: the ingest's outage state, SWIRL-40, §6; an older plugin rejects them: gate new states per §4.10; 0 reserved; unknown values are decode errors). At most 64 slots, strictly ascending. No trailing bytes |
| `0x0103 KEYFRAME_REQUEST` | plugin → server | count u8, count × slot u8 | Slots whose decoder needs a keyframe now (lost video frame on the ingest → plugin link, decode error). 1..=64 slots, strictly ascending, no trailing bytes. The server asks the phone session behind each slot that is subscribed and live for a keyframe (`FEEDBACK` path, deduped per feed, §5.3); other slots are ignored. The plugin repeats a slot at most once per second until a keyframe for it arrives |
| `0x0104 CLOCK_MAP` | server → plugin | count u8, count × (slot u8, flags u8, valid_from u64, ts_offset i64, clock_offset i64) | Per-slot mapping from the re-stamped `capture_ts` (ingest release time on the connection clock, §5.3) back to the phone: original `capture_ts` = re-stamped + ts_offset; phone clock = connection clock + clock_offset (µs, two's complement). A partial update: any subset of the subscribed slots. An entry applies to the slot's frames with re-stamped `capture_ts` ≥ valid_from; earlier frames keep the previous mapping. The receiver replaces a slot's entry only with one whose valid_from is ≥ the current one's (a reordered older message never wins; an equal valid_from, a repeat or refined mapping, applies). flags bit 0 clock_synced (clock_offset valid); other bits must be 0, and clock_offset must be 0 when the bit is clear (decode errors otherwise). 1..=40 entries (26 B each), slots strictly ascending, no trailing bytes |

- **Why parts:** 64 keys of 128 bytes are 64 × 130 = 8320 B, but a
  `CONTROL` payload holds at most 1162 B (`MAX_BODY_LEN` − 2). The encoder
  packs entries greedily into parts of up to 1154 B of entries (one byte
  kept for the caps), so every
  part but the last holds at least 8 maximum-size entries and 8 parts
  always suffice. Realistic sets fit one part (up to 17 keys of 64
  characters).
- **Assembly** (`SubscribeAssembler`, server side): one version in
  progress per connection (at most 8 parts). A version is applied once all
  its parts are in; a part of a newer version discards the one in
  progress; parts of the applied or an older version are stale and
  ignored, so reordered resends never roll the set back. Parts of one
  version that disagree (part count, a repeated part with other entries,
  slots out of order across parts, more than 64 in total) drop the
  version in progress; the applied set stays.
- The plugin resends all parts of its newest version until a `FEED_STATE`
  echoes that version. The server sends `FEED_STATE` on every change and
  in every heartbeat reply (§5.3).
- With real plugin auth (later), a key outside the connection's account
  is reported as unknown key, exactly like a key that does not exist.
- Output keys are credentials: never in logs (at most a 4-character
  prefix; the SRT output logs none, SWIRL-503) and never in `Debug` output (`OutputKey`
  has no `Display`; its `Debug` is the same prefix).

**Decoding rules.** Decode never panics. Unknown version, packet type, frame
type or link kind, truncated or oversized input, and fields that break the
rules above are errors. Bodies with a fixed layout reject trailing bytes.
For bodies that end in a payload (`DATA`, `RETURN_DATA`, `METADATA`,
`CONTROL`) the payload is the rest of the body, so a cut inside the payload
still decodes; the AEAD tag catches that. Decoded payloads borrow from the
receive buffer (no copies).

**Sizes** (constants in `crates/protocol`):

| Constant | Value |
|---|---|
| `MAX_DATAGRAM` | 1200 B UDP payload, header and tag included |
| `CLEAR_HEADER_LEN` | 20 B |
| `TAG_LEN` | 16 B |
| `MAX_BODY_LEN` | 1164 B |
| `MEDIA_HEADER_LEN` | 23 B |
| `MAX_FRAGMENT_PAYLOAD` | 1141 B of media per datagram (1137 B with a `pts_offset`, `PTS_OFFSET_LEN` 4 B) |
| `MAX_PTS_OFFSET_US` | 1 s (x264's 16 B-frames at 30 fps reorder by 0.57 s; within the plugin's 1.08 s re-anchor window) |
| `FEC_FRAGMENT_PAYLOAD` | 1127 B of media per datagram of a frame FEC protects |
| `MAX_FRAME_SIZE` | 4 MiB |
| `MAX_FRAG_COUNT` | 3676 |

1200 B is the same conservative size QUIC uses to avoid IP fragmentation,
confirmed on a real LTE carrier (SWIRL-24, 2026-11-27, S24, IPv4):
the phone's path to public hosts carried 1472 B of UDP payload without
fragmentation (1500 B MTU), the path to a fixed line 1464 B (1492 B MTU);
1465–1472 B datagrams to the fixed line vanished without an
error. The carrier gave no IPv6; IPv6's 1280 B minimum MTU allows
1232 B, so 1200 B also fits there and inside a 1280 B VPN tunnel. 5G was
not measured. Going above 1200 B needs path size probing, since an
oversized datagram is dropped silently.

**Fragmentation.** The sender splits a frame into fragments of
`MAX_FRAGMENT_PAYLOAD` bytes (the last one shorter) and gives them
consecutive `seq` values. The receiver reassembles per `(feed_id,
frame_seq)`. It handles fragments out of order and duplicated (for example
the same packet sent on two links). Memory is bounded: frames in flight
(default 512, about 60 fps for the maximum age), bytes buffered (default 16 MiB), frame size and `frag_count`.
Frames older than a maximum age (default 5 s, at least the latency budget)
are evicted. A fragment that disagrees with earlier ones on `frag_count`,
frame type, capture time, priority or `pts_offset` drops the whole frame. Finished frames
are remembered for a while, so late duplicates don't restart them. The
reassembler takes the current time as a parameter and has no clock of its
own.

**Open items:**

- SWIRL-14 (AEAD): done, see §4.3. The sealer encodes the packet, encrypts
  the body in place and appends the 16 B tag; the opener decrypts in place
  before `Body::decode`.
- SWIRL-24 (datagram size): measured, `MAX_DATAGRAM` stays 1200 B. The fragmenter already accepts a smaller fragment size. A
  padded `PROBE` for path size tests is not in v1 yet.

