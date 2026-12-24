### 5.4 What ingest-media reports (SWIRL-86, SWIRL-139, SWIRL-87, SWIRL-90)

`ingest-media` and `ingest-control` are the two parts of the old ingest
server that the Rust ingest replaces.

**The Rust ingest's control plane (SWIRL-421, 2026-12-08).** One path, no
ingest-control: every session (SRT, SRTLA and phone) is opened, ended and
batched at rest-api with the node key, and its 1 s samples go straight to
ws-server on the node's own `role=ingest-node` socket
(`crates/ingest/src/control.rs`, `stats_bridge.rs`, `ws_report.rs`):

| What | Call | When |
|---|---|---|
| open | rest-api `POST /api/ingest-nodes/sessions`: `{protocol: "srt"\|"srtla", stream_key, remote_ip?}` or `{protocol: "swl", live_session_id: <wire id, 16 hex>, remote_ip?}` → 201 `{session_id, user_id, stream_key_id, label, output_keys, srt_passphrase}` | SRT/SRTLA connect; a phone session's first authentic packet (again after 5 s of silence). A repeated open ends the row of the earlier call; a call that a later one overtook gets a 500 and ends nothing |
| re-check | rest-api `GET /api/ingest-nodes/sessions/:id` → 200 `{output_keys, srt_passphrase}` still valid (another passphrase than the sender came in with ends the stream); 404 `{revoked: true}` when it ended, its stream key was deleted, turned off or rotated since the open (`ingest_sessions.stream_key_prefix`), the plan is gone (a `past_due` one isn't) or the account is banned; anything else keeps the stream | every 60 s per SRT/SRTLA session (SWIRL-457) |
| leftovers | rest-api `POST /api/ingest-nodes/me/sessions/end-open` `{}` → 200 `{ended}` | once at start-up, before the ingest takes any stream (SWIRL-428) |
| end | rest-api `POST /api/ingest-nodes/sessions/:id/end` `{last_bitrate_kbps, reason?}` (SWIRL-485; rest-api passes `reason` on in `streamwizard.ingest_session_ended`) | sender gone, phone stopped or silent 5 s |
| privacy scene | rest-api `POST /api/ingest-nodes/sessions/:id/privacy-scene` `{scene_uuid}` → 200; 4xx final, 5xx retried for 30 s (§17.8) | `CMD_PRIVACY` on from the phone (SWIRL-441) |
| rows | rest-api `POST /api/ingest-nodes/session-stats` `{rows}` (the `ingest_session_stats` columns) | one batch per node every 30 s and at shutdown |
| live stats | ws-server `/ws?role=ingest-node`, frame `{kind: "ingest_stats", session_id: <ingest_sessions id>, protocol, stats, feed_state?, at}` | every 1 s per open session; a phone session also sends the same frame as `kind: "ingest_stats_now"` at once when `feed_state` changes (SWIRL-485, below); `ping` every 10 s, no `pong` by the next one redials |
| node health | same socket, frame `{kind: "node_health", at, clock_drift_ppm_max?, clock_error_ms_max?, sessions_refused_full, lookup_failures}` | every 10 s, only while `/health` would answer 200 (SWIRL-424) |

The socket's token comes from rest-api `POST /api/ingest-nodes/me/ws-token`
(60 s, node key; the answer also names ws-server), fetched before every
dial and sent as `Authorization: Bearer`, never in the URL; no ws-server
(404) or a failed dial backs off 2 s doubling to 30 s. The first request
also makes the node ready (`ingest_nodes.ready_at`, SW-829): it comes with
the first `node_health` frame, so when every listener is up and `/health`
is good. Streams go to the most recently claimed node that is ready
(`getActiveIngestNodeHosts`); a node whose install still runs is linked,
not ready. Frames never wait: a full queue or a down socket drops them
(counted, `/health` `ws_*`). The end is an HTTP call of its own, so a
session's last sample may reach ws-server after it: ws-server drops it
(`ended_session`), and rest-api stores its row with the last batch all
the same. The `stats` object uses the names below plus `loss_pct`,
`drop_pct` and `retrans_pct`, derived as ingest-control did (count /
(`pkt_recv` + `pkt_recv_loss`) × 100, two decimals; left out when
nothing was expected or the count is missing); `feed_state` moves next
to it. TLS uses an explicit rustls config (aws-lc-rs, system roots). The
backoff starts over only after a socket stayed up 30 s; one warning per
trouble.
InfluxDB (SWIRL-424): ws-server writes `host_system` into the
`ingest-nodes` bucket: one point per `node_health` frame, tag `node_id`,
fields `ingest_clock_drift_ppm_max`, `ingest_clock_error_ms_max` and the
increases of `ingest_sessions_refused_full` and `ingest_lookup_failures`
(the frame carries totals since start; a lower total means a restart; a
late frame on an older socket of the node adds nothing).
ws-server also writes `ingest_stream` for these nodes (SW-883): one point
per `ingest_stats` frame of a running session, so one per second and
session, with ingest-control's tags (`session_id`, `user_id`, `protocol`,
`stream_key_id`) and fields. It takes only the field names it knows
(`STREAM_FIELDS` in `packages/metrics/src/ingest-metrics.ts`): those of
ingest-control, `latency_start_ms` and the fields of SWIRL-485. A new number
in the `stats` needs its name there. ingest-control writes its own
points and sends no `node_health`, so ws-server starts with these points
only after the first `node_health` on a socket. No session has them twice.
The ingest sends `node_health` only while its dispatcher heartbeat is
fresh, so a hung or stopped ingest writes no point and
`ingest.node_silent` fires. Trade-off: ws-server is the only path for both
measurements. With ws-server down, every node of the Rust ingest looks
silent.
Nothing asks the Rust ingest's `/health` from outside: it only listens on
the node itself. The alerts and web-admin call a node up while its
`node_health` points are at most 45 s old. A node is one of these when its
newest `host_system` point of the last 24 h came from a `node_health`
frame (`queryNodesReportingHealth`); every other node is asked on port
8090 as before. web-admin's node list also says `ready` or `not ready`
(`ingest_nodes.ready_at`).
Stalls on SWL: the Rust ingest ends the `ingest_sessions` row after 5 s
without authentic packets (`live/report.rs`, `report_tick` →
`end_report`), so a phone that stops sending ends its session. The rule
`ingest.stream_stall` fires for a row that is over 2 min old and has no
`ingest_stream` point with `kbps` above 0 in the last 2 min. A node that
stops leaves its rows open: `ingest.node_silent` is then the one alert,
and the streams on that node get none of their own.
What ingest-control did and the Rust ingest still does not: host CPU,
memory, disk and bandwidth fields in `host_system` (those rules stay
quiet for Rust nodes), and no reply to `reset_latency`. It takes that frame
from ws-server's `POST /internal/ingest-sessions/:id/reset-latency` (SWIRL-426,
§4.5), which answers rest-api by itself: 200 when the node's socket took the
frame, 404 for a session that isn't running, 503 when the node isn't connected.
The rest of this section describes the stats of ingest-media and
ingest-control, which the field mapping below still follows.

**ingest-media's stats.** One sample per second and session.
`session_id` and `user_id` are UUIDs (the `ingest_sessions` row and its
owner); `protocol` is one of `rtmp`, `srt`, `srtla`. `stats` fields are
optional numbers. ingest-media sends `kbps` (TS bytes it read from SRT in the
window, so after SRT's 4 s buffer), libsrt's `srt_bstats` with clear
(`mbps_recv_rate`, `mbps_bandwidth`, `mbps_max_bw`, `rtt_ms`, window
counters `pkt_recv`, `pkt_recv_loss`, `pkt_recv_drop`, `pkt_recv_retrans`,
`pkt_recv_belated`, `pkt_recv_undecrypt`, `pkt_reorder_distance`, buffer
`ms_rcv_buf`, `byte_rcv_buf`, `pkt_flight_size`, totals
`pkt_recv_loss_total`, `pkt_recv_drop_total`, `pkt_recv_undecrypt_total`,
`byte_recv_total`) and an A/V skew sample read off the TS (`av_skew_*`,
`video_pes_count`, `audio_pes_count`).

**What ingest-control does with them.** Authorize → rest-api `POST
/api/ingest-nodes/sessions` (node key as Bearer): checks the key, opens the
`ingest_sessions` row (protocol, remote IP, node) and registers it with
ws-server. Stats: adds `loss_pct` = loss / (recv + loss), `drop_pct`,
`retrans_pct` (same denominator); keeps the latest per session; writes an InfluxDB point `ingest_stream`
(tags `session_id`, `user_id`, `protocol`, `stream_key_id`; every number a
field); pushes `ingest_stats` on its `role=ingest-node` ws-server socket
(ws-server adds node, stream key and label and sends
`streamwizard.ingest_stats` to the owner); batches the columns of
`ingest_session_stats` (`kbps`, `mbps_recv_rate`, `mbps_bandwidth`,
`rtt_ms`, `pkt_recv_loss`, `pkt_recv_drop`, `pkt_recv_retrans`,
`pkt_recv_loss_total`, `byte_recv_total`) to rest-api every 30 s. End →
rest-api closes the row, which sends `streamwizard.ingest_session_ended`.

**Consumers.**

- *Auto scene switcher* (the old TypeScript switcher; replaced by §17 and removed on 2026-12-16): one poll per sample
  (1 Hz), judges `kbps` (≥ `bitrate_min_kbps`), `rtt_ms` (≤ `rtt_max_ms`)
  and `drop_pct` (≤ `loss_max_pct`); a missing field counts as good. Bad
  for N polls → degraded (backup scene); `ingest_session_ended` or no
  sample for `offline_timeout_seconds` → offline. Presets in
  `packages/schemas/src/auto-switcher/constants.ts`.
- *Live status card* (`web-streamwizard` `ingest-live-stats.tsx`): `kbps`,
  `rtt_ms`, `pkt_recv_loss` (shown as "/s": both ingests count it per 1 s sample),
  `mbps_bandwidth`; badge "unstable" at any `pkt_recv_loss` or RTT > 150 ms,
  "poor" at loss > 20 or RTT > 400 ms; blank after 6 s without a sample.
- *Alert rules* (`packages/alerting` `rules/ingest.ts`): `ingest.node_silent`
  (no `host_system` point for 45 s; written by ingest-control's own sampler,
  so independent of the media plane, and by ws-server for the Rust ingest),
  `ingest.stream_stall` (an open `ingest_sessions` row older than 2 min
  without a `kbps` > 0 point in the last 2 min, on a node that isn't
  silent), CPU, RAM, disk, bandwidth, and four on the numbers of the Rust
  ingest's health frames: `ingest.clock_drift`, `ingest.clock_error`,
  `ingest.sessions_refused_full` and `ingest.lookup_failures`
  (SWIRL-151, §5.3).

**Our stats, field by field** (`stats_bridge::swl_stats`; "window" = since
the previous sample):

| Field | Ours | |
|---|---|---|
| `kbps` | payload bytes of authentic `DATA` on arrival (retransmits and duplicates included, no TS overhead) | equivalent: ingest-media counted TS bytes after SRT's buffer, so its value lags the network by 4 s and is a few % higher; ours drops at once in an outage |
| `mbps_recv_rate` | the same rate in Mbit/s | same quantity |
| `rtt_ms` | the receiver's smoothed RTT from probes; left out before the first reply | same quantity |
| `pkt_recv` | authentic `DATA` packets (1200 B payload; SRT's are 1316 B) | same quantity |
| `pkt_recv_loss` | seqs seen missing (before repair) | same quantity |
| `pkt_recv_drop` | seqs given up at their deadline | same quantity (feeds `drop_pct`, the switcher's loss metric) |
| `pkt_recv_retrans` | gaps filled by a retransmit (filled gaps minus late originals) | equivalent: a retransmit whose original also came counts as a duplicate, not here |
| `pkt_recv_belated` | packets after their frame's release | same quantity |
| `pkt_recv_undecrypt` | datagrams of the session that failed authentication | equivalent (AEAD tag instead of SRT decryption) |
| `ms_rcv_buf` | time until the newest media that arrived is released (≈ the budget while media flows, falls 1 ms per ms when it stops) | equivalent, measured |
| `*_total`, `byte_recv_total` | session totals of the above, bytes of `DATA` payload | same quantity |
| `mbps_bandwidth`, `mbps_max_bw`, `pkt_reorder_distance`, `byte_rcv_buf`, `pkt_flight_size`, `av_*`, `*_pes_count` | not sent | not available (no capacity probe; reordering is measured in time; the TS is built from capture timestamps, so there is no incoming skew to read). Left out, as consumers treat missing as unknown/good |
| `latency_ms` | the session's budget | new: not in ingest-media's set; ingest-control lists it from SWIRL-139 (an older one strips it); for the switcher (below) |
| `feed_state` | the feed's outage state, `live` / `degraded` / `down` / `recovering` (SWIRL-40, §6); absent before the first video | new, a string; ingest-control lists it from SWIRL-139 (an older one strips it) and passes it to ws-server and InfluxDB (a string field) |

| `fps` | feed 0's video frames shown per second this window: released key and delta frames, not the deltas the outputs skip after a video gap until the next keyframe (the meter follows the same `video_gap` the outputs get, so a lost video config, which the outputs ride out, does not count as a freeze); audio never counts. Left out before the first picture and for a window under 250 ms | new (SWIRL-485); not for SRT (a PES count is not a frame count for every encoder) |
| `frames_lost` | feed 0's video frames lost this window, counted when they happen: a key or delta frame lost or late counts one at once; an untyped loss judged video ([`continuity`]) counts at the next video frame the frames missing from the capture-time gap (at least one, at most the frame numbers lost untyped); `lost`/`late` of the logs mix in audio and are not used | new (SWIRL-485); left out before the first picture |
| `freeze_ms` | the longest time without a new picture (a shown frame) in the window, or the one still running: a freeze grows across samples until a picture comes | new (SWIRL-485); left out before the first picture |
| `target_kbps`, `floor_kbps` | the target `FEEDBACK` carries now (the fixed one in fixed-target mode) and the controller's floor | new (SWIRL-485); left out while no target is sent: bitrate control off, or the first second of a session (its no-target time). In fixed-target mode (`SWL_BITRATE_FIXED_KBPS`) the fixed target is sent from the first sample on |
| `links`, `links_alive` | links of the session and links alive | new (SWIRL-485); SRTLA behind the built-in front: its links and the active ones; plain SRT: left out |

**Sample at once (SWIRL-485).** A phone session's `feed_state` change
sends one more sample at once, next to the 1 s grid, which it does not
move: its window runs from the last 1 s sample (from the one before when
that is under 250 ms old), and the next 1 s sample covers the same time
again. So it goes only to ws-server, as its own frame kind
`ingest_stats_now`, never into the batch, and ws-server broadcasts it as
`streamwizard.ingest_stats_now` and writes no Influx point for it. A kind,
not a flag on `ingest_stats`: a ws-server from before SWIRL-485 drops an
unknown kind (counted as `malformed_json`, one warning, the socket stays),
where it would strip an unknown flag and take the sample for a 1 s one.
So a consumer that counts every
`streamwizard.ingest_stats` as one 1 s poll (the old switcher) never sees
it, and sums over the 1 s samples stay exact. It is sent only when the
report's queue is empty (else dropped and counted), so it never takes a
1 s sample's place.

**End reason (SWIRL-485).** `stopped`: the phone's stop. `replaced`: a
newer session took this one's output keys (its SRT output registration or
plugin feed was superseded). `idle`: silent for the report gap (5 s) or
the idle timeout. `expired`: `expires_at` passed without a renewal. Left
out for a revocation (rest-api's 404 does not say why), a shutdown, a
failure, and every SRT/SRTLA end (libsrt does not say whether the sender
closed or timed out). rest-api's body schema strips unknown keys and
drops an unknown reason, so an old ingest, an old rest-api and a future
reason all keep working.

The end's `last_bitrate_kbps` is the media bytes of the report over the
time from its first to its last authentic packet.

**Auto switcher presets against our chain.** (The old switcher; the new one
in §17 has its own presets and adds the budget itself.) The presets
(relaxed / balanced / fast) were reasoned from SRT's 4 s ingress buffer.
The RTT and trigger values there are exactly 4 s × a factor, so scaling
them by the session's budget (`latency_ms`, 2000 by default, 800–10000)
keeps their intent:

| Threshold | Preset (4 s) | With 2 s | Verdict |
|---|---|---|---|
| `rtt_max_ms` | 2000 / 1500 / 1000 (budget × 0.5 / 0.375 / 0.25) | 1000 / 750 / 500 | needs the budget as input: unscaled, relaxed and balanced fire only after repair has already failed (our NACK repair, like SRT, needs several RTTs inside the budget) |
| `*_trigger_polls` | 6 / 4 / 2 s (budget × 1.5 / 1 / 0.5) | 3 / 2 / 1 | needs the budget: "a bad sample becomes visible ~4 s later" is ~2 s here, so unscaled the viewer sees ~2 s more damage before the switch |
| `loss_max_pct` (on `drop_pct`) | 2 / 1 / 0.5 % | same | still right: given-up packets are the visible part in both chains |
| `bitrate_min_kbps` | 300 / 500 / 800 | relaxed and balanced as they are; fast ≤ ~600 | our controller holds a working stream at its floor, 500 kbit/s video + 128 audio ≈ 630; fast (800) would switch away from that watchable stream |
| `*_recover_polls` | 15 / 8 / 5 | as they are (fast could be ~3) | the 5 s floor came from refilling SRT's buffer; ours needs no refill (release = capture + budget), so the floor is about the budget plus one keyframe interval |
| `offline_timeout_seconds` | 10 / 7 / 5 | as they are | the report's end at 5 s of silence takes the switcher offline at once, as SRT's peer idle timeout did; the timeout only matters if rest-api or ws-server stops |

**What new-protocol sessions need in the rest of the stack** (SWIRL-139):

- rest-api `modules/ingest-nodes/schemas.ts` + `sessions.ts`: the
  `live_session_id` form of open-session. The live session must exist
  and be open (not ended, revoked or expired, the lookup's rules, no
  secret needed); owner and key come from it; `ingest_sessions.protocol` =
  `swl`. An `ingest_sessions.live_session_id` column with a unique index
  allows one open row per live session *and node*: an authorize retried
  after a lost answer ends the old row first and leaves no orphan row
  (which `ingest.stream_stall` would flag). A node ends only its own open
  rows, so a stale row on a dead node can't block the session on the next
  one. Two authorizes at once both succeed: the insert the index refuses
  (23505) ends the other row and inserts once more. A failed owner read
  (session or plan) answers 500 and is not counted against the node's
  limit.
- Done (SW-883): `'swl'` in `ingest_sessions_protocol_check` and
  `ingest_session_stats_protocol_check`, and in `protocol` of
  `packages/schemas` `IngestStatsPayloadSchema`, with optional
  `latency_ms` and `feed_state`. rest-api takes the protocol from the same
  schema, so a session and its rows can be `swl`.
- Done (SW-885): the status card shows packet loss per second; the protocol
  shows as "SWL".
- rest-api session lookup (SWIRL-40, SWIRL-286): optional
  `outage_degraded_ms`, `outage_down_ms`, `outage_back_ms` (§6 "On
  the ingest" has the ranges), per stream key: nullable
  `ingest_stream_keys` columns of the same names, NULL = the ingest's
  default, a CHECK with the ingest's ranges; no UI yet.

Run end to end locally: a retried authorize ended the old row first, the
1 s samples arrived with `latency_ms` and every `feed_state`, and a stream
key's own outage thresholds moved the ingest's machine (degraded at 700 ms,
down at 4000, live after 1500).

For `srt` and `srtla` sessions of the Rust SRT input (SWIRL-87) nothing
needs to change: they send ingest-media's bodies (run against a local
ingest-control, §16).

The full item-by-item checklist (64 items: 35 match, 19 differ, 7 missing,
3 not checked; SWIRL-86, 2026-11-24) is in
research note `swirl-86-ingest-media-compat`.

**Parity of the Rust SRT input with ingest-media** (SWIRL-87):

- *Same:* two listeners, protocol by listener; latency 4000 and the
  larger-wins negotiation; live mode, payload 1316, too-late drop,
  `SRTO_LOSSMAXTTL` 0 on the plain SRT listener, peer idle timeout 5 s; the `streamid`
  forms and key extraction; the authorize body and closing the sender on
  any authorize error; routing by output key and the unchanged pull URL
  (`srt://<node>:9000?streamid=<output key>`, also `#!::r=`); the TS bytes
  unchanged (with `SWL_SRT_RELAY=passthrough`; since SWIRL-186 the default
  remuxes them, next item); every `srt_bstats` field at 1 s with `kbps` from the bytes
  relayed; the A/V skew sample of the sender's TS (`av_skew_ms`,
  `av_skew_raw_ms`, `av_audio_pes_interval_ms`, `av_skew_raw_ms_min`,
  `av_skew_raw_ms_max`, `av_skew_samples`, `video_pes_count`,
  `audio_pes_count`; SWIRL-90, a port of `av_sync.py` in
  `srt_in/av_sync.rs`, the same numbers on its test streams, always on:
  `INGEST_AV_SYNC_ENABLED` has no equivalent); `session-end` with the
  session average; `remote_ip` =
  `srtla_rec`'s address behind SRTLA.
- *Of the Rust ingest itself:* keyframe gate (join offset ≈ 0 instead of 0 to one keyframe
  interval); an optional SRT passphrase per stream key (SWIRL-502); the remuxed output (SWIRL-186, §5.3); an abrupt reconnect keeps OBS routed (OBS moved within tens of
  ms); a slow OBS never stalls the relay or other callers
  (per-caller queue, 500 ms send timeout); stats posts never block the relay; handshake rejects
  without a socket (1400 no key, 1402 over a cap or the refused-key budget);
  caps on sessions and authorizations in flight; shutdown ends every
  session and waits for the ends; `remote_ip` left out instead of `null`;
  IPv6 listeners work; stream and output keys never logged (SWIRL-503); the
  `latency_ms` stat.
- *Missing:* ingest-media's `INGEST_*`
  variable names (the deployment maps them, SWIRL-91); `SWL_LISTEN` cannot be turned
  off, so a node that only replaces ingest-media also opens UDP 7000.

Notes per part:

- *SWIRL-88 SRTLA:* our own receiver, a front inside the ingest (§14, §5.3
  "SRT input"). An external `srtla_rec` in front of `SWL_SRTLA_INPUT` is
  rollback only.
- *SWIRL-89 OBS pull:* the output on the node's private address
  (`SWL_SRT_OUTPUT`, loopback by default, §5.2), a real OBS Media Source on
  an SRT input session (join offset gone in OBS, 5d), and the panel's
  `latency=300` → `300000` fix (delay map §6.2).
- *SWIRL-90 stats:* done in code (2026-12-02): the A/V skew sample, and
  a side-by-side run of the Rust ingest and ingest-media on one TS (ffmpeg
  over SRT) into a copy of the real ingest-control with a recording mock
  of rest-api, ws-server and InfluxDB: the same `stats` field set on the
  ws-server `ingest_stats` messages and the Influx `ingest_stream` points,
  the same `ingest_session_stats` columns and `session-end` body, and the
  same A/V sample values for the same window. Differences seen: in the
  first latency seconds (before libsrt delivers) Rust's `kbps` read about
  100 and its `ms_rcv_buf` ramped up, where ingest-media read 0 and 1;
  `kbps` and `ms_rcv_buf` are sent as `1743.0` where Python writes
  `1743` (the same number once parsed). Not checked: the
  dashboards themselves (status card, switcher, web-admin's A/V charts)
  on an SRT input session.
- *SWIRL-91 Docker* (built 2026-12-02, §5.1 "Stack integration"; the
  rest of this item is what it covered): UDP 8888 published (public), 8889 only on the
  network, `srtla_rec` as its own service, `SWL_INGEST_CONTROL_*` (gone since SWIRL-421) and the
  `INGEST_*` → `SWL_*` mapping (ingress latency included), replacing the
  `ingest-media` service; `ingest serve` also needs `SWL_REST_API_URL` and
  `SWL_NODE_API_KEY` for phone sessions. The variable mapping, with its
  unit changes, is in research note `swirl-86-ingest-media-compat` §5.
  Set `stop_grace_period` to at least 15 s (the ingest waits up to twice
  the control timeout + 1 s for session ends; Docker's default is 10 s).
  On the node itself (not in the container, SWIRL-268, §5.3 "Receive
  buffer and stalls"): `net.core.rmem_max = 8388608` or more in
  `/etc/sysctl.d/`, written by the old ingest server's installer as `/etc/sysctl.d/90-streamwizard-udp.conf`
  (SWIRL-271), for the phone socket's 8 MiB `SO_RCVBUF` and
  libsrt's input buffers; check the start line `UDP receive buffer`
  shows `granted_bytes=16777216` and no warning.


