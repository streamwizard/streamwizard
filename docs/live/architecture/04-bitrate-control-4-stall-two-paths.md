#### 4.7 continued: uplink stall and two paths

**Uplink stall on one link (SWIRL-208 spike, 2026-11-26): no change.** In
a field test (2026-11-26) one
cellular link delivered nothing for 1.6 s and then trickled for 2.5 s; at
a 2 s budget that cost a 4.2 s picture gap and a 3.8 s audio gap. The
question was whether the trickle could carry fresh audio and a small
keyframe instead of stale backlog. Answer from a deterministic simulation
(`crates/ingest/tests/stall.rs`: the real `sender::Uplink`,
`protocol::Receiver` and production controller on a simulated clock; 6
Mbit/s, 2 s budget, 20 ms one way; its module docs list the
simplifications): not reliably, so the single-link sender stays as it is.

Candidates (test switches in `sender::StallConfig`, all off by default and
not reachable from the app): **B** the phone enters a stall state after N ms
without `ACK` progress (audio only, waiting video dropped, video
retransmits skipped, keyframe on resume); **C** the same from an ingest
report "no `DATA` for N ms" (modelled out of band, no wire change made);
**D** a longer age limit for audio and audio before waiting video; **E** no
new original while the link's un-ACKed bytes exceed N ms of the bitrate
(`a`: audio exempt, `s`: audio exempt only in the stall state).

| One link, downlink up; audio gap / picture gap | trickle 1.2 Mbit/s, 2.5 s | trickle 0.6 Mbit/s, 3.5 s | trickle 0.3 Mbit/s, 3.5 s |
|---|---|---|---|
| A (today) | 2.54 s / 2.97 s, 198 frames lost | 3.37 s / 5.00 s | 3.41 s / 5.03 s |
| B200 | 1.17 s / 2.97 s | 3.24 s / 5.00 s | 3.29 s / 5.03 s |
| C300 | 1.56 s / 2.97 s | | |
| D (any limit) | as A | | |
| E150 | 1.51 s / 1.67 s | 1.56 s / 3.70 s | 3.24 s / 3.73 s |
| E250 | 1.66 s / 3.80 s | 3.33 s / 3.83 s | |
| B300+E250s | 1.17 s / 2.10 s | 3.58 s / 4.57 s | |
| B300+E400s | 1.81 s / 2.10 s | 3.09 s / 3.53 s | |

- **The gain depends on the trickle.** At 1.2 Mbit/s the best
  safe combination (B300+E250s) halves the audio gap and takes 0.9 s off
  the picture gap. At 0.6 Mbit/s and below, which is what the field test's
  trickle was (0.1 to 1 Mbit/s), the audio gap is as today or worse, except
  with the tightest cap (E150 at 0.6 Mbit/s), which is not safe (below);
  only the picture gap improves, by 0.4 to 1.5 s with a cap (E).
- **Why.** What the phone sent before it can know of the stall goes
  through the trickle first. Knowing takes the `ACK` interval (100 ms)
  plus the round trip plus a margin, and the margin must cover the
  harmless 100 to 300 ms delivery gaps of a cell change: B200, C200 and
  C300 already drop 3 to 9 video frames on such a gap, B300 does not.
  300 ms of 6 Mbit/s is 225 kB: 1.5 s of a 1.2 Mbit/s trickle, 3 s at
  0.6 Mbit/s. Fresh audio waits behind that whatever the phone does next.
- **A fixed in-flight cap is not safe.** At 100 ms one way (200 ms round
  trip) E250 holds video on a clean link: 214 frames dropped as stale and
  the target cut to 1160 kbit/s; B300+E150s falls to the 500 kbit/s floor
  and does not return to 6000 within 60 s. E400 and B300 are clean there. A cap would have to follow the measured round trip.
- **Audio priority reorders the feed.** Audio that overtakes video (D, E
  with `a`) gets a lower `frame_seq` than older video, and the ingest then
  releases video up to 440 ms late around the stall (68 ms on a clean
  link).
- **C** is blind when the downlink is dead too (it equals A), and is only
  about 50 ms faster than B otherwise. No `FEEDBACK` change is needed.
- **Blocking send** (the field test's 2.25 s sender pause, SWIRL-207, modelled
  as a variant): today's result barely changes (2.39 s / 2.90 s). B or C
  alone get worse with it (B300: 3.41 s / 3.93 s); candidates with E do
  not change, because they never fill the path.
- **Two links:** with a healthy second link the failover (§4.6) already
  carries the stall with nothing lost (gaps 21 ms audio, 33 ms picture, no
  bitrate cut), for every candidate. That is the fix for this stall.
- The existing outage tests and bitrate tests are unchanged and pass with
  the switches off.

Not measured: a real encoder, random loss, a stall in the field (where the
backlog sits, socket buffer or modem, decides how much of this applies).
Possible later work, not planned: an in-flight cap that follows the round
trip, and a smaller keyframe after a stall (the ingest holds the target
through the outage, so the keyframe after it is sized for 6 Mbit/s).

**Two paths (SWIRL-36, 2026-11-26).** With the video split over links of
different delay (manual shares, SWIRL-212) the S24 run held 6000 kbit/s at
90/10 but fell to 500–1100 kbit/s within about 20 s at 50/50 and 10/90,
with no frame lost; of 44 cuts in its bitrate trace almost all were the
loss guard's (loss over 15 % with `q` at 25–35 ms, just over `q_lo`).

- **Cause** (`Estimator::on_data_link`, the loss buckets): a seq the
  newest one passed counted as missing at first sight in the current
  100 ms bucket, and a reordered original took one back from the bucket
  it *arrived* in, saturating at 0. The slow link's packets come after
  later seqs from the fast one, in bursts (grants); a burst at a bucket
  start found too few missing to take back, so 10–20 % phantom loss
  stood (recomputed from the recording with the link of each packet: a
  third of the take-backs were lost to the saturation). The slow link's
  normal delay above its own 30 s minimum (25–35 ms on LTE under load)
  was enough "queue" for the guard. Retransmits were told from
  originals correctly (one `tx_counter` for all links, sealed in `seq`
  order).
- **Fix** (several links only; one link counts exactly as before): a
  passed seq is *pending*; it is lost once every link that delivered a
  first send (an original or a copy, not a retransmit) in the last
  500 ms has delivered a later seq, as each link delivers its own first
  sends in `seq` order; or when a retransmit fills it (taken back if the
  first send still arrives, late on its link). A link silent for 500 ms
  no longer holds the judgement back. At most 4096 seqs pending (about
  6 s at 6 Mbit/s), the oldest beyond count as lost. No wire change.
- **Result.** Simulation (`crates/ingest/tests/links_sim.rs`, the real
  `Uplink`, `Receiver` and bitrate control; Wi-Fi 3 ms one way with 2 ms
  jitter, LTE 35 ms with 30 ms jitter, delay steps up to 45 ms and grant
  gaps, both 20 Mbit/s; fitted to the recording's per-link delays: LTE
  42 ms slower at the median, p99 157 ms): before, 50/50 made 14 cuts,
  all on loss, the target 1254–3326 kbit/s from 10 s on (session loss
  9.4 % on average); 10/90 made 27, at the 500 kbit/s floor from 10 s
  on (17 %). After: 0 cuts, 6000 kbit/s throughout, loss 0.1–0.2 %.
  Replay of the recording with link ids added (`scripts/trace/add-link-ids.py`
  from its packet trace): with the old rule the 44 recorded cuts come back
  (mean target 4739 against 4736 recorded, so the links are right); with
  the new one 1 (mean 5752 kbit/s): none in the 50/50 and 10/90 phases,
  one on loss at 459.4 s right after data came back on LTE (the run lost
  96 frames there). Two cuts on a real queue are gone with it, both
  discounted by the one-link stall rule below: the rise cut when the
  slider moved to 50/50 (361.7 s, `q` 109 ms, behind an 84 ms gap on
  LTE at 361.4 s) and the 2.7 s queue when LTE came back after 25 s off
  (458.8 s). That is the stall rule's known trade-off (a step behind a
  gap is not read as a queue for 400 ms; SWIRL-159 kept it for one link
  for the same reason). Unit tests: reordering between links with a
  30 ms standing queue is no loss and no cut; 40 % loss on either link
  with a 30 ms queue cuts on the loss guard. Not yet confirmed on the
  phone.
- **The other session-wide inputs**, checked with both links carrying
  video all the time:
  - *Largest queue of the links that carried video:* right with per-link
    baselines (SWIRL-202) while both links deliver their video as first
    arrivals. A link queued past the reorder window delivers its
    originals after their retransmits (which go on every link, the fast
    one first), so as duplicates, and is no longer a video link for the
    rule: its queue is not seen and the control grows into it (§4.6
    "Manual link shares"). Counting such late originals was tried and
    dropped (a failover's backlog looks the same and would cut a healthy
    stream to the floor). SWIRL-37: the automatic split moves the video
    off a link whose RTT rises within about 300 ms (`links_sim.rs` (b)),
    before its queue passes the reorder window; the rule is unchanged.
  - *Stall rule (`stall_gap_us`):* a delivery stall of one link while the
    other keeps delivering shows no session gap, so its step was not
    discounted and read as that link's queue; with its seqs repaired over
    the other link meanwhile also as loss (a 200 ms LTE stall cut 6000 →
    5879, 300 ms 6000 → 4344). Fixed: a first send that ends a pause of
    at least the stall gap on a link that carried video, while the
    session kept receiving, discounts that link's step (its excess
    delay, at most the gap) for the stall hold, as for one link. Stalls
    of 100–300 ms on either link now make no cut (test).
  - *Keyframe allowance:* a delta frame's size was taken when the next
    frame began, from the fragments that had arrived; with the slow
    link's part still on the way the frame was never complete then, so
    the delta size stayed stale or 0 and the allowance too large. Fixed:
    with several links a delta frame counts when it completes, with the
    fragments of every link. The allowance's rate is the session's,
    which is right while the split follows capacity and not otherwise
    (listed).
  - *Receive-rate anchor:* the session's rate (duplicates once). A queue
    on the link with less room than its share is anchored on the sum of
    both links, so the first cut is too shallow and more follow; a cut on
    that link's own rate needs the share it was sent (phone side).
    Not changed in SWIRL-37: with the automatic split a link carries
    video only while it has room, so the anchor's error is small; no
    simulation run needed a change.
  - *Dispersion ramp:* a frame split over links is never clean (fragment
    indices skip, the slow link's arrive behind newer seqs), so with
    50/50 there are no samples and growth runs at 8 %/s; with 90/10 a
    small frame can lie on one link and sample that link only. A hint for
    growth only; listed, not changed.
  - *Retransmits on every alive link* keep an overloaded link's queue
    from draining (§4.6 "Manual link shares"): the control then cuts to
    the floor. SWIRL-37: under the automatic split a retransmit goes on
    one link (the best one then); manual shares still copy it on every
    alive link (unchanged).
- **The automatic split and the bitrate control (SWIRL-37).** No change
  to `bitrate.rs` was needed: a link the phone moved the video away from
  delivers its backlog after the retransmits (duplicates), which the
  queue rule does not count, and its late originals are not loss
  (SWIRL-36). In the simulation a degrading link cuts the stream at most
  twice, before the video has left it (§4.6 "Automatic split"). Single-link
  behaviour is byte-for-byte the same (the replay tests pass).
- The bitrate trace's `d` lines carry the link (`li`) and the duplicate
  flag (`dup`), and the replay feeds them back, so a session with several
  links replays as it ran; older traces replay as one link
  (`add-link-ids.py` adds them from the packet trace).


#### Below the floor (SWIRL-492, 2026-12-15)

The S24 froze for a whole 25 s squeeze with Wi-Fi and LTE both behind
one 700 kbit/s bottleneck (`tc tbf rate 700kbit limit 100000`: a 100 kB
drop-tail queue, about 1.1 s; 2 s budget). The target sat at the
500 kbit/s floor, `queue_ms` about 1120, loss 20–40 %.

Reproduced on loopback (`crates/ingest/tests/low_bitrate.rs`, `--ignored`):
the real ingest, the adaptive fake phone with two links through one
throttle (`tests/common/throttle.rs` keeps one back socket per phone
address), 100 kB queue counting 28 B of IP and UDP headers per datagram,
a keyframe every 2 s at 10 delta frames, 128 kbit/s AAC. Frames count
only as shown (after a loss nothing until the next keyframe). Freeze =
longest gap between shown frames; "first" starts in the first 3 s of the
squeeze; offered = what reached the bottleneck, by kind from the sender's
frame trace (retransmits are the rest of `DATA`):

| Run (700 kbit/s unless noted) | First freeze | Shown fps after 3 s | Offered kbit/s: video / audio / audio copy / retransmits / probes |
|---|---|---|---|
| As built | 22.9 s (all of it) | 0 | 1751: 748 / 161 / 156 / 663 / 22 |
| One link (no audio copy) | 22.9 s | 0 | 1381 |
| Link at 900 kbit/s | 22.9 s | 0 | 1761 |
| No NACK whose repair cannot arrive, by smoothed RTT (experiment) | 22.9 s | 0 | 1530 (431 retransmits: the RTT lags the queue) |
| Same, 900 kbit/s | 8.0 s, then 7.1 s | 4.7 | 1612 |
| No such NACK, by the newest packet's path delay (built) | 22.9 s | 0 | 1100: 743 / 161 / 173 / about 1 / 22 |
| Floor 200 kbit/s (ingest and phone) | 2.4 s, none after | 28.0 | 1039 |
| Deep floor (built) | 2.4–2.5 s in 7 runs; in 1 a second one of 1.5 s right after | 26.0–28.0 | 1054–1311: e.g. 446 / 161 / 167 / 258 / 22 |
| **Both (as built)** | **2.03 s, none after** | **28.5** | 808–817: 462 / 161 / 171 / about 1 / 22 |

Cause: at the floor the originals alone (500 kbit/s video ≈ 560 on the
wire, audio 161, its copy on the second link 156, probes 22: about
900 kbit/s, 745 with one link) are more than 700 kbit/s, so the queue
never leaves its limit. With 1.1 s of standing queue in a 2 s budget no
repair arrives in time (per 5 s: about 17 recovered, 190 given up), every
keyframe loses a packet, and the NACKed retransmits (about 660 kbit/s)
only add load. Taking the retransmits or the second link away alone
changes nothing; lowering the floor alone ends the freeze.

Built, both in the ingest:

- **Deep floor** (`bitrate.rs`): a cut made **at** the floor (the queue
  still congested a hold, 600 ms, after the cut that brought the target
  there) may go below it, down to `Tuning::deep_floor_kbps` (200 kbit/s;
  0 = off, and so for a recorded tuning without it); growth starts from
  there. A cut from above still stops at 500 first. A configured floor
  (`SWL_BITRATE_MIN_KBPS`) above 500 stays a hard one. The phone's floor
  (`BitrateLimits.MIN_KBPS` in the app,
  `sender::BitrateLimits::DEFAULT_MIN_KBPS`) is now 200 so new builds
  follow such a target; older builds clamp at 500, still freeze, and are
  back at 2 Mbit/s about 1.6 s later than before (simulated: 16.1 instead
  of 14.5 s after a 20 s squeeze), since the target grows from 200.
  The local fallback can now step below 500 too (after about 13 s
  without an answer; session recovery comes after about 10 s, §6).
- **No hopeless NACK** (receiver, §4.5 "Receiver: NACK"): what the
  retransmits added made the drain uneven (with the deep floor alone a
  second freeze in 1 of 7 runs).

No wire change. What is left is one freeze of about 2 s: the hit shows
2.1 s into the squeeze (the budget behind capture) and the picture is
back with a keyframe captured about 2 s in, once the full queue has
drained. At 300 kbit/s the stream still freezes (200 kbit/s video plus
audio do not fit), so the switcher's frame-rate signal keeps its meaning
(§6 point 3).

Other tests before → after (real-socket ones 5 runs after): the 3 Mbit/s
acceptance test unchanged (fit 0.27–0.29 s, longest gap 35–43 ms, 0
video gaps, back after 2.87–2.97 s); outage_state unchanged; the stall
table loses the same audio and picture in today's rows (seed spread
within a frame; of the candidate rows one dead-link case is better and
one worst seed 0.1 s longer), but after the 1.6 s stop the
target dips to 354–377 kbit/s (was 500) and is back at the ceiling
0.6 s later (11.8 s instead of 11.2). Only cutting below the floor after
3 s at it avoids that, and doubles the S24 freeze (4.0 s), so not done.
The spike's D rows: steps with a 0.5 s queue frozen 1450/1984 ms
(mean/max; was 1777/1900), 3 s queue back 1.6 s sooner, a 2 Mbit/s
start 1560/1667 (was 1507/1550); the rest unchanged.

On the S24 (2026-12-15, Wi-Fi and LTE, the same `tc` squeeze for 25 s,
3 times, 6 Mbit/s before it): one freeze of 2.5, 2.2 and 1.8 s, then
30 fps to the end; back at the 6 Mbit/s ceiling 12–20 s after the lift.
The HEVC encoder follows the target: 214 kbit/s out at 201 asked (4 s
window), so it holds no minimum above the deep floor. In run 2 the queue
stayed about 0.9 s deep most of the squeeze, still without a freeze. Not
measured: the keyframe size there.

What the first freeze depends on (same loopback test, 2026-12-15): not the
delay: 2.0–2.1 s at 0.8, 2, 3 and 5 s of budget. A 1 s keyframe interval
gave 1.0 s in 2 of 5 runs and 2.0 s in 3; 3 s gave 2.5 s, 4 s gave 2.0 s
(1 run each). So neither setting is a dial for it.
