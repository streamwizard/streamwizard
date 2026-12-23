## 15. Open questions

All design questions have a decision or a starting value (see §14).
These starting values are confirmed or changed by measurement:

- Default latency budget and datagram size: settled by SWIRL-24 (2 s,
  1200 B, §14); 5G and a moving phone not measured yet
- FEC thresholds (4 NACK rounds, 0.5 % loss, parity 4 × loss) rest on
  assumed loss models: cellular loss and burst statistics from real
  packet traces (SWIRL-279) confirm or change them. RS encode on the
  phone is settled (SWIRL-280: at most 0.45 % of one A520 core at
  6 Mbit/s); its radio energy is measured once FEC is in the sender
- FEC with a dead return path (forward path alive): whether the phone needs
  its own fallback parity, and the 5 s FEC off-hold: simulate in SWIRL-281
- Bitrate control constants (§4.7) on a real phone and on cellular, and
  MediaCodec's reaction time to a bitrate change: SWIRL-38 phone tests
- OBS's SRT Media Source moves its video by whole OBS frames when a
  video tick finds no frame waiting (§5.3 "Video outage filler", OBS's
  own video steps; SWIRL-185 follow-ups): the cause is its zero lead
  margin (pacing from the first frame's arrival), and the caller lead
  (`SWL_SRT_CALLER_LEAD_MS`, 800 ms) gives every caller that margin. Open:
  OBS runs of 2026-11-25 (fake phone): 400 ms cured ingress jitter (-34 to 0 ms) but left one frame after an 8 s phone blackout (-34 ms) and +24 ms after a reconnect; 800 ms held all of them (blackout +0.0, reconnect +5.0 ms), hence the default. The reconnect offsets (−6.1 / +5.0 / +24.0 / +26.9 ms in 4 later runs) were not the lead but the new session's video frame grid phase (equal to it in every run, the raw TS unchanged); the hand-over now shifts the new source onto the old video grid as well as the audio timeline (`SWL_SRT_HANDOVER_GRID=av`, shifts later only so the lead stays whole, §5.3 *Caller move*); open: the OBS check of that. Open: whether 800 ms holds through real cellular fills and
  blackouts; and what is left of stalls inside OBS itself (decode or thread stalls,
  CPU load), which no lead from the ingest can cover beyond its size. The
  plugin path is not affected
- **Accepted limit of the SRT output in OBS (SWIRL-185,
  decided 2026-11-25):** after a reconnect (a hand-over to a new
  session) OBS's SRT Media Source may sit one whole picture frame off,
  early or late, until a later reconnect. Measured with the fake phone,
  three runs of 3 outages of 8 s and 5 reconnects in one recording: the
  outages never moved it (+0.8..+0.9 ms in every window); 2 of 15
  reconnects moved it by one frame (−32 ms in one run, +30 ms in
  another), while the raw SRT output recorded by a second caller was
  within 0.9 ms in all 9 windows of that run and the ingest logged every
  hand-over as aligned (grid error ≤ 1.3 ms). So it happens inside the
  Media Source with a correct stream; which hand-over triggers it is not
  known. The plugin is the path for our own app (within 11 ms in all 27
  windows of those runs); the SRT output is for other receivers, with
  this tolerance
- Spurious retransmissions behind `srtla_rec` (SWIRL-193) **(answered
  2026-12-11: SWIRL-88 builds the reorder buffer in our own receiver, §14)**:
  `SRTO_LOSSMAXTTL`
  40 holds back libsrt's immediate loss reports, but its periodic NAK report
  still asks for packets a slower link has in flight (§5.3: retransmissions
  about 1370 → 1210 of 2000 in the 20/80 ms test, 16 with the periodic
  report off too). It is not fixed for the rollback path (no
  `SRTO_NAKREPORT` change, no libsrt build of our own). How our own SRTLA
  receiver avoids it:
  - *Reorder before libsrt.* The receiver merges the links and must hand
    libsrt the packets in sequence order: a reorder buffer keyed on the SRT
    sequence number, holding a packet until the gap before it is filled or
    a hold time passes. Arrival order is not enough. Then libsrt needs no tolerance:
    `SRTO_LOSSMAXTTL` 0 and the periodic NAK report on, so real losses are
    still asked for at once and again.
  - *Hold time.* It must cover the delay difference between the fastest
    and the slowest link (60 ms in the test, more on cellular) and adapt to
    it (per-link delay or the reorder distance seen), bounded well below
    the SRT latency: time spent holding is taken from the retransmission
    budget. A packet released late by the hold is late for libsrt's TSBPD
    too.
  - *Only data packets.* Control packets (ACK, NAK, keepalive, handshake)
    are not reordered and not held. Retransmitted data packets (the R flag
    in the SRT header) go straight through: holding them costs latency for
    nothing.
  - *libsrt behaviour to know* (1.5.3 source, `core.cpp`): the reorder
    tolerance starts at `SRTO_LOSSMAXTTL` per connection, goes down by one
    after 50 in-order packets and up to the reorder distance of an
    original packet that arrives out of order; it holds back only the
    immediate loss report. The periodic report (`SRTO_NAKREPORT`) lists
    every open gap every max((SRTT + 4·RTTVar)/2, 20 ms). With it off a
    loss report is sent once, and a lost report or retransmission is
    recovered only by the sender's blind retransmission after an ACK
    timeout (`checkRexmitTimer`). BELABOX's libsrt fork turns it off;
    upstream does not.
  - *SRTLA ACKs.* The receiver also acknowledges per link (the sender's
    link windows depend on it); those ACKs follow arrival, not the reorder
    buffer, or a slow link looks worse than it is.
  - *Test that exists.* `srtla_default_reorder_tolerance_holds_back_loss_reports`
    in `crates/ingest/tests/srt_input.rs` has a two-link relay (20 and
    80 ms, alternating packets) that counts NAKs and retransmitted packets
    on the wire, and `crates/srt` `Stats` has the NAK counters. The target
    for the Rust receiver in that test: retransmitted packets near 0 (the
    experiment with the periodic report off reached 16 of 2000) with the
    stream intact, and with real loss added, every lost packet recovered.

The ingest restart question (SWIRL-128 follow-up) is decided (SWIRL-132):
the ingest refuses sessions created before its own start (§4.3) and the
phone requests a new session after about 10 s without an answer (§6). What
remains: the rule needs the database and node clocks in sync (§4.3), and
a restart costs a new session, so OBS sees the stream restart (keyframe
gate) after about 10–11 s. The OBS plugin gets a new session the same way
(SWIRL-172): lost after 5 s of silence, then new credentials; with the
dev file that needs a new `plugin-test-stack.sh session` (the real
exchange, SWIRL-146, will do it by itself).

