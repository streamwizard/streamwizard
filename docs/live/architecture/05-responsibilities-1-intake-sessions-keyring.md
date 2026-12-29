### 5.3 Responsibilities

- Receive, decrypt, reorder, jitter buffer, retransmit requests.
- Health engine and outage state machine (see 6).
- Accept plugin connections, track feed subscriptions, push feed state
  (live/offline) and media to subscribers.
- Mux to MPEG-TS and serve SRT to OBS (fallback path).
- Emit health, session and metadata events: session open, end and 30 s
  stats rows to rest-api, 1 s stats to ws-server (SWIRL-139, SWIRL-421,
  §5.4), which writes the InfluxDB points (SWIRL-424, SW-883).
- Packet traces per session for debugging and replay.

**Custom-protocol receiver** (SWIRL-19, single link; `crates/ingest`,
`ingest serve`). One tokio task (the dispatcher) reads the UDP socket and
owns the session table; one task per live session owns its keys and does
the rest.

- **Receive buffer and stalls** (SWIRL-268, `udp_socket.rs`,
  `loop_stall.rs`). Both links of every session arrive on the one phone
  socket. While the ingest does not run, the kernel buffers into it and
  drops once it is full: in an S24 run the process stood still for
  2.92 s on a loaded PC, the default buffer (212,992 bytes, about 0.15 s
  at 6 Mbit/s) was full after about 0.5 s, about 380 packets were dropped
  and 96 frames lost. So:
  - The socket asks for `SO_RCVBUF` = `SWL_UDP_RCVBUF_MIB` (default
    **8 MiB**; Linux doubles it to 16 MiB for its bookkeeping, about
    7,000 datagrams of 1200 bytes, about 1.5 s of five 6 Mbit/s
    sessions), reads back what it got and logs both at start; it warns,
    naming `net.core.rmem_max`, when it got less than it asked.
  - Linux grants at most twice **`net.core.rmem_max`**, a host-wide
    setting: on the 6.6 kernels checked (WSL2, Docker Desktop) it is not
    per network namespace, so a container cannot raise it (Compose
    `sysctls: net.core.rmem_max` fails at container start: the file is
    not in the container's `/proc/sys`). `SO_RCVBUFFORCE` would bypass
    the limit but needs `CAP_NET_ADMIN` in the public-facing ingest; not
    used. **Production (and any host that runs the ingest, Docker or
    not) sets `net.core.rmem_max = 8388608` or more on the host**
    or the buffer stays at twice its old value and the start log line
    warns. The old ingest server's installer (SWIRL-271)
    does this: it writes `/etc/sysctl.d/90-streamwizard-udp.conf` (8388608,
    or the host's bigger value), applies it with `sysctl -p` and fails the
    install if the value is still below 8388608; uninstall removes the
    file. It covers Docker nodes too (host setting). OBS nodes do not get
    it for now: add it only if the ingest drop counter or the plugin's
    stats show dropped packets. Locally WSL starts at 212,992 (granted
    425,984 bytes); `sudo sysctl -w net.core.rmem_max=8388608` lasts
    until `wsl --shutdown` (never `.wslconfig`).
  - The dispatcher (with a 100 ms heartbeat) and each session loop
    measure how late they woke against the later of their timer's
    deadline and the start of the wait; more than 50 ms is a stall: a
    `event loop woke late (stall)` warning (`event_loop`, `late_ms`; the
    session's line also its id, as in `session stats`), at most one per
    second for the dispatcher and one per second across all sessions,
    counted in `dispatcher_stalls`, `session_stalls` and `stall_max_ms`.
  - The kernel's drop count of the socket (`sk_drops`, what
    `SO_RXQ_OVFL` reports) is read once per second from
    `/proc/self/net/udp`/`udp6` by the socket's inode, off the
    dispatcher (no `recvmsg` with control messages, no unsafe code; Linux
    only) into `socket_drops`, with a warning when it grew (at most one
    per 10 s). `session stats` carries `stalls`, `d_stalls` (the
    session's loop), `dispatcher_stalls`, `socket_drops`,
    `d_socket_drops` (the socket's, server-wide).
  - Test (`crates/ingest/tests/rcvbuf_stall.rs`): the ingest does not run
    for 1 s while 6 Mbit/s of 1200-byte datagrams arrive on 127.0.0.1.
    With the 8 MiB buffer granted nothing may be lost; with a shorter
    grant that part is skipped with a `SKIPPED` line
    (`SWL_TEST_REQUIRE_RCVBUF=1`: fails instead). Either way the stall
    line must show at least 850 ms and read + kernel drops must equal
    sent. On WSL (2026-11-27, 425,984 bytes granted): 939 sent, 440
    dropped, `late_ms=999`.
  - Not done: kernel receive timestamps (`SO_TIMESTAMPNS`) in the packet
    trace; they need `recvmsg` with control messages. The SRT input's
    sockets are libsrt's own: libsrt sets a large `SO_RCVBUF` itself
    (`SRTO_UDP_RCVBUF`) and is capped by the same `net.core.rmem_max`
    (measured with `ss -uam` on WSL, 2026-11-27: every libsrt socket of
    the `srt_input` test at 425,984 bytes, like the phone socket), so the
    host setting serves both and no code change is needed there. The plugin
    socket mostly sends; it keeps the kernel default.
- **Cheap checks first.** Per datagram, before any crypto: a region
  ping echo request (§4.4, SWIRL-314) is answered or, over its own
  per-source and node budget, dropped, and nothing else happens to it;
  otherwise the clear header decodes and the datagram is at most `MAX_DATAGRAM`; then the
  `session_id` decides. An id the ingest **holds** (in the session table,
  live or being looked up, or in the key ring: keys out, parked or spent)
  never meets the invalid-packet budget: a live session's datagram goes
  to its task's bounded queue (dropped when full), a parked id starts its
  resume lookup (unless its last one failed and is still in the negative
  cache), the rest are dropped. Everything else (malformed, id 0, new or
  negative-cached ids) is checked against the source's budget (dropped
  unread when over it) and charged; a new id meets the lookup budget
  below before the charge, and is not charged when that drops it. A
  datagram for an id that is being looked up is dropped; the phone resends
  `LINK_HELLO` until it gets an answer (SWIRL-142, SWIRL-178, SWIRL-179).
- **Sessions come from the session endpoint only** (§4.2). An unknown id
  triggers one `GET /api/ingest-nodes/live-sessions/:id` (one lookup per id
  in flight), within the lookup budget below. "404" here and below is
  rest-api's own, with `revoked: true` (§4.2); any other 404 is a lookup
  error. 404, a lookup error, a 429,
  an expired session, another protocol version or a `latency_ms` outside
  800..=10000 (logged, counted in `sessions_bad_latency`, before any key is
  derived) put the id in a **negative cache for 10 s**, never longer (a
  429's `Retry-After` does not extend it): its datagrams are dropped
  without another lookup. Each session's receiver runs on its own `latency_ms` (the node's
  other reliability settings unchanged), logged at session start, in every
  `session stats` line and in the trace's `stats` line (`latency_ms`,
  `latency_source`: `session` or `env_fallback`); a plugin keyframe
  request for its feed stays pending at most that budget + 1 s. Bounds:
  256 sessions, 32 lookups in flight, 65536 negative entries (while full,
  unknown ids get no lookup).
  The secret goes from the lookup task to the key ring in its zeroizing
  box; the key ring derives from it or drops it unused (parked keys). It
  is never logged.
- **Lookup budget** (SWIRL-142, SWIRL-179, `lookup_budget.rs`). Lookups of
  new ids are limited per source (IPv4 address, IPv6 /48): at most 4 in
  flight, and each miss (404, a refused session, a 429) costs a token of a
  bucket with burst 10, refilled 1 per 30 s; a lookup in flight reserves
  its token, a found session costs nothing, a lookup error (rest-api down,
  5xx) is free. A 429 counts because an older rest-api answers it to misses
  over the node's limit. Node-wide, at most 10
  new-id lookups per second (burst 32). Over budget, the datagram is
  dropped without a charge or a negative entry (`lookups_budget_dropped`,
  a rate-limited log line). Resume lookups of parked ids and the session
  tasks' re-checks are never limited. A 429 from rest-api is logged
  (rate-limited) and counted (`lookups_rate_limited`). Reason: rest-api
  reports a node with many misses and limits its requests (§4.2), so
  unauthenticated traffic must not be able to spend them, and valid sessions
  must not wait behind junk. The
  values are reasoned, not measured (`ServerConfig::lookup_limits`).
  Slots for resumes (SWIRL-261): new-id lookups may hold at most
  `max_new_lookups` (24) of the `max_pending_lookups` (32) slots, and a
  new id also leaves the same reserve (8) free below `max_sessions`. A
  slow rest-api can then not let new ids starve a parked session's resume
  (refusals are `lookups_refused`, the log line says `kind = new|resume`).
  With these defaults the cap, not the node burst of 32, bounds new-id
  lookups in flight; for the burst to be reachable, raise
  `max_pending_lookups` to 40 or more.
- **Key ring** (SWIRL-128, `keyring.rs`): the only place in the ingest that
  derives phone session keys (`SessionKeys::derive`, `Role::Server`), at
  most once per `session_id` per process (§4.3). Per id it holds one of:
  - *out:* a session task holds the keys (a lease only the key ring can
    make; it comes back when the task ends);
  - *parked:* the session ended idle; its keys, transmit counter and
    replay window are kept. When packets return, the id is looked up
    again as before (re-authorised against rest-api) and the session
    resumes with the parked keys: counters continue, captured packets stay
    rejected. Parked keys are dropped at the session's `expires_at`
    (checked every second), when the return lookup answers 404, expired
    or another protocol version, or when the park is full (**1024**
    parked sessions, about 1.2 KiB each; the oldest is dropped). A
    transient lookup error keeps them;
  - *spent:* the keys are gone (expired, revoked, stopped by the phone,
    failed task, shutdown,
    dropped from the park). The id's datagrams are dropped without a
    lookup and, the id being held, without a charge (`keys_spent_dropped`,
    SWIRL-178); it is **never derived
    again** in this process, so the phone has to request a new session.
    A spent id is forgotten only when the session can no longer be valid:
    after its last known `expires_at`, at least 24 h (the longest
    session, §4.2) after the derivation, and at least 24 h + 5 min after
    it was spent (SWIRL-140: a renewed session can still be valid at
    rest-api when the ingest spends it, §4.3 "Session renewal").

  All three count against **65536 known sessions**: while full, a new id
  gets no lookup (`lookups_refused`), the same fail-closed rule as the
  negative cache; known ids are not affected. Each user (the lookup's
  `user_id`) may hold at most **512** of them (SWIRL-460,
  `SWL_MAX_KNOWN_SESSIONS_PER_USER`); at that cap the user's new ids get
  no keys (`sessions_refused_user_full`), so one account churning
  sessions cannot fill the ring for everyone. Refusing is the safe answer
  whenever the key state is not there: the key ring never falls back to
  deriving again. **Restarts** (SWIRL-132, §4.3): a new id is derived only
  if its `created_at` is at or after this process's start
  (`ServerConfig::process_start`, set when `Server::bind` is called);
  older or missing ones are refused, kept as spent until their
  `expires_at` and counted in `sessions_before_start` (and
  `lookups_refused`). Revocation
  of a parked session is noticed when it returns (there is no re-check
  while parked); until then its keys stay, bounded by `expires_at` and
  the cap. Counters: `sessions_parked`, `sessions_resumed`,
  `parked_dropped`, `keys_spent_dropped`, `sessions_before_start`.
- **Rate limit for invalid packets.** A token bucket per source (IPv4
  address, IPv6 /64): every malformed datagram, id 0, unknown or
  cached-negative session id, and every failed tag, replay or too-old
  counter inside a session costs one token (burst 200, 50/s). A source
  without tokens has its malformed and unheld-id datagrams dropped before
  any negative-cache or lookup work. It never applies to ids the ingest
  holds, so junk from an address shared through carrier NAT does not touch
  a running or resuming session; a new session from that address waits
  until the budget allows its first lookup (SWIRL-178). Tests:
  `crates/ingest/tests/junk_shared_source.rs` and `lookup_miss_budget.rs`.

  How the limits work together (SWIRL-142, SWIRL-178, SWIRL-179,
  SWIRL-180):

  - The ingest reads the clear header first; ids it holds (session table,
    key ring) are never checked against or charged to the source budget.
    The budget gates malformed datagrams, id 0 and new or negative-cached
    ids only (SWIRL-178).
  - New ids have a lookup budget (SWIRL-179, "Lookup budget" above).
    Resumes and re-checks are never limited. A 429 is cached for 10 s at
    most.
  - rest-api reads first and counts only misses. It reports a node with too
    many once per window, answers each miss with the same 404, and has a
    per-node request limit (30/s, burst 100) for load (SWIRL-180).
- **Links** are their `link_id` from authentic packets. A link's address is
  the source of its newest authentic packet (highest `tx_counter`) once the
  path check below has passed, so a NAT rebinding moves the link to the new
  port and reordered packets from the old one don't move it back. Any authentic packet registers a link;
  `LINK_HELLO` adds the link kind and client version. The first authentic
  packet gets a `PROBE` right away, which is the phone's signal that the
  session is up.
  - **Path check before a move (SWIRL-507, SWIRL-509).** Like QUIC's
    path validation, with no wire, phone or plugin change (`crates/ingest`
    `path_check.rs`, `live/rebind.rs`):
    - A newer authentic packet from another address makes it the link's
      **candidate**. The packet is used as before; sends stay on the
      current address.
    - The ingest sends a `PROBE` request to the candidate at once and
      remembers its id (`link_id << 24 | 0x00F0_0000 | n`, so the
      prober's own ids don't meet it; the reply feeds no prober, RTT or
      clock). The phone answers on the link the request came in
      on (`crates/sender` `uplink/receive.rs`), so the reply leaves from
      the phone's real address.
    - The link moves (`link_rebinds` counts) only on the authentic reply
      with that id **from the candidate**. A reply from another address
      does not count.
    - A newer authentic packet from the current address after the
      challenge drops the candidate: the real phone is still there.
    - One candidate per link; no reply within max(2 × SRTT, 200 ms): the
      next newer packet from the candidate sends the challenge again (same
      id, so a reply later than that still counts), and a newer packet
      from another new address replaces the candidate. A new link's first
      address is taken as before.
    - Cost: on a real NAT rebind `ACK`/`NACK` go to the old address for
      about one RTT, well inside every latency preset (0.8 s and up).
      A challenge reply counts only on its own link.
    - Rejected: a limit on moves per second, pinning the address (breaks NAT
      rebinding), `ACK`/`NACK` copies to the candidate while it is checked
      (no RTT gap, more code; later if the gap shows in tests).
  - **Several links (SWIRL-202, no wire change).** The ingest probes every
    link (own prober and RTT per link); a probe request is answered on the
    link it arrived on. `ACK` and `FEEDBACK` go on the **reply link**: the
    alive link with the lowest smoothed RTT. It stays until another alive
    link is faster by max(RTT / 4, 5 ms), and changes at once when it dies.
    A `NACK`, and a `FEEDBACK` that carries a cut or a keyframe request,
    also go on the second-best alive link: they are small, rare and costly
    to lose.
  - A link is **dead** after 300 ms without an authentic packet while
    another link was heard in the last 150 ms (links that fall silent
    together are an outage, not a dead link); it is alive again at its next
    authentic packet. A single-link session never has a dead link and keeps
    its idle rules.
  - Per-link stats (RTT, receive rate, dead and reply-link counters) are in
    the `session stats` log line, the stats JSON and the `FEEDBACK` link
    list (alive links only, at most `MAX_FEEDBACK_LINKS`). The loss in each
    `FEEDBACK` entry is the **session's** loss: `seq` is per session, so
    exact loss per link at the ingest would need a wire change.
  - `session stats` `link_detail`: one entry per link, space-separated,
    `id/kind/addr/state/srtt_ms/kbps/data/dups/downs/q_ms/jit_ms/vid_permille/loss_permyriad`
    (`kbps`: `DATA` datagram bytes over 500 ms; `data`, `dups`: `DATA`
    packets on the link and those of them the session already had; the
    last four since SWIRL-36, `-` when there is none: the link's queue
    delay now, its jitter, its share of the session's video over 1 s, and
    the loss attributable to it over 1 s; definitions in §4.6 "Per-link
    estimation"). No script parses it yet.
- **Session end.** At `expires_at`; when a **re-check** against rest-api
  (every 60 s) answers rest-api's 404 (ended, revoked, key rotated, plan
  lost; a 404 without `revoked: true` is a failed re-check); after
  **60 s without authentic packets** (SWIRL-39; was 30 s) (idle: the keys are parked in the key
  ring, and the id is looked up again when packets return and resumes
  with the same keys, counter and replay window; while OBS callers are
  connected to its SRT output and the filler runs, the session is held
  live for up to `SWL_IDLE_HOLD_MAX_MS`, default 10 min, longer); when the phone sends
  `CMD_SESSION_END` (SWIRL-137, §4.4: the streamer pressed stop; reason
  `stopped`, counter `sessions_stopped`, logged "session stopped by the
  phone"). The session first **drains**: later `DATA` is ignored, the
  receiver releases what it holds on its normal schedule to the plugin
  and the SRT output, and the session ends once the receiver holds no
  frame, at the latest one latency budget + 200 ms after the end message.
  No SRT filler and no outage-state changes during the drain (it is no
  outage). At the end the plugin feed goes Offline and the SRT output
  closes before the recording's files are closed; an SRT caller's thread
  first sends its held lead at its usual pace and waits (≤ 1 s each) for
  libsrt's ACKs and the caller's latency, since closing a live socket
  drops undelivered data. The plugin conn sends the media already queued
  for a slot before the `FEED_STATE` that takes it off live, and the
  plugin client keeps the slot's clock map until its jitter buffer has
  played that tail out (at most its latency); on shutdown. Only an
  idle end keeps the keys; after any other end they are spent. Expired
  and revoked ids go to the negative cache. A failed re-check keeps the
  session (**fail open**, below). A re-check that
  returns a later `expires_at` (a renewal, §6) moves the end. When
  `expires_at` arrives, the session runs one more re-check before it
  ends (SWIRL-140) and keeps serving while that check runs (bounded by
  the lookup timeout). A later `expires_at` keeps it going; anything else
  ends it (fail closed). A renewal that the 60 s re-check has not seen
  yet therefore causes no gap. The re-check result is one struct applied
  in one place (`RecheckInfo` in `live.rs`): the expiry and the output
  keys (SWIRL-143, "SRT output" below).
  - **Fail-open rule (SWIRL-143).** A
    periodic re-check that gets no answer from rest-api (unreachable,
    timeout, 5xx, 429) changes nothing: the session keeps running with
    the last expiry and output keys it knows, and the next re-check tries
    again. Running streams continue during a rest-api outage, at most
    until the session expires (`expires_at`, §4.2).
  - The final re-check at the expiry fails closed, and a renewal goes
    through rest-api, so an outage never extends a session. Sessions
    cannot start or resume during the outage (lookups fail closed, above).
  - Failed re-checks are counted (`recheck_failures`, next to
    `rechecks`) and logged as a warning each, so an outage is visible.
- **Keyframe requests** (SWIRL-144, `keyframe_policy.rs`). A *wish* for a
  keyframe is either a repair (`KeyframeNeeded` from the receiver, a
  plugin's `KEYFRAME_REQUEST`, the SRT output's outage, filler and
  hand-over cases) or a join (a new SRT caller, a new plugin subscriber).
  A wish becomes a `FEEDBACK` with the keyframe flag (`FEEDBACK` has no
  feed id, so one request covers all feeds). It never waits for the
  bitrate timer and carries the current target like every `FEEDBACK`.
  Rules:
  - The regular keyframe interval is measured on feed 0's released
    keyframes: the largest of the last 4 clean gaps (100 ms..10 s, no
    video loss or 500 ms pause in it, not ending at a keyframe we asked
    for). So extra keyframes never shrink it.
  - At most one request per session per measured interval, at least
    `keyframe_request_interval` (1 s, also the limit while the interval is
    unknown). After a request, wishes wait until its keyframe could have
    come; any released keyframe ends the wait.
  - No request when the next regular keyframe (last + interval) is
    released before a requested one could be (now + budget + RTT): the
    wish is held, and the regular keyframe serves it (counted as
    `keyframe_skipped`). If the regular keyframe is overdue by an eighth
    of the interval (100–500 ms), the held wish goes out. Only for wishes
    on feed 0.
  - Joins have a budget per output key: burst 3, then 1 per 20 s
    (`keyframe_join_burst`, `keyframe_join_refill`; code only, no env). A
    join over budget raises no wish (`keyframe_joins_over_budget`): that
    caller starts at the next regular keyframe. Repair never costs join
    budget.
  - Effect, tested: a caller reconnecting every 100 ms against a 2 s GOP
    asks at most 3 + 1 per 20 s (before: 1 per second); with the app's 2 s
    budget and a 2 s GOP the regular keyframe always comes first, so no
    request goes out once the interval is known. A plugin request early in
    a 2 s GOP (800 ms budget) still reaches the phone and its keyframe
    comes before the regular one.
