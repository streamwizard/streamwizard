### 4.5 Reliability

- Fixed latency budget per session: default **2 s**, configurable per
  streamer from 0.8 to 10 s (default kept after SWIRL-24, measurements
  below).
  **The session owns it** (SWIRL-133): rest-api states `latency_ms` for
  the session in both session answers (§4.2), and the phone and the ingest
  each take it from there, so they cannot differ. A mismatch loses frames
  in an outage while viewers still pay the larger budget (simulated: ingest
  4 s with phone 2 s lost 118 frames in a 3 s outage, 0 with both at 4 s).
  Out-of-range values are refused on both ends, never clamped. A lookup
  without the field (rest-api older than SWIRL-133) uses the ingest's
  `SWL_LATENCY_MS` (warning, `sessions_latency_fallback`); a phone without
  it in its answer uses 2 s. Test (`crates/ingest/tests/latency_budget.rs`,
  real time, every datagram dropped both ways for 3 s): both ends at 4 s
  from the session, 0 of 788 frames lost; both at 2 s, 236 lost before SWIRL-136 (the whole
  outage: the deadline of a missing packet was estimated from the packet
  before the gap, so a gap longer than the budget was given up at once),
  82 lost after it (3 NACKs, 327 retransmits: the tail the phone still
  held is repaired).
  **The streamer picks the delay per stream** (SWIRL-374, 2026-12-05).
  Presets in the app's Network settings: Home / Wi-Fi 1 s, City / 4G-5G
  2 s (default), Remote / forest 5 s (the recommendation for remote
  areas). A custom value from 0.8 to 10 s sits under the Advanced card;
  above 5 s is allowed but not recommended. No pre-live sheet. The delay is
  locked while live, because phone and ingest must use the same
  `latency_ms`; a session switch during a stream keeps the old session's
  delay. Flow: the app saves the choice locally and sends `latency_ms` in
  `POST /api/live/sessions`. rest-api refuses values outside 800..10000 ms,
  caps a value above `LIVE_MAX_LATENCY_MS` (default 5000, §4.10), stores it
  in the session row (`latency_ms` column) and returns it in the create
  answer and in the ingest's lookup. A request without it (older apps) gets
  `LIVE_LATENCY_MS` (2 s). Plugin sessions are unchanged (100..2000 ms).
  Growing the delay by itself during a stream: *Auto-grow delay* below.
  SWIRL-21 (home Wi-Fi, §16) had 0 late frames at 2 s with a worst
  inter-arrival gap of 401 ms and RTT under 50 ms, so Wi-Fi alone would
  allow a much smaller budget; cellular (SWIRL-24/93) decides the default.
  SWIRL-24 (2026-11-27, S24 on a real LTE network at a desk, one link, 10 min,
  2 s budget): capture-to-arrival median 36 ms, p99 540 ms, max 2.47 s;
  RTT 28–105 ms; 0 packets lost. One uplink capacity drop (about 6 to
  0.5 Mbit/s) was cut to the 500 kbit/s floor 0.7 s after it began, but
  the data already queued took up to 2.5 s to drain: 75 frames (0.15 %)
  lost at 2 s. Frames over budget: 225 at 1 s, 131 at 1.5 s, 74 at 2 s,
  0 at 2.5 s. 2 s was kept: bonding (§4.6) should absorb such drops,
  and every streamer would pay for a larger default. 5G and a moving
  phone are not measured.
  SWIRL-93 (2026-11-27, S24 on mobile data only, LTE, one link, 21 min,
  2 s budget): 0 lost, 0 late, 0 stalls, 1 NACK, 3 recovered, loss 0;
  RTT min 27 ms, smoothed median 79 ms, max 174 ms; 2.2 Mbit/s median
  (0.7–6.1), 163 bitrate cuts; about 950 B payload per data packet. OBS
  Media Source: 1212 one-second picture samples, none repeated, 0 render
  skipped frames. Ingest `clock_drift_ppm` median +65, one early reading
  of −4181 while settling.
  The receiver releases frames at `capture_ts + latency`.
- **Auto-grow delay** (SWIRL-375, decided 2026-12-05).
  An Advanced opt-in, **off by default** (Settings "Advanced" card); off
  = the fixed budget above for the whole stream, no stats field, no
  button.
  - **Who decides:** the ingest alone. The playout delay only exists on
    the receiver (`capture_ts + offset + latency`), so no switch at a
    common media timestamp is needed. With auto-grow on, the session
    lookup and create answer carry `latency_max_ms` next to `latency_ms`
    (refused unless `latency_ms` ≤ `latency_max_ms` ≤ 10000, never
    clamped). The phone runs its sender at the max (it gives up a packet
    at its own budget, so it must keep outage frames as long as the
    ingest may wait for them; the 16 MiB retransmit buffer already holds
    10 s). Without the field nothing changes. Only phones that ask get
    the field, and `LIVE_MAX_LATENCY_MS` is the only ingest gate (§4.10;
    an ingest before SWIRL-375 ignores it, so the phone just keeps frames
    longer): the phone asks
    with `latency_max_ms` in the create request (the app sends 10000 when
    its toggle is on; no server-side setting), rest-api caps it to
    `LIVE_MAX_LATENCY_MS` (the ingest gate) and stores it on the session
    row; a cap at or below `latency_ms` grants nothing (SWIRL-393).
  - **When it grows:** while no authentic packet arrives from the
    phone (an outage: the SRT filler already shows a frozen picture, so
    the extra delay costs viewers nothing more). After at least 1 s of
    silence (Wi-Fi gaps reach 401 ms; without this floor a 0.8 or 1 s
    budget grew while packets flowed), when silence + 1 s passes the
    budget, the budget becomes silence + 1 s rounded up to 0.5 s, capped
    at the max. That silence (after media) also opens an outage episode
    (SWIRL-444): until the gaps that opened up to the silence are filled
    or given up, the oldest missing packet keeps 1 s before its deadline,
    the same one the receiver gives it up at (the release time of the
    nearest packet received after it, which tightens as resends come in).
    When its time left drops under 1 s, the budget grows by the shortfall
    in the same 0.5 s steps, up to the max. The margin (1 s) is above the
    give-up's (half an RTT), so a hole that never comes and is not
    declared gone (`CMD_GONE`) keeps the budget growing to the max (the
    phone holds packets that long anyway). Without the rule the budget
    stopped when the first packet came back, and a slow link resending
    the backlog ran past the deadlines (S24: 114 frames lost after a
    6.5 s outage; fake phone repro, `srt_auto_grow`
    `slow_drain_after_an_outage`: 66–83 lost before, 8–16 after). The rest
    is the phone's repair back-off, which stalls the oldest hole (~0.8 s
    per retry) so the budget follows it to the max; without the back-off
    0–5 are lost, and a faster drain keeps the budget at the silence grow
    (`fast_drain_without_repair_backoff`: 8–8.5 s, 0 lost). Loss on a working
    link opens no episode and never grows the budget. A reset during an ongoing outage grows again from there. It never shrinks by itself and nothing
    plays faster to catch up. Frame lateness (p99) as a
    second trigger is not adopted: lateness happens while the picture
    moves, so a grow there would add a visible freeze.
  - **Back to normal:** a reset sets the start budget again. Held frames
    whose new release time has passed are dropped, not released in a
    burst; video restarts at the next keyframe (one is requested), audio
    is held until that keyframe. Viewers skip the extra seconds; the
    picture waits at most one keyframe interval.
  - **Output:** the SRT muxer on the release clock takes each step at
    once (`step_clock`, otherwise it would follow at the 1000 ppm slew
    for hours), so PTS never step back and the filler bridges both the
    grow and the jump. The plugin feed's keyframe-pending timeout
    follows each step, a grow also extends a pending request
    (SWIRL-394). Its audio re-places once per step: the stamps jump and
    the plugin re-places them after its 250 ms jump guard
    (`SWIRL_RS_JUMP_GUARD_NS`); A/V on a grow is still to be measured
    in cloud OBS (SWIRL-394, Needs testing).
  - **Who presses it:** the streamer in the app ("Back to normal delay" in
    the link sheet: `CONTROL` `CMD_LATENCY_RESET`, §4.4, SWIRL-391; enabled
    only once the ingest sent its delay and it is above the start; it
    carries that delay and the ingest resets only while its budget is at
    least that, so a late copy never undoes a newer grow; 3 copies, so
    pressed during an outage they are lost: press it again once packets
    flow) and in their own dashboard (SWIRL-426): a
    "Reset delay" button on the IRL ingest page, shown only when the stats
    carry `latency_start_ms`, calls rest-api `POST
    /api/live/ingest-sessions/reset-latency` (user auth, no session id:
    it resets the caller's own open ingest sessions). rest-api calls
    ws-server's internal `POST /internal/ingest-sessions/:id/reset-latency`,
    which sends `{"kind":"reset_latency","session_id":…}` on the owning
    node's ingest-node socket. The node routes it by the ingest session id
    to that session's loop (registered while its stats report is open).
    Both triggers call the one `reset_latency`; a reset with auto-grow off
    or at the start budget does nothing, so repeats are safe. Limits: the
    report closes after 5 s of silence, so a dashboard reset during a
    longer outage is dropped (press it once packets flow again); ws-server
    keeps node sockets per process (one replica for now). An ingest
    before SWIRL-391 drops the phone's command (an unknown `CONTROL`
    command is ignored, §4.10). Mods: nothing
    grants a user rights on another user's channel today (only admin roles
    and Twitch chat levels), so mods get the button with a mod-rights
    feature (follow-up).
  - **Showing it:** the ingest's 1 s stats sample (to ws-server's
    ingest-node socket since SWIRL-421) carries the current `latency_ms`
    and `latency_start_ms` (only with auto-grow on). ws-server pushes stats
    only to the owner's room; the dashboard's IRL ingest page shows a
    delay readout when `latency_start_ms` is present (SWIRL-393). Mods see
    it with the mod-rights feature; the phone gets the current value in
    `FEEDBACK` `latency_ms` (§4.4, gated on its build, §4.10, SWIRL-391)
    and shows it in the link sheet; the privacy feed delay follows it.
  - **Measured** (`crates/ingest/tests/srt_auto_grow.rs`, `#[ignore]`d,
    real time, fake phone, release clock with the filler, SRT caller,
    start 2 s, max 10 s, 6.25 s phone blackout, 3 runs alike): budget
    2.0 → 2.5 → 3.5 → 4.5 → 5.5 → 7.5 s, 0 frames lost (fixed 2 s: 361
    lost), no PTS step back, A/V 0.1 ms before and 4 ms after the grow;
    after the reset latency +0.0 ms vs the start, first video a keyframe,
    A/V 0.1 ms. SWIRL-391 (reset from the phone's `CMD_LATENCY_RESET`,
    the same file): starts 0.8, 1 and 2 s all grow to 7.5 s and go back
    to the start, the phone's `FEEDBACK` value follows (start, 7.5 s,
    start), no PES-to-PES PTS step over 100 ms or back, first video
    after the reset a keyframe, audio 3–6 ms after it, A/V within 0.4 ms;
    a reset at the start budget drops nothing; a second 3 s blackout
    after the reset grows again from the start (to 4.5 s). Cost: the
    picture freezes about 1 s earlier than with a fixed budget (each grow
    also delays the held frames before the outage).
- NACK-based retransmit while a packet can still make its deadline;
  retransmits may go out on a different (better) link.
- FEC: **off by default** (retransmits only). With the 2 s budget and
  cellular RTTs, NACK repairs every loss pattern FEC can (SWIRL-45,
  research note `swirl-45-fec-scheme`). Loss measured on a phone agrees
  (SW-1010, see *Measured cellular loss* below). When it is on, it is
  Reed-Solomon (`reed-solomon-simd`), adaptive and server-driven (built in
  SWIRL-281; wire format in §4.4):
  - **When:** the ingest (`reliability::FecControl`) turns it on only when
    the budget leaves fewer than 4 NACK rounds at the measured RTT
    (`budget - 2 x reorder window - RTT/2 < 4 x (1.25 x RTT + reorder
    window)`: with the 10 ms reorder window, RTT above ~353 ms at 2 s and
    ~135 ms at 0.8 s), and the loss is surely at least 0.5 %: over the
    last 1 s or the last 5 s, at least 8 seqs lost and
    `p - 3 x sqrt(p(1-p)/n) >= 0.5 %` (a 3-sigma lower bound; SWIRL-321/322).
    So 5 % loss turns it on in about 0.45-0.7 s, while 0.3-0.4 %
    background loss does not reach the bar from sampling noise. For this
    turn-on test each seq gap counts at most 4 lost, so one burst (a
    short stall FEC cannot rebuild) does not turn it on. It stays on while
    the plain 5 s loss is at least 0.5 %. Loss is counted
    before repair (FEC-rebuilt packets are lost), not counting seq gaps
    that end an arrival gap of 100 ms or more on all links together, or
    loss while the bitrate controller is congested. Link drops on a bond
    (SWIRL-323): a seq gap is held 130 ms plus the delay spread of the
    alive links (max - min SRTT of the links with RTT samples, the full
    RTT difference since the extra delay is mostly uplink; at most 300 ms;
    0 on one link) before it counts, because a slower link's last packets
    arrive after the fast link shows the gap. Late originals in the hold
    take their seq out. Its missing seqs do not count (its delivered ones
    still count as expected) when a steady link is silent 100 ms or more
    around it: at the end of the hold, with the gap seen at most
    max(1 s, 300 ms + 2 × RTT + 100 ms) after that link's last arrival
    (SWIRL-328; the RTT the rule gets, the lowest-RTT alive link's), or
    the silence ended at most 100 ms before the gap. The lookback: the
    phone stops using a link 300 ms after its last probe reply (its link
    timeout), so a dropped link's last seqs show as gaps up to about
    300 ms + 2 × RTT after it, each a 1-seq gap, so a few leaked ones turn
    FEC on. It is 1 s up to 300 ms RTT. Steady: no gap of
    100 ms or more for at least 200 ms before the silence began. So a
    sparse or bursty link (one packet per 200 ms, 5 packets per 200 ms,
    20 per second) does not hide loss with its pauses. Arrivals are
    tracked per link id, copies included, so a link that carries only
    copies counts as steady. Cost: real loss counts the hold later, so
    FEC turns on about that much later. Known limits: a steady link that
    is parked or dropped hides real loss on the other links for up to the
    lookback (1 s at 300 ms RTT; 5 s before SWIRL-328, and at most 5 s, when
    a silent link is forgotten); a link that drops again within 200 ms of
    coming back is not steady yet, so that drop counts as loss; a phone
    with a link timeout above its 300 ms default (it is configurable), or
    a dropped link much slower than the lowest-RTT one, can make a dropped
    link's last seqs count as loss.
    Once FEC has been on in a session, the parity value is in every
    `FEEDBACK` (every 100 ms; 0 when off); before that the field is left
    out, so a session without FEC sends the `FEEDBACK` older phones know.
    One lost `FEEDBACK` costs 100 ms; a change is sent at once, also on the
    second-best link, and turns on the receiver's block buffer
    (`set_fec_active`). FEC turns off only after 5 s below the
    on-conditions.
  - **Phone:** it uses the last `FEEDBACK` value. When its 1 s
    no-`FEEDBACK`/`ACK` bitrate fallback starts, it uses max(last value,
    20 %) until the next `FEEDBACK`: with a dead return path there are no
    NACKs either, so FEC is the only repair left.
  - **How much:** parity is 6 x that loss (the higher of the 1 s and 5 s
    estimates whose bound passes, else the 5 s one) in 5 % steps, 10-40 %;
    it changes only when 6 x loss is a whole step away from the current
    value (without that, the 1 s estimate changed it ~600 times a minute
    at U5). It is on every
    video frame, in blocks of one frame of at most 64 packets (cut at
    1127 B). It is taken out of the video bitrate: the encoder gets
    `target / (1 + overhead)`, the overhead being the FEC bytes (repairs,
    audio copies) per video byte sent in the last 4 s, at least the parity
    and at most max(2 × parity, 60 %); the parity alone during a video
    stall. It is sent again only on a 5 % move or on/off. Each audio packet that went on one link is also sent again
    30 ms later. Repairs not sent within the frame age limit are dropped
    (at most 512 wait).
  - **Measured cellular loss** (SW-1010, S24, uplink loss before repair):

    | Where | Length | Loss | RTT p50 / p95 |
    | --- | --- | --- | --- |
    | At home, 5G NSA, fixed 2.5 Mbit/s (2026-11-28) | 326 s | 0.001 % | 50 / 178 ms |
    | At home, 5G NSA, fixed 4 Mbit/s, above what the link took | 320 s | 0.003 % | 1344 / 2071 ms |
    | Walk, first long session (2026-12-17) | 336 s | 0.534 % | 29.5 / 57.3 ms |
    | Walk, cellular only (2026-12-17) | 3349 s | 0.523 % | 43.0 / 115.4 ms |

    Gilbert-Elliott fit of the last walk session: 13198 ms good, 42.0 ms
    bad, loss 0.00005 and 0.894. At home too few packets were lost for a
    fit. In `fec-sim` with the walk models at the 2 s budget, NACK alone
    lost 0 video frames/min without long drops, and Reed-Solomon cost
    11-24 % more data for no gain. With a 20 s drop every scheme lost
    about 52 frames/min. So the conditions under *When* stay as they are.
    Limits: the walk used adaptive bitrate and did not log 4G or 5G, and
    nothing was measured in a car.
  - **With NACK:** the receiver waits until a protected block has settled,
    then NACKs only what the code cannot rebuild.
  - **Limits:** FEC does not help against link drops or stalls. Rebuilt
    packets count as lost for congestion.
  - **Simulation** (`crates/protocol/tests/sim_fec.rs`): U5 at 300 ms RTT
    and 0.8 s loses 1292 video frames/min without FEC and 0.8/min with it
    (mean of 8 seeds after the start, max 2.2). Since SWIRL-321 a loss
    onset costs 0-10 frames once (was about 24): FEC is on 0.42-0.65 s
    after the loss starts (8 seeds; 0.36-0.55 s before the SWIRL-323
    hold), settling at 25-35 % parity. 0.3 % and 0.4 % background loss,
    with and without a 500 ms drop (4 seeds), never turn it on
    (SWIRL-322); nor does a 0.5 s or 3 s drop of one link of a 2-link bond
    at 0.2 % loss, with that link as fast as the other or 80 ms slower one
    way (4 seeds, SWIRL-323), nor a 3 s drop at 900 ms RTT and a 3 s
    budget (SWIRL-328: B's last seqs show 1.1 s after its last arrival; a
    fixed 1 s lookback turned FEC on there). Since SWIRL-328 the simulated
    phone stops using a link as the real one does: 300 ms after its last
    probe round trip, or 3 s while it has the newest round trip.
    With one link of the bond dropped or parked and 3 % loss on the other
    from 1 s later, FEC is on 0.82-1.67 s after the onset (4 seeds each;
    mean 1.03 s dropped, 1.14 s parked); 3 % on one link alone takes
    0.55-2.0 s by seed (16 seeds), so the 1.5 s target holds on the mean,
    not on every seed (SWIRL-328).
- Packets that miss the deadline are dropped; the decoder recovers at the
  next keyframe, which the server can request immediately.

Implemented in `crates/protocol` (`reliability`, SWIRL-15) as sans-IO
state machines: no sockets, threads, timers or clocks. Every call takes
`now_us` (a monotonic microsecond clock of that side) and returns packets
to send, frames to release and the next wake-up time. The ingest and the
phone (through FFI) do the I/O. `Sender` holds the retransmit buffer;
`Receiver` holds the gap tracker, the reassembler and the jitter buffer.
Both ends send probes, so each has its own RTT estimate.

**Defaults** (`ReliabilityConfig`):

| Setting | Default |
|---|---|
| Latency budget | 2 s (0.8–10 s; other values are rejected) |
| Reorder window before the first NACK | adaptive (below): at least 10 ms and min RTT / 4, at most min(250 ms, latency / 8) |
| Reorder window hold period | 5 s |
| NACK retry | repair RTO, spread out near the deadline; at least 5 ms |
| ACK interval | 100 ms |
| Probe interval | 250 ms |
| RTT before the first sample | 100 ms |
| Retransmit buffer | 16 MiB (holds about 15 s at 8 Mbit/s, enough for a 10 s budget) |
| Tracked seqs (receiver) | 32768 |

**Plugin profile** (`ReliabilityConfig::plugin()`, SWIRL-26): ingest → OBS
plugin connections use their own latency range, **100 ms – 2 s, default
300 ms** (like `SWL_SRT_EGRESS_LATENCY_MS`); the phone range stays
0.8–10 s. As for phones, the connection's credentials carry its budget
(`latency_ms`, SWIRL-133, §11.2); `SWL_PLUGIN_LATENCY_MS` is the
fallback. The reorder window is capped at 50 ms (one path; the budget caps
it at latency / 8 anyway: 37.5 ms at 300 ms, 12.5 ms at 100 ms), floor
10 ms. With the NACK last call at `deadline − repair RTO − 5 ms`, a
300 ms budget leaves several NACK rounds on datacenter RTTs (1–50 ms).
**Idle-probe rule:** `probe_active_window_us` (plugin: 1 s; phone: off)
lets `Sender` and `Receiver` send RTT probes only within 1 s of the last
`DATA` sent or received, so an idle plugin connection carries only the
plugin's heartbeat. Probe requests are always answered. Other defaults as
above.

**Receiver: NACK.** The receiver tracks media `seq` with wrapping
arithmetic (within 2^31, like the ACK rules in §4.4).

- A gap gets its first NACK one **reorder window** after it is seen (see
  below), so a packet that is only late (jitter, or bonded links with
  different delays) is not retransmitted.
- **Last call:** the first NACK goes out no later than `deadline − repair
  RTO − 5 ms`, even if the window says wait. A gap seen after that is
  NACKed at once. The window never costs the NACK whose retransmit could
  still make the deadline.
- **No hopeless NACK** (SWIRL-492): no NACK (first or retry) when
  `now + path > deadline`, `path` being the newest packet's arrival less
  its capture on the playout clock (so a standing queue on the way in
  counts; not the smoothed RTT, which lags a filling queue by seconds).
  The seq stays missing; a packet whose path is 25 ms shorter than the
  one the verdict used wakes the tracker once, so it is NACKed as soon as
  a repair fits again (e.g. after a stall's backlog), else given up as
  before. With two links of different delay the newest seq comes over the
  fast one (a slower copy only fills a gap), and a retransmit goes on a
  link that carries data, so the path used is the repair's. Behind a full 1.1 s queue in a
  2 s budget every NACK was of this kind and its retransmits (about
  660 kbit/s on a 700 kbit/s link) kept the queue full (§4.7 "Below the
  floor"). A new latency budget wakes the tracker too. On a normal path
  (tens of ms) it only skips retries in the last tens of ms before the
  deadline; `path` also holds the newest packet's wait in the sender's
  pacer, which a retransmit skips, so with a pacer backlog (at most
  500 ms) it skips somewhat more.
- **Retry:** the NACK repeats after the *repair RTO* (`SRTT + max(4 ×
  RTTVAR, 1 ms)` over the measured time from a NACK to the arrival of the
  retransmit it caused, RFC 6298 smoothing). So a retransmit that is only
  late is not requested again, whatever path it takes. Before the first
  repair: the probe RTO plus the reorder window. When less than three
  repair RTOs are left before the last call, the time left is spread over
  three more NACKs instead, but never more often than one repair SRTT
  (the sender resends a seq at most once per SRTT anyway): near the
  deadline a redundant retransmit is cheaper than a lost frame.
- A missing packet has no `capture_ts`. Capture times rise with `seq`, so
  its capture time lies between those of the nearest packets received
  before and after it (SWIRL-136). The last call of the first NACK uses
  the packet before (early), so the reorder window never costs a NACK
  that could help. Retries and the give-up use the nearest packet
  received *after* the seq (never early), updated as the gap fills: a
  packet that arrives right after a missing seq becomes the bound of the
  missing seqs before it.
- A seq is given up once `now + SRTT/2` is past that deadline.
- After an outage the whole gap goes in one NACK (one range). The phone
  resends what it still holds: what was captured in the last *budget −
  SRTT/2*, oldest first. The first retransmit bounds the head the phone
  no longer holds, which is then given up without another NACK. Measured
  in the harness (`crates/protocol/tests/outage.rs`, 6 Mbit/s 60 fps,
  keyframe every 2 s): a 1.5 s outage at 2 s and a 3 s outage at 4 s lose
  nothing (clean and 5 % loss, three seeds each); a 3 s outage at 2 s
  lost 320 frames (the whole outage), 0 NACKs and froze the picture
  3.5 s with the old estimate (the packet before the gap); now it loses
  115 (what was captured before the phone's oldest held packet), the
  phone resends 1381 of the 2135 seqs (1.53 MB), audio comes back after
  1.1 s and video at the first keyframe in the repaired tail (1.5 s
  here; without a keyframe there, at a keyframe the phone makes as soon
  as the NACK shows the chain broken, SWIRL-182, see *Sender: retransmit
  buffer*). Seq
  interpolation between both sides was compared and not taken: it is
  early when the gap's packets bunch (keyframes) and lost tail keyframes
  on a 150 ms RTT link. Known limits: not run on a real phone or
  network; if audio and video are not sent in capture order, the bound
  can be early by that skew. Report:
  research note `swirl-136-gap-tail-deadline`.
- Repair burst with the real pacer (SWIRL-182, `crates/sender/tests/
  pacing.rs` `repair_burst_after_an_outage`, loopback, 6 Mbit/s 30 fps,
  2.5 s outage at 2 s): without a bottleneck the phone resends about
  1130 packets in 280 ms (at most 43 per 10 ms). Behind a bottleneck the
  automatic pacing rate (top speed 8 per ms) overruns it: 20 Mbit/s with a
  100 kB queue 1660 drops and 1.0 s of repair, 10 Mbit/s with 20 kB
  8000 drops and 3.6 s; with the pacing rate just under the link rate,
  0 drops and 0.7 s and 1.3 s. The repair back-off (SWIRL-285, SWIRL-337;
  "Sender: pacing" below) caps the burst.
- Missing seqs are packed into ranges, at most 64 per `NACK`; more ranges
  go in more `NACK`s.
- Tracking starts at the sender's `first_seq` from `LINK_HELLO` (SWIRL-95),
  so `DATA` lost before the first packet that arrives is NACKed too (for
  example the whole first keyframe). If `LINK_HELLO` arrives after the
  first `DATA`, the window grows back to `first_seq`, but only before the
  first ACK (after it the sender has already dropped everything before
  `next_expected`). A `first_seq` after the first packet's frame or more
  than 32768 seqs before the newest packet is ignored (memory bound). The
  missing head's deadline is estimated from the oldest packet received, so
  it is late; at worst a few NACKs go out for packets the sender no longer
  holds.
- Fallback when no `LINK_HELLO` arrived in time: tracking starts at the
  first fragment of the first packet's frame. Until the first ACK, an
  older packet extends the window backwards (reordering at stream start).
- Memory is bounded: a seq more than 32768 ahead resets the tracker and
  gives up everything missing. It allocates nothing for the jumped-over
  seqs.

**Reorder window** (SWIRL-96, after RACK, RFC 8985 §6.2, and QUIC's time
threshold, RFC 9002 §6.1.2). The receiver measures reordering instead of
assuming 10 ms:

- *Sample:* whenever an original fills a gap, the time from when the gap
  was seen to its arrival. If the seq was NACKed already, the NACK was
  spurious. If the retransmit came first and the original later, that
  counts too (repaired seqs are remembered for one latency budget, at most
  4096).
- *Grow at once:* the window becomes at least `5/4 ×` every sample, also
  for samples that were not NACKed yet, so reordering close to the edge
  raises the window before it costs a retransmit. Pending first NACKs move
  with it.
- *Decay slowly:* at the end of each 5 s hold period the window shrinks at
  most by half, and not below `5/4 ×` the largest sample of the period that
  just ended. So it always covers the reordering of the last 5 to 10 s.
- *Floor and cap:* at least 10 ms and a quarter of the minimum RTT (RACK's
  starting window; reordering grows with path delay), at most
  `min(250 ms, latency / 8)` (100 ms at the 0.8 s budget), so enough NACK
  rounds fit in the budget.

The latency budget is fixed, so waiting longer before a NACK costs no
playout latency, only retry rounds; the cap and the last call bound that.

**Original or retransmit?** No flag on the wire: the receiver uses the
`tx_counter` of the clear header (§4.3), which the sender assigns at
sealing, one per direction for all links. A retransmit is sealed after
the sender got the NACK, so its counter is above every counter the
receiver had received when it sent that NACK. A copy with a counter below
that mark cannot have been caused by the NACK: the NACK was spurious. This
is Eifel detection (RFC 3522) with the counter in the role of the TCP
timestamp, or QUIC's packet numbers. It is exact for the spurious signal
and authenticated (the counter is the AEAD nonce). A copy above the mark
counts as a retransmit; that is wrong only if the sender sealed an
original after a later seq that had already arrived, and then only a
sample is missed (§4.3). The counters also tell which NACK a retransmit
answers, so repair-time samples need not drop retried seqs (Karn's rule):
a copy sealed after the last NACK answers that one; with two NACKs, a
copy sealed between them answers the first; otherwise no sample.

Considered and not taken: a `RETRANSMIT` bit in the clear-header flags
(the clear header carries only what routing needs; it would show
observers which packets are retransmits) or a flags byte in the encrypted
media header (a layout change for the same information the counter
already gives).

**Receiver: ACK.** Every 100 ms while `DATA` arrives, the receiver sends a
cumulative `ACK`: `next_expected` plus up to 32 SACK ranges of received
seqs. Given-up seqs count as done, so `next_expected` moves past them (as
in SRT). An ACK means "received or given up: do not resend". The first ACK
waits one interval after the first packet.

**Sender: retransmit buffer.** The sender keeps a plaintext copy of every
sent `DATA` packet by `seq`. A packet leaves the buffer when:

- an ACK covers it (`next_expected` or a SACK range);
- it can no longer arrive in time: `now > capture_ts + latency − SRTT/2`
  on the sender clock;
- the buffer is over 16 MiB (oldest first).

On a NACK the sender resends what is still in time. A seq is resent at most
once per SRTT, so duplicate NACKs cause no storm. A seq still waiting in
the resend queue is not queued again, and its SRTT counts from the actual
send (`poll_retransmit`), not the NACK (SWIRL-344). That matches the
receiver, which never repeats a NACK sooner than one repair SRTT (checked
in SWIRL-96; unchanged). Each retransmit is sealed
again and gets a **new `tx_counter`**; it keeps its `seq`. Old ciphertext
is never sent again (that would reuse the nonce, §4.3).

Undecodable video is not resent (SWIRL-182,
`crates/protocol/src/reliability/retransmit/undecodable.rs`). The buffer
keeps a tombstone (seq, feed, frame, type, capture time) for each packet it
dropped un-ACKed (expired or over the cap), and per feed the keyframes
sent. When a NACK asks for a video tombstone *g*, the chain is broken: a
held video packet of frame *f* is skipped while *K(f) ≤ g ≤ f*, with
*K(f)* the newest keyframe sent at or before *f* (sent, not held: an ACKed
keyframe still starts a chain). Audio is always resent; a gone seq without
a tombstone skips nothing. If the break is in the current chain, the
sender asks its encoder for a keyframe (`Sender::take_keyframe_needed`,
once per break; the uplink gates deltas and calls `on_keyframe_request`).
That keyframe goes out when the NACK arrives: 83 ms before the one the
server's own request brings, on a 50 ms RTT harness link. Tombstones are dropped once
captured more than budget + 1 s ago, a break once a later keyframe is
that old. Measured in `crates/protocol/tests/outage.rs` (3 s outage from
11 s at 2 s, clean link): with a 2 s GOP the 1.48 MB of undecodable tail
(115 frames) is no longer resent (38 kB of audio instead); with a 4 s GOP
the picture is back at 16.09 s (16.17 s before; 16.07 s vs 16.82 s at 5 %
loss, where the server's request waits for its 1 s rate limit).

Gone notice (SWIRL-284): after a NACK that names seqs the sender will not
resend, it sends one `CONTROL` `CMD_GONE` (§4.4) on the link the NACK came
in on (NACKs before its next poll share one notice). Those seqs are
skipped undecodable video and tombstones, not seqs held back only by the
once-per-SRTT rule (those still come). A seq an earlier NACK already
queued for resend may still go out once; the receiver takes that late
copy as late-recovered or old, which is harmless. The receiver gives up
the ones still missing at once, as at their deadline (counted in
`given_up`, and in `gone` as the part from the notice). The receiver cannot do this alone: it
cannot tell audio from video in a missing seq. A lost notice heals itself:
the next NACK for those seqs gives another. Same outage run, clean link:
NACK packets after the outage 157 → 2 (774 → 354 at 5 % loss, the rest
ask for real losses); frames lost and decodable output unchanged.

Tail-loss probe: if nothing new was sent for one probe timeout (PTO) and
packets are still un-ACKed, the sender resends the newest one. Otherwise a
lost last packet before a pause would go unnoticed: the receiver only sees
a gap when a later packet arrives. The PTO follows QUIC (RFC 9002 §6.2)
and RACK-TLP (RFC 8985):

- `PTO = SRTT + max(4 × RTTVAR, 1 ms) + ACK interval`, so the RTO plus the
  receiver's maximum ACK delay (100 ms). Without the ACK delay the probe
  fires before the ACK that makes it unnecessary can arrive: with a 1 ms
  RTT the old one-RTO probe (SWIRL-15) resent the newest packet between
  almost every two frames (SWIRL-19 live run: 1245 retransmits in 1628
  datagrams for 4 NACKs).
- Each probe without ACK progress doubles the PTO, capped at the latency
  budget. New `DATA` or an ACK that covers new packets resets it.
- A packet that can no longer make its deadline, or was resent within the
  last SRTT, is not probed.
- While media flows (frames every 10–40 ms) the PTO never expires; probes
  only go out when the stream pauses or stops.

**Sender: pacing** (SWIRL-135, `crates/sender/src/pacer.rs`). The phone
does not send a frame's fragments back to back: a 6 Mbit/s keyframe is
about 150 datagrams of 1200 B, and a burst like that overflows a cellular
modem's queue.

- *Rule:* a token bucket in packets, depth 4, refilled at the current
  speed, top speed 4 packets per ms. Each `DATA` datagram (new or
  retransmit) takes a token. Credit accrues with time but never above the
  depth, also after a late wake-up, so there are never more than **8
  `DATA` datagrams in any 1 ms** (depth + top speed × 1 ms; named
  constants in `PacingConfig`, which can also turn pacing off for
  comparison).
- *Speed:* what waits ÷ 8 ms (drain target), never below 1.5 × the send
  rate measured over the last second, never above the top speed. It is set
  when new work arrives (a frame queued, retransmits queued) and kept while
  that drains, so the backlog drains in a straight line, within 8 ms when
  the top speed allows. A new session's sender starts with a full bucket
  and no history (no slow start).
- *Rate hook:* `Sender::set_pacing_rate(kbps)`. 0 = automatic (above).
  Otherwise the top wire speed in kbit/s, which replaces the 4-per-ms
  ceiling (the floor is clamped to it); every datagram counts as a full
  1200 B, so the real rate stays at or below it. The caller includes its
  headroom. The bitrate controller leaves it at 0 (§4.7: a rate near the
  target would hide the capacity the ingest grows on).
- *Repair back-off* (SWIRL-285): only while the rate is automatic. A
  retransmit NACKed again was lost when it went more than
  `1.5 × RTT + 2 ms` ago and one of its links heard from the ingest since
  then. RTT is the largest SRTT of the links it went on. Then the
  retransmits' top speed `rtx` halves, never below 0.5 × the measured
  rate of originals (`floor_percent − 100`, at least 0.1 ×). At most one
  halving per RTT: only a retransmit sent at least one RTT after the last
  change counts. When no lost retransmit changed it for 1 s, the top speed
  doubles, up to automatic, also while retransmits keep waiting (late
  retransmits behind media in a full queue would otherwise ratchet it to
  the floor). A rate set with `set_pacing_rate` clears it and wins. A link
  slot taken by a new link forgets the old link's retransmits. Only a
  retransmit sent as part of a burst (more than the bucket depth, 4
  packets, waiting) counts as lost, so a lone packet the network keeps
  losing does not slow the repair (SWIRL-319).
  - *Retransmits only* (SWIRL-337): `rtx` is a second bucket (depth 4)
    that only retransmits take from, on top of the shared one; while a
    retransmit waits for its own token, FEC repairs, audio copies and new
    media go. While backed off the shared speed is at most
    `rtx + max(media waiting ÷ 8 ms, 1.5 × originals)`: retransmits add at
    most `rtx` to what media needs alone. With no media backlog the total
    stays at `rtx + 1.5 ×` the stream (2 × at the floor); a media backlog
    (a keyframe) drains as without a repair (SWIRL-319). Media never waits
    for the back-off.
  - Why: before, the back-off capped the shared bucket while retransmits
    waited (SWIRL-319). Retransmits the network keeps eating are NACKed
    again every few ms and queued again before the slow repair sent them,
    so they always waited: new media was held at about 1.5 × its own rate
    behind them, went stale (200 ms at 800 ms latency) and the gate
    dropped the video after it. A CPU stall made it worse: the bucket
    earns at most its depth over a stall. A cap of `rtx + 1.5 ×` the
    stream without the backlog term still starved media after stalls
    (unit test `hopeless_retransmits_never_starve_new_media`: 17 stale
    frames). `srt_output audio_holes` under a 22 % CPU quota: 1 of 6 and
    2 of 7 passed before, 10 of 10 after.
  - SWIRL-285 outage burst, 3 runs each, before → after: 20 Mbit/s,
    100 kB queue: link drops 0–71 → 49–138, lost video/audio 37/34 →
    32–41/23–24, gated deltas 0–29 → 0; 10 Mbit/s, 20 kB queue: drops
    1051–1225 → 1129–1494, lost 57–64/48–58 → 51–56/25–27, gated 13–29
    → 0. Fewer lost frames, somewhat more link drops: media flows during
    the repair.
  - FEC repairs and the 30 ms audio copies (SWIRL-281) are no
    retransmits here: they never count as lost retransmits and never take
    a retransmit token.
- *Classes:* `LINK_HELLO`, `PROBE` and probe replies are never delayed and
  take no token. In the same bucket go, in this order: retransmits (NACK
  and tail probes), then FEC repairs and due audio copies, then new media
  (under the repair back-off a retransmit also needs its own token, see
  above). Retransmits are taken from the reliability `Sender` one at a
  time when a token is free, so one that went stale meanwhile is skipped.
  New media goes frame by frame, in order; a frame that has started always
  finishes.
- *Seal at send time:* a fragment is sealed when it is handed to the
  socket, in `seq` order, so `tx_counter` order is wire order (original
  vs retransmit above), and the retransmit buffer and the tail-loss timer
  see the real send time. A frame gets its `seq`s and its `frame_seq` when
  its first fragment goes, so a frame dropped while waiting leaves no gap.
  `capture_ts` is the caller's.
- *Bounds and drops:* the queue limits stay (512 frames, 8 MB, then
  `DroppedQueueFull`); they count a frame until it starts, the pacer queue
  included, so they still bound memory. A frame that waited longer than
  `min(latency ÷ 4, 500 ms)` since it was handed over is dropped before it
  starts. A video frame takes the waiting video up to the next waiting
  keyframe with it; with no keyframe waiting, delta frames are gated and a
  keyframe is requested, as for the other drops. Audio and config frames go
  one by one.
- *Stats* (appended to the JNI layout, indexes 34–37): `frames_dropped_pacer`,
  `pacer_queue_us` (age of the oldest waiting frame), `pacer_queued_packets`
  and `pacing_rate_kbps`. The bitrate stats of SWIRL-38 follow at 38–41
  (`crates/phone-ffi/README.md`).
- The driver sleeps until the next token in its existing wait (no extra
  thread): the reliability `Sender`'s "retransmits queued, due now" becomes
  the token time, so it never spins on a retransmit that waits for a token.

Measured (`crates/sender/tests/pacing.rs`, `crates/ingest/tests/pacing.rs`,
loopback, about 6 Mbit/s at 30 fps with a 150-datagram keyframe every
second, 20 kB delta frames and audio):

- *Bursts:* at most 7 `DATA` datagrams in any 1 ms paced (43 in 10 ms),
  151 unpaced (the whole keyframe), on the send side and in the ingest's
  packet trace alike (release build; the trace check allows 4 more than
  8, because the trace stamps a datagram when the session task handles
  it). In a debug build sealing alone limits an unpaced burst to about 9
  per ms.
- *Added delay,* frame complete at the receiver (last fragment), paced
  minus unpaced, same stream: median 2.9 ms at the test receiver and
  2.3 ms at the ingest, p95 9–10 ms, keyframes 36 ms (150 datagrams at
  4 per ms). The latency budget is fixed, so this is margin, not playout
  latency.
- *Rate-limited link* (a 10 Mbit/s leaky bucket with a 20 kB queue,
  3 s): 6044 datagrams lost unpaced, 2009 paced, 0 paced with
  `set_pacing_rate(9000)`. The top speed alone (4 per ms ≈ 38 Mbit/s)
  only helps up to the link's queue; under a real link rate the
  bitrate controller's target (the encoder's rate, §4.7) is what avoids
  the loss, not a pacing rate.

**Receiver: jitter buffer.** Fragments go to the reassembler (§4.4).
Complete frames are released per feed in `frame_seq` order at
`capture_ts + offset + latency` on the receiver clock.

- The sender gives frames to the protocol in capture order per feed (a
  muxer-style interleave of audio and video), so `frame_seq` order is
  capture order.
- A frame is never released twice. Releasing a frame gives up every
  earlier frame still missing.
- A frame that completes after its release time is dropped (late).
- An incomplete frame is dropped at its release time (lost).
- After a video drop (or a drop of unknown type in a feed with video) the
  receiver raises `KeyframeNeeded` once per feed. The flag clears when a
  keyframe is released. The ingest sends the request as a `FEEDBACK`
  keyframe request, rate limited per session (SWIRL-144, §5.3 *Keyframe
  requests*).
- Limits against a peer that parks frames (SWIRL-454): a packet whose
  frame would be released more than the current budget + 5 s after it
  arrives is dropped (`too_early_packets`; 5 s leaves room for a session
  that started in a queue, SWIRL-196). The session holds at most
  `max_held_bytes` (96 MiB: 10 s budget + 5 s slack at 50 Mbit/s) of complete frames and
  `max_feeds` feeds (4; plugin 256). A frame over the byte budget is an
  `overflow` (video raises `KeyframeNeeded`); a new feed past the limit is
  dropped (`feed_limit`). The ingest warns while packets are dropped as
  too early (every 10 s at most) and logs `playout_overflow` and
  `playout_feed_limit`. Such packets still feed the playout clock: a
  peer only steers its own session's clock, and skipping them would freeze
  it after a real path change.

**Playout clock.** Like SRT's TSBPD, the offset is the smallest
`arrival − capture_ts` seen: the clock difference plus the fastest one-way
delay. So every packet gets `latency` on top of the fastest path. The clock
sync of §4.8 does not set it; its restart (a peer clock step) only resets
the baseline below.

- During the first second every new minimum is used at once.
- After that the clock follows the minimum over a 10 s window (ten 1 s
  buckets), but moves at most 500 µs per second. This tracks clock drift
  between phone and server (typically below 100 ppm) without jumps in the
  release times. Jitter does not raise the window minimum.
- **Queueing is not drift** (SWIRL-189). A path that queues for longer
  than the window makes every packet of the window late, so its minimum
  rises like a drifting clock; before SWIRL-189 the clock slewed after it
  (+55 ms in a 2 min squeeze, back only ~110 s after it) and warned. Now
  every closed 1 s bucket is checked against a **baseline**: the floor of
  the accepted bucket minima of the last 10 min (`clock_baseline_us`),
  each projected to now with the fitted drift. A bucket more than 25 ms
  (`clock_queue_threshold_us`) above it is queueing: it is not followed
  and not used for the drift. The clock follows the minimum of the
  accepted buckets of the window; with none (queueing for a whole window,
  or a late burst after an outage) it **holds**: it follows the baseline,
  which keeps moving with the drift. When the queue drains the clock is
  where it was. Why this rule: clock drift is slow and steady (at most
  5 ms per 10 s at 500 ppm), queueing rises by tens of ms to seconds; it
  needs nothing the receiver does not have, and on a clear path the
  release times are exactly the old ones (unit test against the old
  follower). The clock sync could not be the reference: its probe replies
  queue on the same uplink, and after 10 s of queueing it trusted those
  samples and took half the queue for clock offset (measured below and
  in §5.3; fixed in SWIRL-195, §4.8, but it still only measures).
- Drift is the Theil–Sen slope (median of the pairwise slopes) of the
  accepted minima of the baseline (merged to at most 64 points), so single
  slow buckets do not move it; 0 until four buckets are accepted, bounded
  to ±1 % (`MAX_DRIFT_PPM`, about twice the worst clock seen, the VM clock
  below; a crystal stays under 100 ppm). Drift above the slew rate is
  followed by the baseline, so it is still reported and the offset still
  moves at the slew limit, as before. In a session that holds up to the
  clock sync's ±1000 ppm (§4.8): beyond it the clock sync restarts again
  and again, each restart drops the baseline, and the drift is logged as
  `out_of_range` (SWIRL-334).
- **A baseline taken inside a queue** (SWIRL-196): a session that starts
  in a queue (the warm-up takes the queued minima, common on cellular), a
  peer clock step during one, or a baseline that ran empty in one. When
  the queue drains the minima fall; before SWIRL-196 the fit over the
  queued and the first clear minima read the fall as drift (unit tests,
  ±2 ms bucket noise: up to −15 000 ppm for 100 ms, −260 000 ppm for 1 s,
  −500 000 ppm for 2 s), the baseline ran away downward, the clear minima
  then lay more than 25 ms above it and counted as queued, and the clock
  held on that drift: a 100 ms start queue put the offset 29 ms (at 0 ppm)
  to 73 ms (+80 ppm) below the fastest path, a clock sync restart in a
  queue 30–67 ms below it. The rules now, all on a **recent floor** (the
  floor of the newest ten accepted minima, back to one window before the
  newest one, projected with the fitted drift when that is within the
  slew limit and *up* at the slew limit when there is no fit yet or one no
  crystal makes):
  - A bucket is queued only when it is more than 25 ms above the baseline
    *and* above the recent floor: queueing raises the minima against the
    ones accepted just before, a wrong drift only moves the line.
  - The baseline restarts from a bucket (`rebases` in
    `PlayoutClock::queueing`) that is more than 25 ms below one of the
    recent accepted minima (those were queued), or above the baseline but
    not above the recent floor (the fit took the line away from the
    minima). The minima before it leave the baseline and the drift fit.
  - While holding, the target is the baseline but never below the recent
    floor: a wrong drift cannot take the offset below the fastest path
    (frames released early, the budget that much smaller); at worst a
    hold on a drift beyond the slew limit, or before a fit exists, rises
    at the slew limit (frames later, slewed out after the hold). Left
    open: a wrong fit *within* the slew limit is still followed in a hold
    (up to (500 + 100) µs/s off for a crystal); the restarts above clear
    the wrong fits seen in the tests before they get there.
  - The extra latency of a queued start (what the warm-up took) is slewed
    out at the slew limit, 500 µs/s, as before SWIRL-189: gone at most
    `queue / (500 ppm − |drift|)` after the drain (1 s: 2000 s ≈ 33 min at
    0 ppm, linear, −30 ms per minute; 29–40 min at ±80 ppm). Why not faster:
    every output follows the release clock. A step down releases up to the
    whole queue at once, as a burst into the SRT sender, and the release
    stamps of the plugin path go back by the step (its presentation clock
    is one offset per connection that follows the arrivals at most
    500 ppm (SWIRL-102), re-anchored only on jumps over 1 s, §11). The SRT output follows the release clock through a correction
    slewed at most 1000 ppm (§5.3) and keeps audio sample-continuous by
    dropping one AAC frame per 21 ms of correction (one every ~43 s at
    500 µs/s): a faster slew gains at most 2× there and doubles those
    drops. While it slews out, `offset_error` is the remaining excess, so
    "clock drift exceeds playout slew limit" is logged while it is above
    100 ms (1 s start queue: the first ~30 min).
  - On a clear path none of this changes a release time (the unit test
    against the old follower is still bit-identical).
  - Measured (`clock/tests.rs`, 250 packets/s, 0–20 ms jitter plus ±2 ms
    on each 1 s minimum, 0 and +80 ppm): start queues of 100 ms, 1 s and
    2 s draining after 5, 30 and 120 s (also draining at 5–200 ms/s),
    a clock sync restart 30 s into a 120 s queue, a 60 s outage that
    resumes into a queue, a hold before the first fit, holds right after a
    slow drain, and six random cellular-like runs of 20 min: fitted drift
    at most 9050 ppm (transient, while a slow drain is read as drift; at
    most 1000 ppm for an abrupt drain) and within 3 ppm of the truth at
    the end; the offset never more than 0.8 ms below the fastest path
    (that much is the window lag at +80 ppm; 4.8 ms right after the 60 s
    outage, where the offset cannot move without packets); within 10 ms
    of a clear-path session by the promised time (1 s at 0 ppm: 1986–2100
    s after the start, 2 s: 3984–4100 s; at +80 ppm 14 % sooner), no
    warning after it. A clock sync restart in a queue lets the clock slew
    toward the queued minima until the drain (+45 ms after 90 s) and back.
- Limits: a path that gets faster, or slower by less than 25 ms, is
  followed at the slew rate, so for a while the effective latency is a bit
  larger or smaller than configured. A path that gets slower by more than
  25 ms (Wi-Fi to LTE, the fast link of a bond gone) is held for up to
  10 min: the budget left for jitter is that much smaller meanwhile; then
  the baseline has no accepted minima left, the next bucket starts a new
  one and the clock slews to it. A queue that builds up slower than about
  25 ms per few seconds is accepted as it goes and drags the clock by a
  few ms (tests: ≤ 1.3 ms for a 10 ms/s ramp). A hold early in a session
  extrapolates a drift fitted over few seconds, but never below the
  recent floor (SWIRL-196, above). A queue longer than the
  budget makes the frames sent in it late either way (the old follower
  saved a few of them by its +55 ms: simulation below). The playout clock
  alone cannot know the absolute end-to-end latency; the clock sync of
  §4.8 measures it (SWIRL-101).
- Fixed in SWIRL-196 (found in SWIRL-195): a session that **starts
  inside a queue** took it into its baseline in the warm-up, and the drift
  fit then read the drain as drift (−20 000 ppm for a 1 s queue), which
  kept frames ~1 s late for ~35 min or, for a 100 ms queue, took the
  offset 185 ms below the fastest path. A baseline taken inside a queue
  (start, clock sync restart, empty baseline) is now restarted when the
  queue drains, and a hold never goes below the recent floor (see the
  SWIRL-196 bullet above). The extra latency of a queued start is slewed
  out at 500 µs/s (1 s: ~33 min); the clock sync (§4.8) shows the true
  latency meanwhile.
- Health (SWIRL-21, `PlayoutClock::health`): the offset error (the target
  the clock follows, the accepted window minimum or the baseline while
  holding, minus the applied offset; negative means frames are released
  that much later than the budget; queueing does not count), the drift in
  ppm and whether the slew limit capped the clock. `PlayoutClock::queueing`
  has the queue it does not follow (raw window minimum − target), whether
  it holds, the time held and the queued buckets. The ingest logs
  `clock_error_ms`, `clock_drift_ppm` (`out_of_range` for a clock beyond
  ±1000 ppm, §4.8), `clock_queue_ms` (the queue it does
  not follow) and `clock_held_s` (total time held, SWIRL-195) in
  `session stats`
  and warns "clock drift exceeds playout slew limit" when the error passes
  100 ms (at most once a minute, plus one line below 50 ms). Since
  SWIRL-189 the warning means drift (or a step the clock could not
  follow), not a congested link. Found on the test PC (SWIRL-21): the
  WSL2/Docker Desktop VM clock on clocksource `tsc` ran ~0.56 % (~5600 ppm)
  slow against the phone, and WSL's time sync stepped the wall clock by
  ~170 ms every ~30 s. The monotonic clock is not stepped, so the playout
  latency grew steadily (OBS: 3.4 s to 5.7 s in 400 s) with lost=0 and
  late=0, and OBS stalled 70–170 ms every ~20 s. Switching to
  `hyperv_clocksource_tsc_page` plus chrony on the Hyper-V PTP clock fixed
  it (+19 ppm); see the server clock requirement in §5.3 and the local
  steps in §16.
- Measured (SWIRL-189). Unit tests (`clock/tests.rs`, 1 packet per ms,
  0–20 ms jitter): +2 s for 120 s leaves the offset within 30 µs, health error
  ≤ 34 µs, no warning (old: +55 ms, error ~2 s, warned); +500, +80 and
  −300 ppm give the old offsets exactly; ±300 and +80 ppm with the squeeze
  stay within the drift lag (≤ 3 ms). Simulation (`tests/sim.rs`
  `uplink_queue_does_not_move_the_playout_offset`, 2 s budget, 1 Mbit/s
  30 fps, queue on the uplink for 120 s), capture → release median:

  | Queue | Frames during | Right after (20 s) | Latency during / after, new | Old |
  |---|---|---|---|---|
  | 1.5 s, no loss | all released | all | 2005 / 2005 ms | 2032 / 2057 ms, back after ~110 s |
  | 1.5 s, 1 % loss | 178 of 9225 lost (a repair takes a second trip through the queue) | 1 lost | 2005 / 2005 ms | same losses, +26 / +51 ms |
  | 2.5 s, no loss | all lost (later than the budget) | 40 of 1537 lost | – / 2005 ms | 35 lost right after, +53 ms |

  Real sockets (`crates/ingest/tests/playout_clock_squeeze.rs`, ignored,
  ~50 s): the adaptive fake phone through the throttle at 400 kbit/s for
  25 s (below the bitrate floor, so a standing 1 s queue), 2 s budget:
  `clock_error_ms` 0.0 throughout (old: ~950), no warning,
  `capture_latency_ms` 2016 before and after (old: +8 ms after, decaying).

**RTT.** Each end sends a `PROBE` every 250 ms. The other end replies with
the same `probe_id`, `echo_ts` = the request's `send_ts`, and its own clock
in `send_ts`. A reply with an unknown or forgotten id (at most 16
outstanding) or a wrong `echo_ts` is ignored. RTT samples are smoothed per
RFC 6298 (SRTT, RTTVAR, RTO), without TCP's 1 s RTO floor. The replies
also feed the clock sync (§4.8). On plugin connections the heartbeat
`PROBE` replies feed the plugin's clock estimate too, so it syncs after 4
heartbeats without media.

**Tests.** `crates/protocol/tests/sim.rs` runs the full path (fragment,
seal, fake link, open, receiver, and ACK/NACK/PROBE back) on a simulated
clock with a seeded PRNG. With 5 % loss each way, ±20 ms jitter, 50 ms RTT
and a 2 s budget, 60 s of 6 Mbit/s video and AAC audio arrive complete, in
order, once, each at its release time. Further scenarios: a 300 ms outage,
a 0.8 s budget, 20 % loss, heavy reordering, duplicates, clock drift. The
sim phone sends `LINK_HELLO` before its first frame and resends it until
the first ACK. SWIRL-95 adds: duplicate overhead at 5 % loss on a 1 ms and
a 50 ms RTT link (at most 1.5 retransmits per lost `DATA` packet; measured
1.00 and 1.04, since SWIRL-96 1.00 and 1.02), clean 1 ms and 50 ms links for 60 s (no retransmits), and
the first 80 `DATA` packets lost (the whole first keyframe; delivered, also
when the first `LINK_HELLO` is lost too).

SWIRL-96 bounds reordering: at most 1.2 retransmits per lost `DATA` packet
and every frame delivered, over five seeds each, with independent ±20 ms
per-packet jitter, with 10 % duplicates and 10 % of packets held back
80 ms (plus 10 % duplicate sends), and over **two paths**. In the two-path
model the phone alternates original `DATA` between a 20 ms and an 80 ms
one-way path (±5 ms each, 5 % loss each way); retransmits, `LINK_HELLO`
and probes go on the fast path, and the server answers on the fast path,
as a bonding scheduler would plausibly do (§4.6). The harness knows which
transmissions the links dropped and classifies every retransmit as
needed, spurious (the original was delivered) or redundant (an earlier
retransmit was delivered). Results (retransmits per lost `DATA` packet;
before = the fixed 10 ms delay and 1.5 × SRTT retry):

| Scenario | Seeds | Before | After | Spurious retransmits before → after | Final reorder window |
|---|---|---|---|---|---|
| Independent jitter | 5 | 6.73–7.04 | 1.00–1.04 | 35 091 → 78 | 49 ms |
| Dup + reorder | 5 | 2.03–2.11 | 0.86–0.89 | 5 721 → 40 | 100 ms |
| Two paths 20/80 ms | 5 | 6.44–6.94 | 1.06–1.08 | 33 149 → 213 | 86–87 ms |
| Strict (5 %, ±20 ms, 2 s) | 1 | 1.04 | 1.02 | 0 → 1 (tail probe) | 10 ms |
| 0.8 s budget | 1 | 1.05 | 1.02 | 0 → 0 | 10 ms |
| 20 % loss | 1 | 1.04 | 1.02 | 0 → 0 | 10 ms |
| 300 ms outage | 1 | 1.04 | 1.02 | 0 → 0 | 10 ms |
| Overhead 1 ms / 50 ms | 1 + 1 | 1.00 / 1.04 | 1.00 / 1.02 | 0 → 0 | 10 ms |

Delivery is unchanged in every scenario (100 %; `no-hello` 99.63 % by
design). Redundant retransmits on in-order links drop by about two
thirds (strict 109 → 38). The trade: a real loss is repaired a little
later. The first NACK waits the measured reordering (two paths: mean
recovery 80 → 155 ms; in-order links: unchanged 10 ms window), and retries
wait until the retransmit is overdue (strict: 96 → 98 ms mean, five seeds
98.8 → 101.3 ms). With a fixed budget only missed deadlines matter: in a
stress run outside the suite (0.8 s budget, 20 % loss, ten seeds) 2
frames were lost against 6 before; a plain `RTO + window` retry lost 20
in three seeds, which is why the retry follows the repair RTO and spreads
out near the deadline.

