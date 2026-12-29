### 4.6 Bonding scheduler

- Per-link estimation: RTT, loss, jitter, in flight, delivered rate, queue
  (SWIRL-36, built: "Per-link estimation" below).
- Bandwidth estimation: **queue delay per link, anchored on the measured
  receive rate**; loss counts only together with a queue (SWIRL-44, §4.7).
  With several links the queue and loss are judged per link (SWIRL-202,
  SWIRL-36, §4.7 "Two paths"); the anchor is still the session's.
- Hybrid strategy: audio and keyframes duplicated across the two best
  links; other packets spread by what each link can take; weak links get
  only low-priority data. Built as the automatic split (SWIRL-37, below),
  the default with two or more links.
- **Stage 1: failover (SWIRL-201, built; `crates/sender/src/links.rs`).** The
  `Scheduler` seam routes every `DATA` packet to a set of links, each with
  its own sealed copy and `tx_counter`; the first policy is `Failover`:
  - Video originals (key and delta) go on **one link, the best alive one**:
    lowest smoothed RTT raised by its loss (`srtt × (1 + 4 × loss)`, loss
    capped at 25 %). Hysteresis: the video stays until another link is
    better by 20 % of its cost and at least 10 ms, and moves at most once
    per 2 s; when its link is no longer alive it moves at once. These are
    untuned starting values.
  - Audio, config and **all retransmits** go on every alive link.
  - **Keyframes are not duplicated in stage 1**, a deliberate difference
    from the hybrid strategy above, to save mobile data.
  - Splitting video by capacity is stage 2: the automatic split
    (SWIRL-37, below), now the default with two or more links. `Failover`
    stays as a policy (`Uplink::set_scheduler`) and inside the automatic
    split (one link; `primary()`).
- **Manual link shares (SWIRL-212, built; `Shares` in
  `crates/sender/src/links.rs`).** Step 1 of 3 towards the capacity split:
  (1) manual shares, (2) a per-link capacity estimate (SWIRL-36),
  (3) SWIRL-37's automatic split, which will use the share as a weight on
  that estimate. Off by default: a session that never sets shares runs
  the automatic split (SWIRL-37; before it, `Failover`).
  - The user sets a share 0..100 per `link_id` (only the ratio counts;
    90/10 = 9/1). `Sender::set_link_shares(&[(link_id, share)])` from any
    thread (an event to the sender thread, like `add_link`; applies to the
    next packets, about 10 ms in the driver test); empty = back to the
    automatic split (SWIRL-37). JNI `nativeSetLinkShares`; the app's `LinkManager` keeps
    the wanted shares and gives them to every sender.
  - Video originals (key and delta) go on **exactly one link each**, split
    by smooth weighted round robin over the *eligible* links (alive, with
    a share above 0): deterministic, exact per `sum of shares` packets, within one
    packet of the ratio at any point. Counted per packet, not per byte:
    video fragments are full datagrams except each frame's last one.
  - A link that dies gets no video and its share goes to the other
    eligible links at once; when the eligible set changes all credits
    restart at 0, so a link that comes back gets its share without a
    catch-up burst.
  - Share 0 or no share for the id: no video (standby). No eligible link:
    the `Failover` rule decides the video.
  - Audio, config and all retransmits: every alive link, as in stage 1.
  - `primary()` (where the session's probes go): the eligible link with
    the largest share; equal largest shares are decided by the `Failover`
    rule and its hysteresis, so it does not flap.
  - Shares are kept by `link_id`: a link added later gets its id's share.
  - No wire change, no ingest change; the per-link stats
    (`video_share_permille`, the frame trace's `links`) report what was
    sent. Debug only in the app: a switch and a slider per link kind on
    the stream test screen.
  - Known effects of video on two paths: a frame completes only when its
    slowest fragment arrives, so the video waits for the slower link; the
    receiver's reorder window (SWIRL-96, capped at latency / 8) absorbs
    the delay difference, a larger one costs spurious NACKs. The bitrate
    control reads the largest queue of the links that carry video
    (§4.7), so a link with too large a share for its capacity cuts the
    whole stream; the manual split does not follow capacity.
  - Measured on the S24 (2026-11-26, Wi-Fi RTT 6 ms + LTE RTT 55 ms,
    6 Mbit/s, 2 s budget): 90/10 held 6000 kbit/s; 50/50 and 10/90 fell to
    500–1100 kbit/s within about 20 s with no frame lost. Cause: the
    bitrate control read the slow link's reordering as loss (§4.7 "Two
    paths"), fixed in SWIRL-36. Confirmed on the S24 on 2026-11-27
    (15 min, Wi-Fi + LTE): 38 cuts, 35 on a real LTE queue of 200–900 ms
    and 3 on loss, none from reordering; 0 frames lost or late; 90/10
    held 6000 kbit/s; at 50/50 and 10/90 the target returned to 6000
    between queue cuts, one 80 s stretch at 50/50 fell to the 500 floor
    while the LTE queue reached 918 ms.
  - A link with too large a share for its capacity is only seen until its
    queue passes the reorder window (simulation: LTE at 1.2 Mbit/s with
    30 % of the video, 500 ms drop-tail queue: two cuts, 6000 → 3475 kbit/s
    within 0.5 s). After that its originals arrive after their
    retransmits, which go on every alive link and come over the fast one
    first, so as duplicates; the queue rule does not count a link whose
    video only arrives as duplicates, and the control grows back to the
    ceiling while that link loses 60–94 % of what it carries (the stream
    itself survives on the retransmits: no frame lost). Counting those
    late originals was tried in SWIRL-36 and dropped: after a failover the
    moved-off link delivers its backlog the same way, and the cut it made
    (to 506 kbit/s, 10.5 s to recover, in the SWIRL-208 two-link stall
    run) is worse. Also, every retransmit goes on the overloaded link too,
    so its queue does not drain on its own; when the late originals were
    counted the control cut to the floor. A split that follows capacity
    and retransmits routed by what is in flight per link: the automatic
    split below.
- **VPN on the phone (SWIRL-210).** Each link binds its socket to one
  network with `android_setsocknetwork`. When a VPN covers the app and the
  VPN app did not call `allowBypass()`, Android refuses that bind with
  EPERM; no API gets around it. A lockdown VPN ("Block connections without
  VPN") makes every VPN non-bypassable. Then the first link falls back to
  one unbound socket through the VPN (the stream keeps running), and every
  other link's add returns `ADD_VPN_BLOCKED` (7, only for real EPERM).
  Detection: that add result, plus a probe (`Network.bindSocket` on a
  throw-away socket, EPERM = blocked) of every link's network on each VPN
  network event (appears, changes, goes away), again 2 s later (netd can
  lag the callback) and every 15 s while something is blocked. The probe
  also finds a VPN that starts mid-stream. While blocked, no full link add
  is tried until the probe passes. `LinkManager.vpnBlocked` is set (with
  two or more networks), and the live screen says "VPN blocks bonding" (a
  lost link or session recovery wins over it). When the probe passes
  again, every link is rebound to its own network (the first one may have
  fallen back to unbound) and the missing ones are added, so bonding comes
  back by itself. The fix for the streamer: exclude the app in the VPN app
  (split tunnelling; Tailscale Android 1.104: avatar → Settings → App split
  tunneling, tick the app), or turn the VPN off.
  Confirmed on the S24 (2026-11-30, Tailscale 1.104.7): the bind gets EPERM;
  the note shows with the VPN on at start and when it comes up mid-stream;
  excluding the app or turning the VPN off rebinds both links without a
  restart. Lockdown ("Block connections without VPN") not run: Tailscale is
  already non-bypassable, so it adds nothing here.
  A VPN that does allow bypass (the VPN app called `allowBypass()`, not
  in lockdown) does not cover the media (SWIRL-511):
  the per-network sockets go around it, so the ingest sees the phone's
  real Wi-Fi and cellular addresses, while the app's HTTPS calls (API,
  login) still go through the VPN. A streamer who needs the addresses hidden must use a VPN
  that blocks bypass, and then gets one link only (above).
- **Link liveness on the phone.** With two or more links only a round trip
  over the link proves it working: a reply to a probe sent on it, within
  300 ms for the link to count as alive. Each link gets its own probes
  every 100 ms from the moment the session has a second link; the
  session's own probes go on the primary link. The ingest's own packets
  (probe requests, `ACK`, `NACK`, `FEEDBACK`) do not count: they may answer
  another link's traffic. A link just added is not alive until its first
  round trip. A single link behaves as before: any authentic datagram
  counts. No wire change.
- **A link that takes nothing (SW-843).** One thread sends for every link
  and never waits for a socket (`MSG_DONTWAIT`). When a link's send buffer
  is full (a Wi-Fi going out of range), the link is *blocked*: the refused
  `DATA` is sealed again and goes first on another link, without waiting
  for a `NACK`, and the scheduler treats the link as dead. Every 10 ms the
  phone asks the kernel whether the socket takes datagrams again (it does
  once half of the buffer is free); then the link is used as before. Probes
  are still tried on it, so a link that stays blocked fails its round trips
  and is dead after the link timeout. When every link that could carry
  `DATA` is blocked, it waits in the pacer queue and gets old there by the
  usual rule. Refused datagrams count in `send_errors`.
- **Per-link loss** is counted on the phone: the share of the originals
  sent on that link alone that were NACKed (SWIRL-36; see below).
- **Per-link estimation (SWIRL-36, built).** Step 2 of 3 (after the
  manual shares, before SWIRL-37's split): measured continuously on both
  sides and exposed; the automatic split (SWIRL-37, below) decides on
  it. No wire change. Lags are
  to halfway after a step, in the two-link simulation
  (`crates/ingest/tests/links_sim.rs`, real `Uplink`, `Receiver` and
  bitrate control; Wi-Fi 3 ms and LTE 35 ms one way, the LTE link's
  share, delay, jitter, loss and rate changed one after the other).
  - **Phone** (`crates/sender`): per link in `LinkView` (what a
    `Scheduler` reads) and `LinkStats` (JNI `nativeLinkStats` /
    `onLinkStats` L21–L25, `crates/phone-ffi/README.md`; the app's link
    line on the Stream test screen: `wifi alive*, rtt 12.3±1.5 ms, flight
    31/36 KiB, 2768 kbit/s, loss 0.0%, video 50%`).

    | Value | What it is | Window | Lag |
    |---|---|---|---|
    | `srtt_us`, `rttvar_us` | RFC 6298 smoothed RTT and its variation, from the link's own probes (every 100 ms with two links) | gains 1/8, 1/4 | srtt 500 ms (+40 ms one way), rttvar 120 ms (jitter 5 → 25 ms) |
    | `loss_permille` | NACKed share (first NACK) of the originals sent on this link **alone**. A packet copied on several links (audio, config) is only NACKed when every copy is lost, so it says nothing about one link; before SWIRL-36 those copies counted and diluted a video link's loss (5 % read as 4 % with 30 % of the video) | counts halved every second | 1.3 s (5 % loss): the `NACK` comes after the reorder window (up to 250 ms) and half a round trip, then the halving |
    | `inflight_packets`, `inflight_bytes` | originals sent on the link (a copy counts on each link it went on) that no `ACK` covered yet and are not given up (older than the latency budget since sent) | now | 10–40 ms |
    | `delivered_kbps` | datagram bytes of the link's originals that an `ACK` covered (`crates/sender/src/flight.rs`). An `ACK` does not say how a seq arrived: an original lost on the link and repaired by a retransmit counts, so with loss it reads high by about the loss share; one given up by age does not; a late original (NACKed while queued) counts when it arrives. An `ACK` carries at most 32 runs, the oldest first, so with many holes newer arrivals count only later | 500 ms of `ACK` arrivals (one every 100 ms) | 260 ms (rate 20 → 1.2 Mbit/s) |
    | `ingest_rtt_us`, `ingest_recv_kbps`, `ingest_loss_permyriad`, `ingest_age_us` | the ingest's entry for the link in its last `FEEDBACK` (unchanged; loss is the session's) and its age | ingest: probe RTT, 500 ms receive rate | receive rate 350 ms; the ingest's probe RTT 890 ms (RFC 6298 at its probe rate) |
    | `video_share_permille` | share of the session's video originals sent on the link | whole session (unchanged) | slow by design |

    The ingest's receive rate per link is exact (bytes that arrived on
    that link) and is the better rate for a capacity estimate; the
    `ACK`-based one is the phone's own view.
  - **Ingest** (`crates/ingest`, `bitrate::LinkEstimate`, in the `session
    stats` line's `link_detail`, §5.3):

    | Value | What it is | Window | Lag |
    |---|---|---|---|
    | `q_ms` | the link's queue delay now: minimum of `arrival − capture_ts` over the queue window above the link's own 30 s minimum, without the keyframe and stall corrections | 100 ms | 140 ms (+40 ms), 360 ms (rate drop) |
    | `jit_ms` | interarrival jitter, RFC 3550 §6.4.1 (`J += (\|D\| − J) / 16`) from the first packet of each frame on the link | gain 1/16 | 130 ms |
    | `kbps` | `DATA` datagram bytes on the link (as before) | 500 ms | 350 ms |
    | `vid_permille` | share of the session's video first sends (originals, also those that arrive after their retransmit) on the link | 1 s | 410 ms |
    | `loss_permyriad` | lost first sends attributed to the link, of those it carried. Attributable only while one link carries the video: with one link the session's loss; with several, a lost seq counts on the only link that delivered video in the 200 ms before it was judged lost (another link's copies are never lost while one arrives). `-` while the video is split over several links (`seq` is per session) or for a link without video | 1 s | 1.0 s |

  - **Not measurable without a wire change:** the ingest's loss per link
    while the video is split. The smallest change that would do it: a
    per-link first-send counter in the clear header's `flags` byte (v1
    defines no bits, writes 0, ignores them on decode, and authenticates
    the byte as AAD): bit 7 "counter present", bits 0–6 the link's count
    of first sends modulo 128. A gap in a link's counter is that link's
    loss (a link delivers in order; the reorder window covers the rest).
    An older ingest ignores the byte; a newer ingest reads 0 from an older
    phone as "no counter" and falls back to today's rule. Both directions
    stay compatible, but every datagram's AAD changes meaning, so it is
    left for a decision (SWIRL-37 needs per-link loss on the phone, which
    is there).
- **Automatic split (SWIRL-37, built; `Auto` in
  `crates/sender/src/links.rs`).** Step 3 of 3, the default with two or
  more links; a single link behaves exactly as before (`Auto` hands
  everything to `Failover`). It replaces the fixed split, which did not
  follow capacity: on the S24 (2026-11-27, Wi-Fi RTT 6–10 ms + LTE RTT
  40–180 ms, 6 Mbit/s, manual shares) 35 of 38 cuts came from a real LTE
  queue of 200–900 ms while Wi-Fi had room. The idea is the well-known
  in-flight window of link aggregation, designed here from that
  description (no other implementation was read).
  - **Allowance per link**: the bytes that may be in flight on it
    (`LinkView::inflight_bytes`, originals not yet ACKed). It starts at
    64 KiB, is never below 8 datagrams (9.6 KB) and never above what the
    link delivered in 500 ms (`delivered_kbps`; at least 64 KiB), so a
    link cannot keep an allowance it never proved.
  - **Grows** while the link is calm: by an eighth (at least 2
    datagrams) at most every 50 ms while it uses three quarters of it,
    and by what had to go beyond it while it was full (demand above the
    calm links' allowances), at most half of it per 10 ms update. Only
    while its queue is below half the threshold below (hysteresis).
  - **Halves** on a congestion signal, at most once per its baseline RTT
    (at least 50 ms apart): its RTT now (the latest probe sample, or
    longer when a probe sent after the last answered one has waited
    longer; with two links each link is probed every 100 ms) above its own
    baseline (lowest sample of the last 5–10 s) by more than the larger
    of 30 ms and half the baseline; its RTT now more than 150 ms above the
    best alive link's baseline (its video would arrive after the reorder
    window; "too slow"); or new NACKs of originals sent on it alone while
    its recent loss is 1 % or more (sparse random loss does not count).
    A link is **congested** from the first signal until 500 ms without
    one.
  - **Video originals** (key and delta) go on one link each, the first of:
    a calm link with free room (allowance − in flight; the most room); a
    calm link with in flight below twice its allowance (the lowest in
    flight / allowance; this is the growth by demand above); a congested
    link that is not too slow, with free room; any link not too slow,
    then any (the lowest in flight / allowance). Ties: the lower slot.
    The rule never holds a packet back: when every link is full the
    packet still goes out, and the ingest's bitrate control sees the
    queue.
  - **Keyframes** also get a copy on the best other link (lowest
    `Failover` cost, `srtt × (1 + 4 × loss)`) among the calm links that
    may take video and have free room; a fragment gets no copy when none
    has room, so a congested link never queues a copy.
    - **Only when NACK rounds are short** (SWIRL-282, built in
      SWIRL-283, `Auto::update_key_gate`): the copy
      is made only while fewer than 4 NACK rounds fit the budget, the
      rounds half of the FEC rule (§4.5), with the highest alive-link
      RTT and the reorder window cap min(250 ms, latency / 8). On at
      once, off after 5 s below. The phone decides, no wire change: the
      copies are for link drops, which the FEC loss condition leaves
      out. Why: in fec-sim E4 (research note `swirl-45-fec-scheme`)
      at the 2 s budget the copies (about 9 % of the video) lost no
      fewer frames than none (0 either way); at 0.8 s with one-way
      150/200 ms and a 1 s link drop they cut lost frames 61 → 23/min.
      The free-room rule barely lowers that cost on a calm pair. Audio
      and config copies stay always on (about 2 %, they keep audio
      across a failover).
  - **Audio, config, audio config**: copies on the two best alive links
    that may carry data (calm before congested, then the `Failover` cost).
    The share limit does not apply to them: they are small (about
    130 kbit/s) and keep audio across a failover. A standby link (limit 0)
    gets none: its copy goes to the next best
    link, or there is only one copy.
  - **Retransmits**: one copy, on the best link at that moment (the video
    rule without the limit's share check, links with a limit above 0),
    not on every alive link, so an overloaded link's queue can drain. The
    failover and stall simulations lose no frame with a single copy
    (`links_sim.rs` (c), `stall.rs`, the sender's `killing_either_link`
    test), so it stays one.
  - `primary()` (where the session's probes go): the `Failover` choice
    with its hysteresis among the alive links with a limit above 0.
  - **Measured in the simulation** (`links_sim.rs`, two links, 6 Mbit/s;
    LTE degrades at 20 s and recovers at 45 s, Wi-Fi 20 Mbit/s): with LTE
    the faster link (it carries 96 % of the video before), its rate down
    to 1.2 Mbit/s (500 ms drop-tail queue): the video is off LTE (below
    5 %) 300 ms after the change, 2 cuts (lowest 4262 kbit/s), back at the
    ceiling after 2.4 s; delay to 300 ms: 1 cut (5804), 0.8 s; 10 % loss:
    no cut; all three: 1 cut (5774), 0.9 s. No frame lost or late, no
    freeze (longest picture gap 33 ms) in any run. With Wi-Fi the faster
    link (LTE carries about 4 %, keyframe copies): no cut at all. Before,
    with manual shares 50/50: 3 cuts to 1271–2173 kbit/s for the rate
    drop and 6–16 cuts to the 500 floor for the delay, 35–42 s below the
    ceiling; with `Failover` (LTE main): the rate drop cut to the floor
    and stayed below the ceiling for 31.6 s. A link lost completely (each
    one): no cut, no frame lost.
  - **What it does not do.** A link that recovers gets video back only as
    the others fill (the room rule keeps the video where it has room), not
    by capacity: with both links good the faster one carries nearly all of
    it (LTE 0.2–4 % in the simulation, mostly keyframe copies). All the
    values above are untuned starting values from the simulation, not
    from phone runs.
- **Per-link limit (SWIRL-37, a normal setting).** The user sets a maximum
  share 0..100 per `link_id` of the video bytes (originals and keyframe
  copies, over the last second): 100 = no limit (the default), 0 = no
  data at all (standby: no video, no keyframe, audio or config copies,
  no retransmits; keep-alives, probes and control still go on it so it
  stays measured). With `UseFully` and the limits lifted (below), a 0 %
  link carries everything like any limited link; with `KeepLimit` and
  only 0 % links alive, they carry the floor. Use case: two SIMs, one with a data cap. Below its limit the
  automatic split works as normal; at it, the link takes no video
  originals (one more datagram must keep its share within the limit) and
  no keyframe copies. `Sender::set_link_limits(&[(link_id, max %)],
  when_alone)` from any thread (an event to the sender thread, like
  `set_link_shares`; limits go by id, also for links added later; kept
  while manual shares are on). JNI `nativeSetLinkLimits`; the app's
  `LinkManager.setLimits` keeps them and gives them to every sender; they
  are saved on the phone by transport (Wi-Fi, cellular, Ethernet) with the
  `WhenAlone` choice and loaded at app start (`LinkLimitsPrefs`);
  `FakePhoneConfig::link_limits` for tests and the rig.
  - **When the other links are gone** (one setting for the session,
    `WhenAlone`): the limits of the alive links add up to less than
    100 %, or (`UseFully` only) the alive unlimited links have all been
    congested for 1 s without a calm moment ("cannot carry the stream"):
    - `UseFully` (default): the limits are lifted; the limited links may
      carry everything. They apply again once that is over.
    - `KeepLimit`: the limits stay hard. The sender caps the encoder to
      that sum × the session's maximum bitrate (`Scheduler::
      rate_cap_permille`, `BitrateControl::set_cap` in the driver's tick;
      the floor still applies, so a 0 % link alone carries the floor
      bitrate rather than black out). Each limited link keeps its part of
      the sum. The ingest's targets stay clamped below the cap; when the
      cap is lifted the ingest's last target (or, with none yet, the
      bitrate before the cap) is applied at once. The stats' bitrate
      source is 3 ("link limit") while the cap holds the bitrate down.
  - **Stats**: each link's `limit_percent` and `limit_state` (`LinkStats`,
    JNI L26/L27): free, held (the limit kept video off it within the last
    second while it had more room than the link chosen), over (limits
    lifted) or capped (`KeepLimit`'s cap). The app's link line adds
    `, max 10% held` / `over` / `capped`.
  - Measured in the simulation: LTE limited to 10 % while it is the
    faster link: 3.9 % of the video (the room rule prefers Wi-Fi anyway);
    with Wi-Fi at 4 Mbit/s (it cannot carry the stream) `KeepLimit` holds
    LTE at 9.9 % and the ingest's control cuts to what fits (mean
    3502 kbit/s), `UseFully` lifts it (15 % on LTE). Wi-Fi dead from 20 s
    to 40 s: `UseFully` carries everything on LTE at 6000 kbit/s, no frame
    lost; `KeepLimit` caps the encoder to 600 kbit/s, no frame lost; with
    Wi-Fi back both are at 6000 kbit/s and LTE at about 4 % again.
- Links can be added and removed at any time without affecting the session.
- Seal an original `DATA` packet when it is scheduled, in `seq` order, so
  its `tx_counter` keeps telling it apart from a retransmit (§4.3, §4.5).
  Reordering between links is absorbed by the receiver's adaptive reorder
  window (SWIRL-96). The phone's sender already works this way: it seals
  each `DATA` fragment when the pacer hands it to the socket (SWIRL-135,
  §4.5 "Sender: pacing").

