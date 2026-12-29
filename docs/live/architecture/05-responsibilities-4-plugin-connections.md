#### 5.3 continued: plugin connections and audio stamps

- **Plugin connections** (SWIRL-26, §11; `crates/ingest` `plugin/`): a
  second UDP socket, `SWL_PLUGIN_LISTEN` (default `127.0.0.1:7001`, `off`
  disables it; see §5.2 for other addresses), for OBS plugins that dial out. Each connection is its own
  kind of session (own `session_id` and secret, `Role::PluginServer` keys,
  §4.3).
  - *Dispatcher* (`dispatch.rs`, SWIRL-222): the phone socket's order
    since SWIRL-178, with the same invalid-packet budget setting (own
    buckets). The clear header decodes, the size is at most
    `MAX_DATAGRAM` and the id is not 0, else it is checked against the
    source's budget and charged. An id the ingest **holds** never meets
    the budget and is never charged: with a connection → its bounded
    queue; spent (below) → dropped without a lookup
    (`plugin_keys_spent_dropped`); its lookup in flight → dropped (the
    plugin repeats its probe every second; the dev file is still asked).
    Everything else is checked against the budget, then goes to the dev
    file first when `SWL_PLUGIN_DEV_SESSIONS` is set (below, unchanged).
    Otherwise it is charged, and a negative-cached id is dropped; a new
    one gets a rest-api lookup. The datagram is dropped.
  - *Lookup* (`lookup.rs`, `SessionClient::lookup_plugin`): `GET
    /api/ingest-nodes/plugin-sessions/:id` (§11.2), with the phone
    lookup's client, timeouts, body cap and secret handling. All fields
    are required; `latency_ms` outside 100..=2000 is refused
    (`plugin_sessions_bad_latency`). One lookup per id in flight, at most
    32 (`max_pending_lookups`, the plugin socket's own count); a 404 and
    every error put the id in a **negative cache for 10 s**
    (`negative_ttl`, own map, 65536 entries; a 429's `Retry-After` is
    only logged). It runs in a task of its own and reports back over a
    channel. A found session is dropped unused if the id got a dev
    connection meanwhile or is spent. Another protocol version goes to
    the negative cache. `created_at` before the process start is refused
    for good: logged once, counted (`plugin_sessions_before_start`),
    spent, no answer. Otherwise the dispatcher derives its keys, the one
    place for rest-api plugin keys, and starts the connection
    (`plugin_sessions_looked_up`). The SWIRL-179 lookup budget is for
    phones only. Caps: at most `max_plugin_conns` connections (1024, dev
    ones included, a dev pick-up is never refused); connections, lookups
    in flight and spent ids together at most 65536
    (`max_known_sessions`). At a cap a new id gets no lookup
    (`plugin_lookups_refused`).
  - *Per tenant* (SWIRL-459), to keep the node-wide caps fair between accounts: a found session whose
    user has `max_spent_per_user` spent ids (512,
    `SWL_PLUGIN_MAX_SPENT_PER_USER`) is refused (negative cache). rest-api keeps one open
    session per instance (each create revokes the previous one), so a
    found session newer (`created_at`) than the looked-up connection of
    its instance ends that connection at once (counted as revoked, its id
    spent); an older or as old one is refused for good (spent: it cannot
    be valid again). A user with `max_plugin_conns_per_user` looked-up
    connections (4, `SWL_PLUGIN_MAX_CONNS_PER_USER`) gets no more
    (negative cache). Refusals count in `plugin_lookups_refused` with a
    warning naming user and instance. Dev connections are not counted.
  - *Spent ids:* **one derivation per id per process** (§4.3). An id is
    spent when its connection ends or when it was refused as created
    before the start. It is never looked up or derived again, and it is
    forgotten 24 h + 5 min after it was spent (the key ring's rule,
    SWIRL-140). It is never evicted early: while the bound is full, new
    ids get no lookup instead (fail closed).
  - *Connection end* (looked-up connections only): at `expires_at`, after
    one last re-check (the SWIRL-140 rules of phone sessions, also when
    idle: only a later `expires_at` keeps it, the connection serves while
    the check runs); when a re-check answers 404 (revoked); on shutdown.
    The task returns its id and the reason; the dispatcher removes it from
    its table and the hub (`PluginHub::remove_conn`), its keys go with
    the task, and the id is spent: its later datagrams get no answer and
    no lookup. Also when a newer session of its instance is looked up
    (above), and when it got no authentic packet within
    `plugin_idle_timeout` of its start (`unused`, SWIRL-459: junk
    datagrams for a new id cannot hold a slot). Counters:
    `plugin_conns_ended`, `_expired`, `_revoked`, `_unused`, `_failed`.
  - *Re-check:* every `plugin_recheck_interval` (30 s, not 60: media
    stops within 30 s + a 5 s lookup of a revocation) while the
    connection is served and not idle (`plugin_rechecks`); every
    `plugin_idle_recheck_interval` (300 s, `SWL_PLUGIN_IDLE_RECHECK_MS`,
    SWIRL-459) while it is idle, so a revoked idle connection frees its
    slot well before `expires_at`. None before its first authentic
    packet. It applies a moved
    `expires_at` and a changed `output_keys` list in one place
    (`RecheckInfo`). Changed account keys change the connection's allowed
    keys in place (`registry.rs` `set_conn_keys`,
    `plugin_output_keys_changed`): a slot whose key left is an unknown key
    and its media stops at once; a slot whose key came in is offline or
    live, and joins its feed like a new subscriber. `FEED_STATE` goes out
    before any media of the change. `latency_ms`, user and instance of a
    re-check are not applied. **Fail open:** a re-check without an answer
    (unreachable, timeout, 5xx, 429, a 404 without `revoked: true`, bad
    body) changes nothing, and the
    next one tries again (`plugin_recheck_failures`, a warning each).
    Running connections continue during a rest-api outage, at most until
    the session expires, as for phones (SWIRL-143).
  - *Return from idle:* an idle re-check that finds the session does not
    serve the connection. Its first authentic packet after the idle reset
    starts a re-check, and nothing
    is served (no `PROBE` reply, no `FEED_STATE`, no `SUBSCRIBE_SET`, no
    media; the connection's `unserved` counter) until it answers with
    the session. A 404 ends it. A failed one keeps the connection and its
    keys but leaves it unserved; the next authentic packet after
    `negative_ttl` tries again. This follows the phone rule that sessions
    cannot resume during a rest-api outage.
  - *Dev connections* have none of this: no lookup, no re-check, no
    expiry, no revocation. They end after `plugin_dev_idle_end` (1 h)
    without authentic packets (`DevIdle`, SWIRL-503), counted from the
    last one or, before any, from the connection's creation: a dev
    session not used within 1 h of the ingest start (or of its pick-up)
    is spent and needs a new entry in the file.
  - *Dev credentials* (`dev_sessions.rs`): `SWL_PLUGIN_DEV_SESSIONS` is a
    JSON file the test harness writes, `[{"session_id": "<16 hex>",
    "secret": "<base64url, 32 B>", "output_keys": ["…"], "latency_ms":
    300}]` (encodings as in §4.2; `latency_ms` optional, 100..=2000, the
    connection's budget, SWIRL-133; outside the range the file is
    refused). `output_keys` are the keys of the plugin's account: any
    other key is reported as unknown, as the real exchange will scope
    them. `created_at` (RFC 3339 UTC, ms, parsed like a phone session's;
    SWIRL-172): only entries created at or after the process start (the
    key ring's, §4.3) get keys. An entry without it, or an older one, is
    refused like a spent id: logged once with its id and both times,
    counted (`plugin_sessions_before_start`), never derived in this
    process, and its datagrams get no answer. **Read lazily:** at startup
    (eligible entries get their connection then; a broken file fails the
    start), and again when a datagram comes for a plugin session id that
    has no connection, at most once per second (`plugin_dev_rereads`; a
    refused or used id causes no read, so the old plugin of a restart
    probing every second costs nothing). A new eligible entry with that
    id gets its keys, a hub entry and its connection task there and
    then, and the datagram goes to it (`plugin_sessions_added`). So
    `plugin-test-stack.sh session` needs no restart. The file is read
    into a zeroizing buffer, only an eligible entry's keys are derived
    and the secret dropped. The other eligible entries of the last read
    keep their secrets in memory (zeroizing boxes) until their id comes or
    the next read replaces them (SWIRL-503), so unknown ids that take the
    re-read cannot starve a real one; an entry deleted from the file may
    still be picked up until the next re-read. An id that got keys keeps them for the
    process and is never derived again. On unix a file group or others
    can read or write is **refused** (`chmod 600`). Errors and logs name
    the file, entry, session ids and times, never a secret or key (JSON
    errors carry only line and column). Local only.
  - *One task per connection* (`conn.rs`): opens and seals, assembles
    `SUBSCRIBE_SET` (§4.4), keeps the applied set and a start gate per
    slot, and one reliability `Sender`. The peer is the source of the
    newest authentic packet, after a path check (SWIRL-509): the rule of §5.3 *Links*, a `PROBE` request with id
    `0x8000_0000 | n` to the candidate, move on its authentic reply from
    there; the first address (also after the idle forget) is taken at
    once.
    **Idle:** after 30 s without authentic
    packets the connection is forgotten (subscriptions, applied version,
    peer). Its keys, transmit counter and replay window stay (a dev
    connection's for the process, a looked-up one's until it ends): the
    secret is one-shot per plugin run and the plugin's counter keeps
    rising, so deriving again would reset the window and accept replays
    of old packets. The next authentic packet brings it back (a
    looked-up one after its re-check, above); the plugin sees version 0
    and resends its set.
  - *Registry* (`registry.rs`, pure): a phone session registers its
    output keys when it starts; the feed is **live from its first
    released frame until the session task ends**. If two sessions carry a
    key, the newer one wins (as for SRT); until it is live the older live
    one still shows (no Offline flicker at a session switch), and once it
    is live the older ones are superseded for that key for good, also
    after it ends (SWIRL-137). Each key has a stack of feeds in
    registration order (a key added by a re-check goes in at the feed's
    place, so it never displaces a newer feed). Slot state: a key outside
    the account → unknown key; the newest live feed in its stack → live
    (or its outage state); otherwise offline. Every change (session start, first frame, end, new set)
    notifies the subscribed connections, which send `FEED_STATE` if it
    changed, before any media of the change.
  - *Heartbeat:* each plugin `PROBE` gets a `PROBE` reply and a
    `FEED_STATE`. Nothing else goes out on an idle connection: the
    server's `Sender` probes only while media flows (plugin profile,
    §4.5). Measured (SWIRL-26 test, 3 slots, no stream, 15.5 s): 4
    datagrams in, 8 out (4 replies + 4 `FEED_STATE`), 0 server probes.
  - *Fan-out:* each session hands the frames of feed 0 it releases (after
    the jitter buffer, the same frames the SRT output gets) to every slot
    subscribed to one of its output keys, through a bounded queue per
    connection (`try_send`, 1024 frames): a slow or dead connection loses
    only its own frames (`media_dropped`) and its slots wait for the next
    keyframe; the session and other connections never block. On the
    connection, `DATA` has `feed_id` = slot and `capture_ts` = the frame's
    scheduled release on the ingest clock (µs since the connection task
    started), so all feeds of a connection share one clock and the timing
    within a feed is the phone's. The original `capture_ts` comes back
    through `CLOCK_MAP` (below). `frame_seq` counts the frames sent per
    slot, for the connection's whole life: a slot that leaves the set or
    gets another key continues its count, because the plugin's jitter
    buffer keeps its cursor per slot and drops lower numbers as stale
    (SWIRL-465: a restart at 0 froze a re-joined source for minutes).
    A frame with a `pts_offset` (an SRT sender's B-frames, SWIRL-174:
    video in decode order, its release the decode time) keeps it in
    `DATA` only on a connection whose applied `SUBSCRIBE_SET` has
    `CAP_PTS_OFFSET` (§4.4, §4.10); an older plugin gets it without, on
    the decode-time stamp: every frame arrives and decodes, but it shows
    each picture on its own frame's decode time, so B-frame streams
    stutter there (pictures late or stamped backwards). Stamping the PTS
    for it would not cure that: its jitter buffer releases in `frame_seq`
    order, holding each B-frame behind the later-shown frame decoded
    before it. Simulated on the x264 veryfast fixture (decoder delay 2,
    80 ms margin): PTS stamps 40 of 58 pictures late by up to 87 ms, in
    runs of at most 3 (a re-anchor needs 10); decode-time stamps 16 late,
    27 stamped backwards. Old plugins live at most the image rollout
    window (§4.10). The plugin presents at `capture_ts` +
    `pts_offset`.
  - *Audio stamps* (SWIRL-183, SWIRL-175, `plugin/audio.rs`,
    `SWL_PLUGIN_AUDIO`):
    audio is the exception to "stamp = scheduled release". OBS looks at
    an audio timestamp only when it is ≥ 70 ms off its own
    sample-continuous chain (§11 "Tick rule"), while the plugin shows each
    picture by its stamp, so every audio timing change under 70 ms became
    an A/V error. Measured with the fake phone (2026-11-24): a phone clock
    at +80 ppm moved A/V to +67 ms in 619 s and then OBS snapped 70 ms
    (+500 ppm: a −70 ms snap every 140 s); every lost audio frame put the
    audio 21.1 ms early for good, down to −64 ms and a snap at every 4th.
    Two modes answer this. `release` (the default since SWIRL-175, below)
    stamps each frame at its release time, fills holes and leaves the
    drift to a resampler in the plugin. `continuous` (SWIRL-183, the
    default before; for a plugin without the resampler) gives a phone
    session's feed-0 audio the SWIRL-145 recipe of §5.2 `release`, as SRT
    input feeds
    (SWIRL-165): an anchor (the first audio frame's release time, or
    after a re-anchor) plus 1024 samples per frame, each real frame held
    to its own release time with whole AAC frames.
    - *Holes* first, by capture time as in the TS output (`GapFiller`,
      "Audio holes" below): a frame the phone's sender dropped leaves no
      `frame_seq` gap, only a `capture_ts` gap. Missing frames from 1.5
      frame durations up to `MAX_FILL_US` (2 s, 93 frames at 48 kHz) get
      that many silent AAC-LC frames of the session's config
      (`plugin_audio_silence_frames`); a longer hole is not filled and the
      timeline re-anchors at the next frame's release time
      (`plugin_audio_gaps_unfilled`, a resync), so an outage gives no
      flood of silence.
    - *Drift* on what is left: more than 0.75 frame ahead the frame is
      left out, or one silent frame fewer goes into a hole
      (`plugin_audio_drift_dropped`); more than 0.75 frame behind silent
      frames go in before it (`plugin_audio_drift_inserted`); more than
      2 s off, after an unfilled hole or on a new `AUDIO_CONFIG` the
      timeline re-anchors (`plugin_audio_resyncs`).
    - A video gap or outage does not restart the timeline (audio goes on,
      SWIRL-161/169); audio before the first `AUDIO_CONFIG` and configs
      without a silent frame (not AAC-LC 1–2 ch, logged once) keep their
      release time per frame. An audio frame's original `capture_ts` and
      capture time move with its stamp, so `CLOCK_MAP` stays the video's.
      Video stamps, `CLOCK_MAP`, the latency display and the plugin are
      unchanged (it already got sample-continuous stamps and silent frames
      from SRT input feeds).
    - So A/V stays within ±0.75 frame (16 ms at 48 kHz) and OBS has
      nothing to snap. Unit tests (simulated phone into the ingest's
      playout clock and a plugin connection's queue, 5 min): +500 ppm 7
      frames left out, −300 ppm 4 inserted (the drift in frames), every
      audio stamp the previous + 1024 samples, real frames within 16.0 ms
      of their release time and of the video, `ts_offset` within 21 µs of
      the video's; every 250th frame lost (`frame_seq` gap or never sent,
      0 and 80 ppm): one silent frame per hole, no step; 94 frames (just
      over 2 s) or 3 s missing: no silence, one re-anchor at the next
      frame's release time. End to end at real time (`tests/plugin.rs`):
      every 50th frame lost, a silent frame per hole at the plugin's
      receiver and audio `capture_ts` one frame apart.
    - *`release`* (SWIRL-175, the default): measured in OBS with
      `continuous` at +500 ppm, the whole-frame corrections give a 21 ms
      A/V step and 21 ms of skipped sound every 43 s. The plugin decodes
      the audio anyway, so it gets a resampler that makes its output
      sample count follow the stamps (`plugins/obs`, the plugin half
      of SWIRL-175); for that it needs each real frame's true release
      time, not a timeline. So every real audio frame is stamped with its
      own scheduled release, as video (and as `frame`), and nothing is
      left out or inserted for drift (`plugin_audio_drift_dropped` and
      `_inserted` stay 0). Holes are found and counted as in `continuous`
      (above): from 1.5 frame durations up to `MAX_FILL_US` that many
      silent frames, stamped one frame duration apart and ending one frame
      duration before the next real frame (stamped back from it), so the
      first is a frame or more after the previous one; when the hole is
      shorter than that on the release clock (its jitter of ~20 µs, a fast
      phone clock) they are spaced evenly between the two. A longer hole
      is not filled (`plugin_audio_gaps_unfilled`). There is no timeline,
      so nothing re-anchors: `plugin_audio_resyncs` stays 0 (the hole
      detection restarts on a new `AUDIO_CONFIG` by itself). Audio before
      the first `AUDIO_CONFIG` and configs without a silent frame behave
      as in `continuous`. The original `capture_ts` and capture time move
      with the stamp as in `continuous`: real frames keep theirs, so
      `CLOCK_MAP` is exactly the video's; a silent frame gets the next
      real frame's moved back by its offset. SRT input feeds stay on the
      sample-continuous timeline (SWIRL-165).
    - Unit tests (`release`, the same simulation, 5 min): +500 ppm and
      −300 ppm: no frame left out or inserted, every real frame at its
      release time (0 µs off), A/V within 10 µs, stamps strictly
      increasing and 21 313–21 334 µs apart at +500 ppm (mean 21 322.7 µs,
      the phone's 1024 samples on the ingest clock) and 21 316–21 351 µs
      at −300 ppm (mean 21 339.4 µs for 21 339.7): the release clock's
      jitter only, no step of a frame. Every 250th frame lost (`frame_seq`
      gap or never sent, 0 and 80 ppm): one silent frame per hole, one
      frame (±1 µs) before the next real frame or half-way where the hole
      is under two frames on the release clock, spacing 21 314–21 347 µs.
      94 frames or 3 s missing: no silence, one unfilled hole, the next
      frame at its release time. End to end at real time
      (`tests/plugin.rs`): every 50th frame lost, a silent frame per hole
      at the plugin's receiver, audio `capture_ts` 21 317–21 334 µs apart.
    - *Known limits.* In `continuous` the drift sawtooth becomes steps of
      one audio frame (21 ms) per 21 ms of drift (every ~4.4 min at
      80 ppm, ~43 s at 500 ppm): a skipped or doubled 21 ms of sound, A/V
      within ±16 ms. `release` leaves the drift to the plugin: a plugin
      without the resampler (§11.3 "Audio resampled onto its stamps":
      ratio within ±3000 ppm, stamps followed within ~0.1 ms, jumps over
      50 ms re-placed) gets OBS's 70 ms snaps of before SWIRL-183
      back on a drifting phone clock (holes stay filled); run it with
      `SWL_PLUGIN_AUDIO=continuous`. In both modes a filled hole's silent
      frames go out with the next real frame, stamped up to 2 s before it:
      those older than the plugin's budget (300 ms, ~14 frames) arrive too
      late for its receiver and are dropped there (OBS then re-places the
      audio on the jump, ≥ 70 ms). Fake phones faster than real time send
      1024 samples per frame at `speed` × the rate, which the timeline
      would thin out: the integration-test ingest uses
      `SWL_PLUGIN_AUDIO=frame` (each frame's release time, nothing filled,
      the behaviour before SWIRL-183), as it uses `capture` for the SRT
      output; the two lost-audio tests set `continuous` and `release`.
  - *Start gate:* a slot starts at a keyframe with its parameter sets
    (the stored `VIDEO_CONFIG` and `AUDIO_CONFIG` go out right before
    it), so the plugin decodes from the first frame; audio before it is
    dropped. A video loss upstream, frames dropped for the connection or
    a new source feed close the gate until the next keyframe. A new
    subscription on a live feed is a join and asks the phone for a
    keyframe (the `FEEDBACK` path, join budget per key, SWIRL-144), as a
    new SRT caller does. Measured on loopback: release in the session → first fragment
    sent 0.05–0.2 ms, → arrival at the plugin 0.16–0.3 ms; largest
    release → send delay over a run 1–3 ms.
  - *Keyframe requests from the plugin* (SWIRL-27): an authentic
    `KEYFRAME_REQUEST` asks the phone session behind each listed slot that
    is subscribed and live for a keyframe, through the path a new
    subscriber uses (`FEEDBACK`, the limits of *Keyframe requests* above;
    a repair, so no join budget, SWIRL-144).
    Offline, unknown and unsubscribed slots are ignored; a malformed
    payload counts as a decode error. **Dedupe per feed**
    (`plugin/kf_pending.rs`): the plugin repeats a request every second
    until a keyframe arrives, but the round trip is the phone's budget
    plus the plugin's (about 2.4 s with defaults). A request that reaches
    the phone makes the feed *pending*; further plugin requests for it are
    counted (`keyframe_requests_deduped`) but not passed on. Pending ends
    `hold` after the next keyframe the feed releases to plugins (`hold` =
    plugin latency budget + the connection's srtt + 50 ms, the time that
    keyframe needs to reach the plugin), or after the phone's latency
    budget + 1 s without a keyframe. A request after that means the plugin
    lost the keyframe again and goes through. Plugin joins and SRT callers
    are not affected. Measured (800 ms phone, 300 ms plugin budget): one
    `FEEDBACK` per lost frame; picture repaired 1.47 s after the loss,
    3.47 s when the answering keyframe is lost too.
  - *`CLOCK_MAP`* (SWIRL-101, `plugin/clock_map.rs`, `conn.rs`): per slot
    the mapping from the re-stamped `capture_ts` back to the phone (§4.4).
    Send rules: a new entry before the first media of a slot after its
    gate opens or for a new source feed (`valid_from` = that frame's
    re-stamped ts); a new entry when `ts_offset` or `clock_offset` moved
    by ≥ 1 ms or `clock_offset` went None ↔ Some, sent before that frame's
    `DATA`. Loss repair without ACKs: the current entry is resent
    unchanged (same `valid_from`) when a frame goes out ≥ 1 s after the
    last send, and after every heartbeat reply's `FEED_STATE` for all
    slots that have an entry. Nothing extra goes out on an idle connection
    (the heartbeat stays 1 in, 2 out). A slot's mapping is forgotten when
    it leaves the set, changes key, is not live, or the connection idles
    out. Known limit: the playout clock slews release times (≤ 500 µs/s),
    so `ts_offset` drifts and the rebuilt original timestamps are within
    1 ms, not exact (measured 0.13–0.2 ms on loopback). A fixed-offset
    re-stamp per slot would make them exact at the cost of the re-stamped
    time being within 1 ms of the scheduled release; not done. With a
    `pts_offset` (SWIRL-174) the mapping is the same shift of the time
    axis: the entry is chosen by the frame's re-stamped `capture_ts` and
    applied to its presentation time (`capture_ts` + `pts_offset`), so the
    original timestamp, the capture age and the latency display are those
    of the picture the frame shows.
  - *Stats:* per connection (`ConnStats`, readable by tests through
    `Server::plugin_hub`): datagrams and bytes in and out, probes,
    `FEED_STATE`s, sets applied, frames and `DATA` sent, retransmits,
    frames gated and dropped, ACK/NACK, largest forward delay, idle
    resets, `keyframe_requests_in` / `_forwarded` / `_deduped`,
    `clock_maps_out`, `clock_map_entries_out`. A
    `plugin stats` line (with `d_keyframe_requests_in`,
    `d_keyframe_requests_deduped` and `d_clock_maps_out`) every
    `SWL_STATS_INTERVAL_MS`: info when media flowed or the set changed,
    debug for heartbeat-only intervals, nothing when silent. Server-wide
    `plugin_*` counters for the dispatcher.
  - *Settings:* `SWL_PLUGIN_LATENCY_MS` (300, 100–2000; the fallback for
    credentials without `latency_ms`; `ConnStats::latency_ms` and the
    `plugin stats` line show the budget in use), `SWL_PLUGIN_AUDIO`
    (`release`; `continuous` for a plugin without the resampler; `frame`
    for the audio stamps before SWIRL-183), idle
    timeout 30 s, media queue 1024 frames. The `plugin_audio_*` counters
    of the audio stamps are in `ServerStats`, in the `session stats` line
    (`plugin_audio_filled`, `_dropped`, `_inserted`, `_resyncs`,
    `_unfilled`, cumulative), the session-end log
    (`plugin_audio_silence_frames`, `_gaps_unfilled`, `_drift_dropped`,
    `_drift_inserted`, `_resyncs`) and the trace stats (`plugin`).
  - Not yet: packet traces for plugin connections; port 7001 in the local
    compose file (`infra/docker/ingest/docker-compose.local.yml`).
