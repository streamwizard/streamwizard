use super::*;

/// A fake phone stream for the estimator: frames of `bytes` every
/// `frame_us`, sent as one burst at capture time, through a bottleneck
/// of `cap_bps` (a serial server, no queue limit) and a fixed delay.
struct Link {
    now: u64,
    busy_until: u64,
    seq: u32,
    counter: u64,
    frame_seq: u32,
    delay_us: u64,
    /// Phone clock minus server clock.
    clock_offset: i64,
}

impl Link {
    fn new() -> Self {
        Self {
            now: 0,
            busy_until: 0,
            seq: 0,
            counter: 0,
            frame_seq: 0,
            delay_us: 20_000,
            clock_offset: 5_000_000_000,
        }
    }

    /// One frame sent at `self.now`; returns its packets with their
    /// arrival times.
    fn frame(&mut self, ft: FrameType, bytes: usize, cap_bps: u64) -> Vec<DataPacket> {
        let n = bytes.div_ceil(1141).max(1);
        let capture_ts = (self.now as i64 + self.clock_offset) as u64;
        let mut out = Vec::new();
        for i in 0..n {
            let wire = 1200;
            let start = self.busy_until.max(self.now);
            self.busy_until = start + (wire as u64 * 8 * 1_000_000).div_ceil(cap_bps);
            out.push(DataPacket {
                arrival_us: self.busy_until + self.delay_us,
                tx_counter: self.counter,
                seq: self.seq,
                capture_ts,
                frame_seq: self.frame_seq,
                frame_type: ft,
                frag_index: i as u16,
                frag_count: n as u16,
                wire_len: wire,
            });
            self.seq += 1;
            self.counter += 1;
        }
        self.frame_seq += 1;
        out
    }
}

/// Streams video at the controller's target (keyframe every
/// `gop` frames, `key_factor` × a delta) plus audio, through a link
/// whose capacity follows `cap(t)`, for `secs`; `lag_us` encoder lag.
/// Returns the targets per 100 ms and the peak queue seen.
struct Run {
    bc: BitrateControl,
    link: Link,
    lag_us: u64,
    applied: VecDeque<(u64, u32)>,
    kbps: u32,
    targets: Vec<(u64, u32)>,
    loss: f64,
    rng: u64,
    /// `[start, end)` of a sender-side video gap (a camera flip): no video,
    /// audio held up to 200 ms as the phone's merger does, then a keyframe.
    video_gap: Option<(u64, u64)>,
}

impl Run {
    fn new(config: BitrateConfig, start_kbps: u32) -> Self {
        Self {
            bc: BitrateControl::new(config, 0),
            link: Link::new(),
            lag_us: 200_000,
            applied: VecDeque::new(),
            kbps: start_kbps,
            targets: Vec::new(),
            loss: 0.0,
            rng: 1,
            video_gap: None,
        }
    }

    fn lost(&mut self) -> bool {
        self.rng = self.rng.wrapping_mul(6364136223846793005).wrapping_add(1);
        ((self.rng >> 33) as f64 / (1u64 << 31) as f64) < self.loss
    }

    /// Runs `secs` of 30 fps video with a 1 s GOP.
    fn run(&mut self, secs: f64, cap: impl Fn(u64) -> u64, key_factor: u64) {
        let frame_us = 33_333;
        let end = self.link.now + (secs * 1e6) as u64;
        let mut n = self.link.now / frame_us;
        let mut pending: Vec<DataPacket> = Vec::new();
        while self.link.now < end {
            let t = self.link.now;
            while self.applied.front().is_some_and(|&(at, _)| at <= t) {
                self.kbps = self.applied.pop_front().expect("front").1;
            }
            let gop_bytes = u64::from(self.kbps) * 1000 / 8;
            let delta = gop_bytes / (key_factor + 29);
            let gap = self.video_gap.filter(|&(s, e)| (s..e).contains(&t));
            let after_gap = self
                .video_gap
                .is_some_and(|(_, e)| (e..e + frame_us).contains(&t));
            let (ft, bytes) = if n.is_multiple_of(30) || after_gap {
                (FrameType::VideoKey, delta * key_factor)
            } else {
                (FrameType::VideoDelta, delta)
            };
            let c = cap(t);
            if gap.is_none() {
                pending.extend(self.link.frame(ft, bytes as usize, c));
            }
            let mut audio = self.link.frame(FrameType::Audio, 400, c);
            if let Some((_, end)) = gap {
                let held = (t + 200_000).min(end) - t;
                audio.iter_mut().for_each(|p| p.arrival_us += held);
            }
            pending.extend(audio);
            // Deliver everything that arrived by the next frame, polling
            // the controller every 10 ms as the session does.
            let next = t + frame_us;
            pending.sort_by_key(|p| p.arrival_us);
            let mut step = t;
            while step < next {
                while pending.first().is_some_and(|p| p.arrival_us <= step) {
                    let p = pending.remove(0);
                    if !self.lost() {
                        self.bc.on_data(&p);
                    }
                }
                self.bc.update(step);
                if let Some(target) = self.bc.poll(step) {
                    self.targets.push((step, target));
                    if target > 0 {
                        self.applied.push_back((step + self.lag_us, target));
                    }
                }
                step += 10_000;
            }
            self.link.now = next;
            n += 1;
        }
    }

    fn last_target(&self) -> u32 {
        self.targets.last().map_or(0, |&(_, t)| t)
    }

    fn target_at(&self, t: u64) -> u32 {
        self.targets
            .iter()
            .take_while(|&&(at, _)| at <= t)
            .last()
            .map_or(0, |&(_, k)| k)
    }
}

fn quick() -> BitrateConfig {
    BitrateConfig {
        no_target_us: 0,
        ..BitrateConfig::default()
    }
}

#[test]
fn starts_at_the_start_rate_and_grows_on_a_good_link() {
    let mut r = Run::new(quick(), DEFAULT_START_KBPS);
    r.run(0.2, |_| 50_000_000, 6);
    assert_eq!(r.targets[0].1, DEFAULT_START_KBPS);
    r.run(15.0, |_| 50_000_000, 6);
    assert_eq!(r.last_target(), DEFAULT_MAX_KBPS, "reaches the ceiling");
    assert_eq!(r.bc.controller().cuts(), 0, "no cut on a good link");
    // FEEDBACK every 100 ms.
    let n = r.targets.len();
    // (The test's 10 ms steps restart at every frame, so about every
    // 103 ms here.)
    assert!((140..=155).contains(&n), "{n} FEEDBACKs in 15.2 s");
}

#[test]
fn cuts_below_capacity_on_a_standing_queue() {
    let mut r = Run::new(quick(), DEFAULT_START_KBPS);
    r.run(15.0, |_| 50_000_000, 6);
    assert_eq!(r.last_target(), DEFAULT_MAX_KBPS);
    let drop_at = r.link.now;
    r.run(6.0, |_| 3_000_000, 6);
    // Fits 3 Mbit/s on the wire within about 1 s, with an immediate
    // FEEDBACK on the cut.
    let fit = r
        .targets
        .iter()
        .find(|&&(t, k)| t >= drop_at && wire_bps(k) <= 3_000_000.0)
        .map(|&(t, _)| t - drop_at)
        .expect("the target fits the link");
    assert!(fit < 1_000_000, "fit after {fit} us");
    assert!(r.bc.controller().cuts() >= 1);
    let k = r.last_target();
    assert!(
        wire_bps(k) <= 3_000_000.0 && wire_bps(k) >= 0.7 * 3_000_000.0,
        "settles near capacity: {k}"
    );
    // A cut goes out at once, off the 100 ms schedule.
    assert!(
        r.targets
            .windows(2)
            .any(|w| w[0].0 >= drop_at && w[1].0 - w[0].0 < 90_000 && w[1].1 < w[0].1),
        "cut sent at once"
    );
}

#[test]
fn no_cut_on_random_loss_without_a_queue() {
    let mut r = Run::new(quick(), DEFAULT_MAX_KBPS);
    r.loss = 0.05;
    r.run(20.0, |_| 50_000_000, 6);
    assert_eq!(r.bc.controller().cuts(), 0);
    assert_eq!(r.last_target(), DEFAULT_MAX_KBPS);
    let loss = r.bc.stats(r.link.now).loss_permyriad;
    assert!((200..=1000).contains(&loss), "loss seen: {loss}");
}

#[test]
fn keyframe_allowance_keeps_a_big_keyframe_from_counting_as_congestion() {
    // 10× keyframes at 6 Mbit/s over an 8 Mbit/s link: each one is a
    // ~140 ms delay step that drains before the next.
    let cfg = quick();
    let mut with = Run::new(cfg, DEFAULT_MAX_KBPS);
    with.run(20.0, |_| 8_000_000, 10);
    assert_eq!(with.bc.controller().cuts(), 0, "allowance on: no cut");
    let mut without = Run::new(
        BitrateConfig {
            tuning: Tuning {
                keyframe_allowance: false,
                ..Tuning::default()
            },
            ..cfg
        },
        DEFAULT_MAX_KBPS,
    );
    without.run(20.0, |_| 8_000_000, 10);
    assert!(without.bc.controller().cuts() > 0, "allowance off: cuts");
}

/// SWIRL-345: a camera flip stops the video for 1 s while the audio flows
/// (held up to 200 ms by the phone, so it arrives about 200 ms late), then
/// a keyframe. No loss, no link queue: the target holds.
#[test]
fn a_video_gap_with_audio_flowing_keeps_the_target() {
    let mut r = Run::new(quick(), DEFAULT_START_KBPS);
    r.run(15.0, |_| 50_000_000, 6);
    assert_eq!(r.last_target(), DEFAULT_MAX_KBPS);
    let at = r.link.now;
    r.video_gap = Some((at + 500_000, at + 1_500_000));
    r.run(5.0, |_| 50_000_000, 6);
    assert_eq!(r.bc.controller().cuts(), 0, "no cut on a sender video gap");
    let lowest = r
        .targets
        .iter()
        .filter(|&&(t, _)| t >= at)
        .map(|&(_, k)| k)
        .min();
    assert_eq!(lowest, Some(DEFAULT_MAX_KBPS));
}

#[test]
fn stall_rule_ignores_a_handover_step() {
    let est_run = |stall_rule: bool| {
        let tuning = Tuning {
            stall_rule,
            ..Tuning::default()
        };
        let mut est = Estimator::new(tuning.queue_window_us);
        let mut ctl = Controller::new(tuning, Limits::default());
        ctl.set_wire_bps(wire_bps(4_000));
        let mut cuts_at_stall = None;
        // 1 packet every 5 ms; at 2 s the path stalls for 150 ms, then
        // everything after it arrives 120 ms later (a new path).
        for i in 0..1000u64 {
            let seq = i as u32;
            let send = i * 5_000;
            let extra = if send >= 2_000_000 { 120_000 } else { 0 };
            let arrival = if (2_000_000..2_150_000).contains(&send) {
                2_150_000 + 120_000 + (send - 2_000_000) / 100
            } else {
                send + 20_000 + extra
            };
            est.on_data(&DataPacket {
                arrival_us: arrival,
                tx_counter: u64::from(seq),
                seq,
                capture_ts: send,
                frame_seq: seq,
                frame_type: FrameType::VideoDelta,
                frag_index: 0,
                frag_count: 1,
                wire_len: 1200,
            });
            ctl.update(arrival, &mut est);
            if arrival >= 2_600_000 && cuts_at_stall.is_none() {
                cuts_at_stall = Some(ctl.cuts());
            }
        }
        cuts_at_stall.unwrap()
    };
    assert_eq!(est_run(true), 0, "the stall's step is not a queue");
    assert!(est_run(false) > 0, "without the rule the step cuts");
}

#[test]
fn outage_holds_the_target_and_resume_needs_a_deep_queue() {
    let mut est = Estimator::default();
    let mut ctl = Controller::new(Tuning::default(), Limits::default());
    ctl.set_wire_bps(wire_bps(4_000));
    let packet = |t: u64, seq: u32, delay: u64| DataPacket {
        arrival_us: t + delay,
        tx_counter: u64::from(seq),
        seq,
        capture_ts: t,
        frame_seq: seq,
        frame_type: FrameType::VideoDelta,
        frag_index: 0,
        frag_count: 1,
        wire_len: 1200,
    };
    let mut seq = 0;
    for i in 0..400u64 {
        est.on_data(&packet(i * 5_000, seq, 20_000));
        seq += 1;
        ctl.update(i * 5_000 + 20_000, &mut est);
    }
    let before = ctl.target_kbps();
    // 5 s without data: the target holds (no growth, no cut).
    for t in (2_400_000..7_000_000).step_by(10_000) {
        assert_eq!(ctl.update(t, &mut est), before);
    }
    // Data returns 200 ms late (buffered in the network): inside the
    // 500 ms grace only a queue over 300 ms cuts.
    for i in 0..60u64 {
        let t = 7_000_000 + i * 5_000;
        est.on_data(&packet(t, seq, 220_000));
        seq += 1;
        ctl.update(t + 220_000, &mut est);
    }
    assert_eq!(ctl.cuts(), 0, "a 200 ms step after an outage is no cut");
}

#[test]
fn floor_and_ceiling_hold() {
    let limits = Limits {
        floor_kbps: 800,
        ceiling_kbps: 3_000,
        start_kbps: 2_500,
    };
    // A floor above the default is a hard one: no deep floor (SWIRL-492).
    let cfg = BitrateConfig { limits, ..quick() };
    let mut r = Run::new(cfg, 2_500);
    r.run(15.0, |_| 50_000_000, 6);
    assert_eq!(r.last_target(), 3_000, "ceiling");
    r.run(10.0, |_| 300_000, 6);
    assert_eq!(r.last_target(), 800, "floor");
    assert!(r.targets.iter().all(|&(_, k)| (800..=3_000).contains(&k)));
    // At the floor a standing queue makes no more cuts: each one
    // lowers the target.
    let cuts = r.bc.controller().cuts();
    r.run(5.0, |_| 300_000, 6);
    assert_eq!(r.bc.controller().cuts(), cuts, "no cut at the floor");
    let c = r.bc.controller().last_cut().expect("cuts");
    assert!(c.to_kbps < c.from_kbps, "{c:?}");
    assert_eq!(
        Limits::default().with_ceiling(2_000),
        Limits {
            floor_kbps: 500,
            ceiling_kbps: 2_000,
            start_kbps: 2_000
        }
    );
}

/// SWIRL-492: a link that cannot carry the floor (500 kbit/s video plus
/// audio and headers on 500 kbit/s): the first cut stops at the floor, a
/// queue that still stands there takes the target below it, down to the
/// deep floor, and it grows back once the link is free.
#[test]
fn a_queue_standing_at_the_floor_cuts_below_it() {
    let mut r = Run::new(quick(), 2_500);
    r.run(3.0, |_| 50_000_000, 6);
    r.run(6.0, |_| 500_000, 6);
    let squeezed: Vec<u32> = r
        .targets
        .iter()
        .filter(|&&(t, k)| t >= 3_000_000 && k > 0)
        .map(|&(_, k)| k)
        .collect();
    let below = squeezed.iter().position(|&k| k < DEFAULT_MIN_KBPS);
    let at_floor = squeezed.iter().position(|&k| k == DEFAULT_MIN_KBPS);
    assert!(
        at_floor.is_some_and(|f| below.is_some_and(|b| f < b)),
        "the floor first, then below it: {squeezed:?}"
    );
    assert!(
        squeezed.iter().all(|&k| k >= DEEP_FLOOR_KBPS),
        "{squeezed:?}"
    );
    let low = *squeezed.iter().min().unwrap();
    r.run(15.0, |_| 50_000_000, 6);
    assert!(r.last_target() > DEFAULT_MIN_KBPS, "grows back from {low}");
}

#[test]
fn no_target_for_the_first_second_then_the_phones_rate() {
    // The phone keeps 6 Mbit/s from its previous session.
    let mut r = Run::new(BitrateConfig::default(), DEFAULT_MAX_KBPS);
    r.run(3.0, |_| 50_000_000, 6);
    assert!(
        r.targets
            .iter()
            .filter(|&&(t, _)| t < 1_000_000)
            .all(|&(_, k)| k == 0),
        "{:?}",
        &r.targets[..12]
    );
    assert!(r.targets.iter().any(|&(t, k)| t < 1_000_000 && k == 0));
    // Then it continues from what the phone sends, not from 2500.
    let first = r.target_at(1_200_000);
    assert!(first > 5_000, "first target {first}");
    assert_eq!(r.last_target(), DEFAULT_MAX_KBPS);
}

#[test]
fn off_sends_nothing() {
    let mut bc = BitrateControl::new(
        BitrateConfig {
            enabled: false,
            ..BitrateConfig::default()
        },
        0,
    );
    bc.update(2_000_000);
    assert_eq!(bc.poll(2_000_000), None);
    assert_eq!(bc.next_due_us(), None);
    assert_eq!(bc.current_target(), 0);
}

#[test]
fn emitter_repeats_and_sends_cuts_at_once() {
    let mut e = Emitter::new(100_000);
    assert_eq!(e.decide(0, Some(5000)), Some(5000));
    assert_eq!(e.next_due_us(), Some(100_000));
    assert_eq!(e.decide(50_000, Some(5100)), None, "a rise waits");
    assert_eq!(e.decide(60_000, Some(4900)), None, "a 2 % cut waits");
    assert_eq!(e.decide(70_000, Some(4800)), Some(4800), "4 %: at once");
    assert_eq!(e.decide(170_000, Some(4800)), Some(4800), "periodic");
    assert_eq!(e.decide(180_000, None), None);
}

#[test]
fn retransmits_and_reordered_originals() {
    let mut est = Estimator::default();
    let p = |seq: u32, counter: u64, t: u64| DataPacket {
        arrival_us: t,
        tx_counter: counter,
        seq,
        capture_ts: t,
        frame_seq: seq,
        frame_type: FrameType::Audio,
        frag_index: 0,
        frag_count: 1,
        wire_len: 500,
    };
    est.on_data(&p(0, 0, 10_000));
    est.on_data(&p(2, 2, 20_000)); // 1 missing
    assert!((est.loss() - 1.0 / 3.0).abs() < 1e-9);
    // Seq 1 arrives with a lower counter: reordered, not lost.
    est.on_data(&p(1, 1, 21_000));
    assert_eq!(est.loss(), 0.0);
    est.on_data(&p(4, 4, 30_000)); // 3 missing
    // Seq 3 sealed again later: a retransmit, still counted lost.
    est.on_data(&p(3, 9, 40_000));
    assert!(est.loss() > 0.0);
    assert_eq!(est.data_packets(), 5);
}
