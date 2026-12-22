use super::*;

/// Sends whenever a token is there, waking only at `next_send_us` plus
/// `late` µs, until `n` packets went; returns the send times.
fn drain(p: &mut Pacer, start: u64, n: usize, late: u64) -> Vec<u64> {
    let mut t = start;
    let mut out = Vec::new();
    while out.len() < n {
        while out.len() < n && p.ready(t) {
            p.on_sent(t);
            out.push(t);
        }
        t = p.next_send_us().max(t) + late;
    }
    out
}

/// Most sends in any closed window `[t, t + 1000]` µs.
fn max_in_1ms(times: &[u64]) -> usize {
    let mut best = 0;
    let mut j = 0;
    for i in 0..times.len() {
        while times[j] + 1000 < times[i] {
            j += 1;
        }
        best = best.max(i - j + 1);
    }
    best
}

#[test]
fn defaults_give_eight_per_ms() {
    let c = PacingConfig::default();
    assert_eq!(c.max_packets_in_1ms(), 8);
    assert_eq!(Pacer::new(c).max_packets_in_1ms(), 8);
    assert_eq!(c.max_wait_for(800_000), 200_000);
    assert_eq!(c.max_wait_for(2_000_000), 500_000);
    assert_eq!(c.max_wait_for(5_000_000), 500_000);
    let c = PacingConfig {
        burst_packets: 2,
        max_packets_per_ms: 3,
        ..c
    };
    assert_eq!(c.max_packets_in_1ms(), 5);
}

#[test]
fn never_more_than_eight_in_any_ms() {
    let mut p = Pacer::new(PacingConfig::default());
    p.on_backlog(10_000, 0, 1_000);
    let times = drain(&mut p, 1_000, 2_000, 0);
    assert_eq!(max_in_1ms(&times), 8, "burst 4 + 4 per ms");
    // Top speed: 2000 packets need about 500 ms.
    let took = times.last().unwrap() - times[0];
    assert!((499_000..=500_000).contains(&took), "{took}");
}

#[test]
fn late_wake_ups_never_exceed_the_limit() {
    for late in [
        0, 1, 7, 100, 249, 250, 251, 999, 1_000, 1_001, 5_000, 50_000,
    ] {
        let mut p = Pacer::new(PacingConfig::default());
        p.on_backlog(10_000, 0, 0);
        let times = drain(&mut p, 0, 3_000, late);
        assert!(
            max_in_1ms(&times) <= 8,
            "late {late}: {}",
            max_in_1ms(&times)
        );
    }
    // Oversleeping a whole second still only allows the bucket depth.
    let mut p = Pacer::new(PacingConfig::default());
    p.on_backlog(1_000, 0, 0);
    let mut n = 0;
    while p.ready(1_000_000) {
        p.on_sent(1_000_000);
        n += 1;
    }
    assert_eq!(n, 4);
}

#[test]
fn drain_target_sets_the_speed() {
    let mut p = Pacer::new(PacingConfig::default());
    // 16 waiting: 16 / 8 ms = 2 per ms.
    p.on_backlog(16, 0, 0);
    assert_eq!(p.speed_pps(), 2_000);
    // 1000 waiting: capped at 4 per ms.
    p.on_backlog(1_000, 0, 0);
    assert_eq!(p.speed_pps(), 4_000);
    // 1 waiting: 125 per second (nothing measured yet, no floor).
    p.on_backlog(1, 0, 0);
    assert_eq!(p.speed_pps(), 125);
    // 16 packets with a full bucket: 4 at once, 12 at 2 per ms, so the
    // last one goes 6 ms later, inside the 8 ms target.
    let mut p = Pacer::new(PacingConfig::default());
    p.on_backlog(16, 0, 10_000);
    let times = drain(&mut p, 10_000, 16, 0);
    assert_eq!(&times[..4], &[10_000; 4]);
    assert_eq!(*times.last().unwrap(), 16_000);
}

#[test]
fn floor_follows_the_measured_rate() {
    let mut p = Pacer::new(PacingConfig::default());
    // 1000 packets over one second: 1000 per second measured.
    for i in 0..1_000u64 {
        p.on_sent(i * 1_000);
    }
    assert_eq!(p.measured_pps(999_000), 1_000);
    // One waiting packet alone would give 125/s; the floor is 1.5 ×
    // 1000.
    p.on_backlog(1, 0, 999_000);
    assert_eq!(p.speed_pps(), 1_500);
    // The window forgets: two seconds later nothing is measured.
    p.on_backlog(1, 0, 3_000_000);
    assert_eq!(p.measured_pps(3_000_000), 0);
    assert_eq!(p.speed_pps(), 125);
}

#[test]
fn floor_is_clamped_to_the_cap() {
    let mut p = Pacer::new(PacingConfig::default());
    for i in 0..4_000u64 {
        p.on_sent(i * 250);
    }
    // 4000/s measured, floor 6000/s, cap 4000/s.
    p.on_backlog(1, 0, 999_999);
    assert_eq!(p.speed_pps(), 4_000);
    p.set_rate_kbps(9_000);
    p.on_backlog(1, 0, 999_999);
    assert_eq!(p.speed_pps(), 937, "floor clamped to the set rate");
}

#[test]
fn set_rate_caps_the_speed() {
    let mut p = Pacer::new(PacingConfig::default());
    // 9000 kbit/s = 937.5 full datagrams per second.
    p.set_rate_kbps(9_000);
    assert_eq!(p.cap_pps(), 937);
    assert_eq!(p.rate_kbps(), 9_000);
    p.on_backlog(10_000, 0, 0);
    assert_eq!(p.speed_pps(), 937);
    assert_eq!(p.speed_kbps(), 937 * 1200 * 8 / 1000);
    let times = drain(&mut p, 0, 1_004, 0);
    // 4 at once, then 1000 at 937/s: just over one second.
    let took = times.last().unwrap() - times[0];
    assert!((1_066_000..=1_068_000).contains(&took), "{took}");
    // Wire rate over any 100 ms stays at or below 9 Mbit/s (+ burst).
    let mut j = 0;
    for i in 0..times.len() {
        while times[j] + 100_000 < times[i] {
            j += 1;
        }
        let bits = (i - j + 1) as u64 * PACKET_BYTES * 8;
        assert!(bits <= 900_000 + 4 * PACKET_BYTES * 8, "{bits}");
    }
    assert_eq!(p.max_packets_in_1ms(), 4);
    // A rate above the default top speed replaces it.
    p.set_rate_kbps(100_000);
    assert_eq!(p.cap_pps(), 10_416);
    p.on_backlog(10_000, 0, 2_000_000);
    assert_eq!(p.speed_pps(), 10_416);
    assert_eq!(p.max_packets_in_1ms(), 14);
    // Back to automatic.
    p.set_rate_kbps(0);
    assert_eq!(p.cap_pps(), 4_000);
    assert_eq!(p.speed_pps(), 4_000, "lowered to the new cap at once");
    // A tiny rate still sends.
    p.set_rate_kbps(1);
    assert_eq!(p.cap_pps(), 1);
}

#[test]
fn off_never_waits() {
    let mut p = Pacer::new(PacingConfig::off());
    for _ in 0..1_000 {
        assert!(p.ready(5));
        p.on_sent(5);
    }
    assert_eq!(p.next_send_us(), 0);
    assert_eq!(p.speed_kbps(), 0);
    assert_eq!(p.measured_pps(5), 1_000);
}

#[test]
fn next_send_is_when_a_token_is_there() {
    let mut p = Pacer::new(PacingConfig::default());
    p.on_backlog(100, 0, 0);
    for _ in 0..4 {
        assert!(p.ready(0));
        p.on_sent(0);
    }
    assert!(!p.ready(0));
    // 4 per ms: one token every 250 µs.
    assert_eq!(p.next_send_us(), 250);
    assert!(!p.ready(249));
    assert!(p.ready(250));
}

#[test]
fn meter_slots_wrap() {
    let mut m = RateMeter::default();
    for i in 0..10u64 {
        m.add(i * 100_000);
    }
    assert_eq!(m.rate_pps(950_000), 10);
    assert_eq!(m.rate_pps(1_050_000), 9);
    assert_eq!(m.rate_pps(10_000_000), 0);
    // A clock that does not move forward changes nothing.
    m.add(10_000_000);
    m.add(9_000_000);
    assert_eq!(m.rate_pps(10_000_000), 2);
}

/// 600 originals in the second before `now` (600 pps: floor 900 pps).
fn with_stream(now: u64) -> Pacer {
    let mut p = Pacer::new(PacingConfig::default());
    for i in 0..600u64 {
        // The meter's window: the 100 10-ms slots up to `now`'s.
        p.on_sent(now - 990_000 + i * 990_000 / 600);
    }
    p
}

#[test]
fn lost_retransmit_halves_the_top_speed_down_to_the_repair_floor() {
    let t = 10_000_000;
    // The stream's second ends at the last check (t + 50 ms).
    let mut p = with_stream(t + 50_000);
    p.on_retransmit_sent(50, 1, 100, t);
    // NACKed again too soon to have arrived (1.5 × 1 ms + 2 ms): not lost.
    p.on_nack([(40, 20)], |_, _| Some(1_000), t + 3_000);
    assert_eq!(p.backoff_pps(), None);
    // A seq never retransmitted: not a lost retransmit.
    p.on_nack([(60, 5)], |_, _| Some(1_000), t + 10_000);
    assert_eq!(p.backoff_pps(), None);
    p.on_nack([(40, 20)], |_, _| Some(1_000), t + 10_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
    // It slows retransmits only (SWIRL-337).
    p.on_backlog(10_000, 0, t + 10_000);
    assert_eq!((p.speed_pps(), p.rtx_pps), (4_000, 2_000));
    // The same flood again (sent before the halving): no second halving.
    p.on_nack([(50, 1)], |_, _| Some(1_000), t + 20_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
    // A retransmit sent after it lost too: halve again, then the floor.
    p.on_retransmit_sent(51, 1, 100, t + 20_000);
    p.on_nack([(51, 1)], |_, _| Some(1_000), t + 30_000);
    assert_eq!(p.backoff_pps(), Some(1_000));
    p.on_retransmit_sent(52, 1, 100, t + 35_000);
    p.on_nack([(52, 1)], |_, _| Some(1_000), t + 40_000);
    assert_eq!(p.backoff_pps(), Some(500));
    p.on_retransmit_sent(53, 1, 100, t + 45_000);
    p.on_nack([(53, 1)], |_, _| Some(1_000), t + 50_000);
    assert_eq!(p.backoff_pps(), Some(300), "0.5 × the 600 pps stream");
    p.on_backlog(10_000, 0, t + 50_000);
    assert_eq!((p.speed_pps(), p.rtx_pps), (4_000, 300));
}

#[test]
fn back_off_lifts_step_by_step_when_repair_is_idle() {
    let t = 10_000_000;
    let mut p = with_stream(t);
    p.on_retransmit_sent(50, 1, 100, t);
    p.on_nack([(50, 1)], |_, _| Some(0), t + 5_000);
    p.on_retransmit_sent(51, 1, 100, t + 6_000);
    p.on_nack([(51, 1)], |_, _| Some(0), t + 10_000);
    assert_eq!(p.backoff_pps(), Some(1_000));
    p.on_repair_idle(t + 10_000 + BACKOFF_HOLD_US - 1);
    assert_eq!(p.backoff_pps(), Some(1_000), "too soon");
    let t2 = t + 10_000 + BACKOFF_HOLD_US;
    p.on_repair_idle(t2);
    assert_eq!(p.backoff_pps(), Some(2_000), "doubled");
    p.on_repair_idle(t2 + 1);
    assert_eq!(p.backoff_pps(), Some(2_000), "one step per hold");
    let t3 = t2 + BACKOFF_HOLD_US;
    p.on_repair_idle(t3);
    // 4000 is the automatic top: cleared.
    assert_eq!(p.backoff_pps(), None);
    p.on_backlog(10_000, 0, t3);
    assert_eq!(p.speed_pps(), 4_000);
}

#[test]
fn explicit_rate_wins_over_the_back_off() {
    let t = 10_000_000;
    let mut p = with_stream(t);
    p.on_retransmit_sent(50, 1, 100, t);
    p.on_nack([(50, 1)], |_, _| Some(0), t + 5_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
    // Setting a rate clears the back-off; the set rate is the top.
    p.set_rate_kbps(28_800); // 3000 pps
    assert_eq!(p.backoff_pps(), None);
    p.on_retransmit_sent(51, 1, 100, t + 10_000);
    p.on_nack([(51, 1)], |_, _| Some(0), t + 20_000);
    assert_eq!(p.backoff_pps(), None, "no back-off under a set rate");
    p.on_backlog(10_000, 0, t + 20_000);
    assert_eq!(p.speed_pps(), 3_000);
    // Back to automatic: the back-off works again.
    p.set_rate_kbps(0);
    p.on_retransmit_sent(52, 1, 100, t + 30_000);
    p.on_nack([(52, 1)], |_, _| Some(0), t + 40_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
}

#[test]
fn retransmit_lost_on_a_silent_link_does_not_back_off() {
    let t = 10_000_000;
    let mut p = with_stream(t);
    p.on_retransmit_sent(50, 0b10, 100, t);
    // Slot 1 heard nothing since the retransmit went: a dying link.
    p.on_nack([(50, 1)], |_, _| None, t + 5_000);
    assert_eq!(p.backoff_pps(), None);
    p.on_nack(
        [(50, 1)],
        |links, _| (links & 0b10 != 0).then_some(0),
        t + 6_000,
    );
    assert_eq!(p.backoff_pps(), Some(2_000));
}

#[test]
fn at_most_one_halving_per_rtt() {
    let t = 10_000_000;
    let rtt = 20_000;
    let mut p = with_stream(t + 200_000);
    p.on_retransmit_sent(50, 1, 100, t);
    p.on_nack([(50, 1)], |_, _| Some(rtt), t + 40_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
    // Sent 5 ms after the halving: still behind the flood, not counted.
    p.on_retransmit_sent(51, 1, 100, t + 45_000);
    p.on_nack([(51, 1)], |_, _| Some(rtt), t + 80_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
    // Sent one RTT after it: counts.
    p.on_retransmit_sent(52, 1, 100, t + 60_000);
    p.on_nack([(52, 1)], |_, _| Some(rtt), t + 100_000);
    assert_eq!(p.backoff_pps(), Some(1_000));
}

#[test]
fn the_slowest_link_sets_the_wait_for_a_re_nack() {
    let t = 10_000_000;
    let mut p = with_stream(t);
    p.on_retransmit_sent(50, 0b10, 100, t);
    // 70 ms later: lost on a 20 ms link, but not on a 120 ms one.
    p.on_nack([(50, 1)], |_, _| Some(120_000), t + 70_000);
    assert_eq!(p.backoff_pps(), None);
    p.on_nack([(50, 1)], |_, _| Some(120_000), t + 182_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
}

#[test]
fn a_reused_slot_forgets_the_old_links_retransmits() {
    let t = 10_000_000;
    let mut p = with_stream(t);
    p.on_retransmit_sent(50, 0b01, 100, t);
    p.forget_slot(0);
    // The new link in slot 0 answers; the retransmit went on the old one.
    let heard = |links: u8, _| (links & 0b01 != 0).then_some(0);
    p.on_nack([(50, 1)], heard, t + 10_000);
    assert_eq!(p.backoff_pps(), None);
}

#[test]
fn seqs_across_the_u32_wrap() {
    let t = 10_000_000;
    let mut p = with_stream(t);
    let base = 1u64 << 32;
    p.on_retransmit_sent(u32::MAX - 1, 1, 100, t);
    p.on_retransmit_sent(3, 1, 100, t);
    assert_eq!(p.rtx_sent.keys().max(), Some(&(base + (1 << 32) + 3)));
    // A NACK range across the wrap finds them.
    p.on_nack([(u32::MAX - 1, 10)], |_, _| Some(0), t + 10_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
    // Eviction drops the oldest, also after the wrap.
    for s in 4..4 + RTX_SENT_MAX as u32 {
        p.on_retransmit_sent(s, 1, 100, t);
    }
    assert!(!p.rtx_sent.contains_key(&(base + u64::from(u32::MAX - 1))));
    assert!(
        p.rtx_sent
            .contains_key(&(base + (1 << 32) + 3 + RTX_SENT_MAX as u64))
    );
}

#[test]
fn back_off_slows_retransmits_never_new_media() {
    let t = 10_000_000;
    let mut p = with_stream(t + 50_000);
    // Down to the floor (300 pps), as in the halving test.
    for (i, s) in [(0u64, 50u32), (1, 51), (2, 52), (3, 53)] {
        p.on_retransmit_sent(s, 1, 100, t + i * 10_000);
        p.on_nack([(s, 1)], |_, _| Some(1_000), t + i * 10_000 + 5_000);
    }
    assert_eq!(p.backoff_pps(), Some(300));
    // A keyframe of new media with retransmits waiting: full speed.
    p.on_backlog(10_000, 100, t + 50_000);
    assert_eq!(p.speed_pps(), 4_000);
    // Retransmits: the depth of their own bucket (full again: the setup
    // above ran behind the stream's clock), then one per 1/300 s.
    let now = t + 100_000;
    let mut s = 60;
    while p.retransmit_ready(now) {
        p.on_retransmit_sent(s, 1, 100, now);
        s += 1;
    }
    assert_eq!(s, 64);
    // 1 ms later the shared bucket is full again; new media goes, the
    // next retransmit waits for its own token.
    assert!(!p.retransmit_ready(now + 1_000));
    assert!(p.ready(now + 1_000));
    p.on_sent(now + 1_000);
    assert_eq!(p.next_retransmit_us(), now + 3_334);
    assert!(p.retransmit_ready(now + 3_334));
    // The retransmit queue empties: the back-off itself stays (1 s hold).
    p.on_repair_idle(now + 4_000);
    assert_eq!((p.backoff_pps(), p.speed_pps()), (Some(300), 4_000));
}

#[test]
fn a_lone_lost_retransmit_does_not_back_off() {
    let t = 10_000_000;
    let mut p = with_stream(t);
    // Sent with the bucket's worth or fewer waiting: not a flood.
    p.on_retransmit_sent(50, 1, 1, t);
    p.on_retransmit_sent(51, 1, 4, t);
    p.on_nack([(50, 2)], |_, _| Some(0), t + 5_000);
    assert_eq!(p.backoff_pps(), None);
    // Sent in a burst larger than the bucket: halves.
    p.on_retransmit_sent(52, 1, 5, t + 6_000);
    p.on_nack([(52, 1)], |_, _| Some(0), t + 10_000);
    assert_eq!(p.backoff_pps(), Some(2_000));
}

/// Halves `p` down to its repair floor: a lost burst retransmit every
/// 10 ms from `t` (1 ms RTT).
fn back_off_to_the_floor(p: &mut Pacer, t: u64) {
    for i in 0..10u32 {
        let at = t + u64::from(i) * 10_000;
        p.on_retransmit_sent(50 + i, 1, 100, at);
        p.on_nack([(50 + i, 1)], |_, _| Some(1_000), at + 5_000);
    }
}

/// SWIRL-285's bound under the back-off: retransmits add at most their own
/// speed to what media needs alone. With no media backlog that is
/// `0.5 × + 1.5 ×` the stream; media keeps its 1.5 × (SWIRL-337).
#[test]
fn backed_off_total_stays_within_the_bound() {
    let t = 10_000_000;
    let start = t + 100_000;
    let mut p = with_stream(start);
    back_off_to_the_floor(&mut p, t);
    assert_eq!(p.backoff_pps(), Some(300));
    // A flood of retransmits waits, media has 2 packets.
    p.on_backlog(2, 1_000, start);
    assert_eq!((p.rtx_pps, p.speed_pps()), (300, 300 + 900));
    // 100 ms, retransmits first: each class at most its speed plus one
    // bucket (4).
    let (mut rtx, mut media) = (0u32, 0u32);
    for at in (start..start + 100_000).step_by(10) {
        if p.retransmit_ready(at) {
            p.on_retransmit_sent(1_000 + rtx, 1, 1_000, at);
            rtx += 1;
        } else if p.ready(at) {
            p.on_sent(at);
            media += 1;
        }
    }
    assert!(rtx <= 30 + 4, "retransmits {rtx}");
    assert!(rtx + media <= 120 + 4, "total {rtx} + {media}");
    assert!(media >= 90 - 4, "media keeps 1.5 × its rate: {media}");
    // A media backlog (a keyframe) still drains at full speed (SWIRL-319).
    p.on_backlog(150, 1_000, start + 100_000);
    assert_eq!(p.speed_pps(), 4_000);
}

/// The back-off lifts after the hold also while retransmits keep waiting
/// (they never let the queue go empty), so late retransmits behind media
/// in a full queue do not ratchet it down for good.
#[test]
fn back_off_lifts_while_retransmits_wait() {
    let t = 10_000_000;
    let mut p = with_stream(t + 100_000);
    back_off_to_the_floor(&mut p, t);
    assert_eq!(p.backoff_pps(), Some(300));
    let changed = t + 95_000;
    p.on_backlog(2, 1_000, changed + BACKOFF_HOLD_US - 1);
    assert_eq!(p.backoff_pps(), Some(300), "too soon");
    p.on_backlog(2, 1_000, changed + BACKOFF_HOLD_US);
    assert_eq!(p.backoff_pps(), Some(600));
}

/// A floor percentage of 100 or less leaves retransmits 10 % of the
/// stream, never nothing.
#[test]
fn repair_floor_is_at_least_a_tenth_of_the_stream() {
    let t = 10_000_000;
    let mut p = Pacer::new(PacingConfig {
        floor_percent: 100,
        ..PacingConfig::default()
    });
    for i in 0..600u64 {
        p.on_sent(t + 100_000 - 990_000 + i * 990_000 / 600);
    }
    back_off_to_the_floor(&mut p, t);
    assert_eq!(p.backoff_pps(), Some(60));
}

/// A 6 Mbit/s-like stream (26-packet video frames at 30 fps, one audio
/// packet per 20 ms) for 3 s; wakes at each arrival and at the pacer's
/// wake time. Returns (wakes, send times).
fn stream_sim(batch: bool) -> (usize, Vec<u64>) {
    let mut arr: Vec<(u64, u64)> = (0..90).map(|k| (k * 33_333, 26)).collect();
    arr.extend((0..150).map(|k| (k * 20_000 + 7_000, 1)));
    arr.sort_unstable();
    let mut p = Pacer::new(PacingConfig::default());
    let (mut t, mut i, mut waiting, mut wakes) = (0, 0, 0u64, 0);
    let mut sends = Vec::new();
    loop {
        while i < arr.len() && arr[i].0 <= t {
            waiting += arr[i].1;
            p.on_backlog(waiting, 0, t);
            i += 1;
        }
        wakes += 1;
        while waiting > 0 && p.ready(t) {
            p.on_sent(t);
            sends.push(t);
            waiting -= 1;
        }
        let paced = (waiting > 0).then(|| {
            if batch {
                p.batch_send_us(waiting)
            } else {
                p.next_send_us()
            }
        });
        let Some(next) = [paced, arr.get(i).map(|a| a.0)].into_iter().flatten().min() else {
            return (wakes, sends);
        };
        t = next.max(t + 1);
    }
}

#[test]
fn batched_wakes_keep_rate_and_burst() {
    let (w0, exact) = stream_sim(false);
    let (w1, batched) = stream_sim(true);
    assert_eq!(exact.len(), batched.len());
    let per_k = |w: usize| w * 1000 / exact.len();
    println!(
        "wakes per 1000 packets: {} before, {} after",
        per_k(w0),
        per_k(w1)
    );
    assert!(w1 * 10 <= w0 * 6, "{w1} vs {w0}");
    // Never more than the bucket in one wake, 8 in any 1 ms.
    assert!(batched.chunk_by(|a, b| a == b).all(|g| g.len() <= 4));
    assert!(max_in_1ms(&batched) <= 8);
    // Each packet about one quantum later at most than with a wake per
    // token (the backlog a frame finds, so its drain speed, differs a
    // little between the two, hence the small margin on the max).
    let mut lag: Vec<u64> = exact
        .iter()
        .zip(&batched)
        .map(|(a, b)| b.abs_diff(*a))
        .collect();
    lag.sort_unstable();
    let (p50, p99, max) = (
        lag[lag.len() / 2],
        lag[lag.len() * 99 / 100],
        lag[lag.len() - 1],
    );
    println!("lag µs: p50 {p50} p99 {p99} max {max}");
    assert!(
        p99 <= WAKE_QUANTUM_US && max <= WAKE_QUANTUM_US + 500,
        "{p99} {max}"
    );
}

/// Drains 400 packets at the top speed (4 per ms), every wake `late` µs
/// late, waking at the batched or the per-token time; returns send times.
fn drain_late(batch: bool, late: u64) -> Vec<u64> {
    let mut p = Pacer::new(PacingConfig::default());
    let (mut t, mut times) = (0, Vec::new());
    while times.len() < 400 {
        while times.len() < 400 && p.ready(t) {
            p.on_sent(t);
            times.push(t);
        }
        let left = 400 - times.len() as u64;
        let next = if batch {
            p.batch_send_us(left)
        } else {
            p.next_send_us()
        };
        t = next.max(t) + late;
    }
    times
}

#[test]
fn batched_wakes_lose_no_credit_when_late() {
    for late in [200, 500] {
        let exact = drain_late(false, late);
        let times = drain_late(true, late);
        // 4 at once, then 396 at 250 µs each: 99 ms, as with a wake per
        // token, plus at most one late wake.
        let (a, b) = (*exact.last().unwrap(), *times.last().unwrap());
        assert!(a <= 99_000 + late, "per token, {late} µs late: {a}");
        assert!(b <= 99_000 + late, "batched, {late} µs late: {b}");
        assert!(times.chunk_by(|a, b| a == b).all(|g| g.len() <= 4));
        assert!(max_in_1ms(&times) <= 8);
    }
}

#[test]
fn batch_wake_waits_only_for_what_is_waiting() {
    let mut p = Pacer::new(PacingConfig::default());
    for _ in 0..4 {
        p.on_sent(0);
    }
    // Empty bucket at 4 per ms: one packet waits for one token, more for
    // two (the bucket minus 500 µs of refill), never past the quantum.
    assert_eq!(p.batch_send_us(1), p.next_send_us());
    assert_eq!(p.next_send_us(), 250);
    assert_eq!(p.batch_send_us(2), 500);
    assert_eq!(p.batch_send_us(100), 500);
    // At 1.2 per ms 500 µs refill less than a token: three.
    p.on_backlog(0, 0, 0);
    p.speed_pps = 1_200;
    assert_eq!(p.batch_send_us(100), (3 * TOKEN).div_ceil(1_200));
    p.set_rate_kbps(1000); // ~104 per s: a token per ~9.6 ms
    assert_eq!(p.batch_send_us(100), p.next_send_us() + WAKE_QUANTUM_US);
}
