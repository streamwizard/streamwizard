// SPDX-License-Identifier: MIT
//! SWIRL-195: a standing queue on either direction of the probe path is
//! not taken for clock offset or drift; real drift and clock steps are
//! still followed.
//!
//! The ingest's probe requests go down to the phone and the replies come
//! back up, so a queue of `q` on the uplink delays only the reply: the
//! sample's RTT grows by `q` and its offset is `q / 2` too low. A downlink
//! queue makes it `q / 2` too high, a queue on both directions leaves the
//! offset alone and only widens the RTT. In every case the RTT shows the
//! queue, so the minimum RTT over a long horizon tells the queued samples
//! apart.

use super::*;

/// Which directions of the probe path queue.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Dir {
    /// Local → peer only (the ingest's probe requests, the downlink).
    Down,
    /// Peer → local only (the replies, the uplink).
    Up,
    Both,
}

/// A standing queue: fills at [`FILL_US_PER_S`] from `start_s` up to
/// `queue_us`, stands, and drains at once after `secs` (a throttle that
/// is lifted: a 1 s queue at 400 kbit/s is 50 kB, gone in 20 ms at
/// 20 Mbit/s).
#[derive(Debug, Clone, Copy)]
struct Squeeze {
    start_s: u64,
    secs: u64,
    queue_us: u64,
    dir: Dir,
}

/// The queue grows by this per second while it fills (a 1 s queue in 2 s).
const FILL_US_PER_S: u64 = 500_000;

impl Squeeze {
    fn end_us(&self) -> u64 {
        (self.start_s + self.secs) * 1_000_000
    }

    /// Queueing delay of a packet that enters the queue at `t`. It
    /// leaves at the drain at the latest (first in, first out).
    fn queue_at(&self, t: u64) -> u64 {
        let start = self.start_s * 1_000_000;
        if t < start || t >= self.end_us() {
            return 0;
        }
        self.queue_us
            .min((t - start) * FILL_US_PER_S / 1_000_000)
            .min(self.end_us() - t)
    }
}

/// 15 ms each way plus 0–2 ms of jitter per direction (the loopback
/// throttle of the real-socket test), with an optional squeeze.
fn squeezed_link(squeeze: Option<Squeeze>, drift_ppm: i64, seed: u64) -> Link {
    let mut link = Link::constant(0, 0);
    link.rng = Rng(seed);
    link.drift_ppm = drift_ppm;
    link.delay = Box::new(move |t, rng| {
        // The harness's `(up, down)` is (request, reply): the request
        // goes down to the phone, the reply comes up.
        let mut request = 15_000 + rng.below(2_000);
        let mut reply = 15_000 + rng.below(2_000);
        if let Some(sq) = squeeze {
            // The request queues when it is sent, the reply when the
            // peer sends it.
            if sq.dir != Dir::Up {
                request += sq.queue_at(t);
            }
            if sq.dir != Dir::Down {
                reply += sq.queue_at(t + request);
            }
        }
        (request, reply)
    });
    link
}

/// What a squeeze did to the estimate.
#[derive(Debug)]
struct Outcome {
    /// Largest change of the estimate error against its value right
    /// before the squeeze, from the squeeze start until 60 s after it.
    shift_us: u64,
    /// The same change 60 s after the squeeze.
    shift_after_us: u64,
    /// Largest fitted-drift error over that time, ppm.
    drift_error_ppm: f64,
    /// Largest estimate error after the first 30 s, over the whole run.
    max_error_us: u64,
    resets: u64,
}

fn squeeze_run(squeeze: Squeeze, drift_ppm: i64, seed: u64) -> Outcome {
    let mut link = squeezed_link(Some(squeeze), drift_ppm, seed);
    let mut sync = ClockSync::new();
    let total_s = squeeze.start_s + squeeze.secs + 60;
    let points = run(&mut link, &mut sync, 0, total_s);
    let start = squeeze.start_s * 1_000_000;
    let before = points
        .iter()
        .rev()
        .find(|p| p.t < start)
        .expect("synced before the squeeze")
        .error_us;
    let span: Vec<&Point> = points.iter().filter(|p| p.t >= start).collect();
    let shift_us = span
        .iter()
        .map(|p| p.error_us.abs_diff(before))
        .max()
        .unwrap_or(0);
    let shift_after_us = span.last().unwrap().error_us.abs_diff(before);
    let drift_error_ppm = span
        .iter()
        .map(|p| (p.drift_ppm - drift_ppm as f64).abs())
        .fold(0.0, f64::max);
    let settled: Vec<Point> = points
        .iter()
        .copied()
        .filter(|p| p.t > 30_000_000)
        .collect();
    Outcome {
        shift_us,
        shift_after_us,
        drift_error_ppm,
        max_error_us: max_abs_error(&settled),
        resets: sync.stats().resets,
    }
}

fn check_queue(dir: Dir) {
    for queue_us in [1_000_000, 2_000_000] {
        for secs in [25, 120] {
            for seed in 1..=3 {
                let sq = Squeeze {
                    start_s: 120,
                    secs,
                    queue_us,
                    dir,
                };
                let o = squeeze_run(sq, 0, seed);
                eprintln!(
                    "{dir:?} queue {} s for {secs} s, seed {seed}: offset moved {:.2} ms \
                     (60 s after: {:.2} ms), drift error {:.1} ppm, resets {}",
                    queue_us / 1_000_000,
                    o.shift_us as f64 / 1e3,
                    o.shift_after_us as f64 / 1e3,
                    o.drift_error_ppm,
                    o.resets
                );
                assert!(o.shift_us <= 5_000, "{sq:?} seed {seed}: {o:?}");
                assert!(o.drift_error_ppm <= 20.0, "{sq:?} seed {seed}: {o:?}");
                assert_eq!(o.resets, 0, "{sq:?} seed {seed}: {o:?}");
            }
        }
    }
}

#[test]
fn uplink_queue_does_not_move_the_offset() {
    check_queue(Dir::Up);
}

#[test]
fn downlink_queue_does_not_move_the_offset() {
    check_queue(Dir::Down);
}

#[test]
fn symmetric_queue_does_not_move_the_offset() {
    check_queue(Dir::Both);
}

#[test]
fn drift_is_followed_with_and_without_a_squeeze() {
    for ppm in [80, 500, -300] {
        for squeeze in [false, true] {
            let sq = Squeeze {
                start_s: 120,
                // Without a squeeze: a queue of 0.
                secs: 120,
                queue_us: if squeeze { 1_000_000 } else { 0 },
                dir: Dir::Up,
            };
            let o = squeeze_run(sq, ppm, 7);
            eprintln!(
                "{ppm} ppm, squeeze {squeeze}: max error {:.2} ms, offset moved {:.2} ms, \
                 drift error {:.1} ppm",
                o.max_error_us as f64 / 1e3,
                o.shift_us as f64 / 1e3,
                o.drift_error_ppm
            );
            assert!(o.max_error_us <= 1_000, "{ppm} ppm {squeeze}: {o:?}");
            assert!(o.drift_error_ppm <= 10.0, "{ppm} ppm {squeeze}: {o:?}");
            assert_eq!(o.resets, 0);
        }
    }
}

/// Time from a peer clock step at `step_s` to the window restart, µs.
fn step_detection(step_us: i64, squeeze: Option<Squeeze>, step_s: u64) -> (u64, Vec<Point>) {
    let mut link = squeezed_link(squeeze, 50, 11);
    link.step = Some((step_s * 1_000_000, step_us));
    let mut sync = ClockSync::new();
    let total = squeeze.map_or(step_s + 60, |s| s.start_s + s.secs + 60);
    let points = run(&mut link, &mut sync, 0, total);
    assert_eq!(sync.stats().resets, 1, "step {step_us}: {:?}", sync.stats());
    let at = points.iter().find(|p| p.resets == 1).expect("restarted").t;
    (at - step_s * 1_000_000, points)
}

#[test]
fn clock_steps_are_detected_as_before() {
    // 8 replies of 250 ms after the step plus one round trip.
    let limit = STEP_CONFIRM_SAMPLES as u64 * INTERVAL_US + 40_000;
    for step in [200_000i64, -200_000, 2_000_000, -2_000_000] {
        let (took, points) = step_detection(step, None, 120);
        eprintln!(
            "step {} ms: restarted after {:.3} s",
            step / 1000,
            took as f64 / 1e6
        );
        assert!(took <= limit, "step {step}: {took} µs");
        let fixed: Vec<Point> = points
            .iter()
            .copied()
            .filter(|p| p.t > 120_000_000 + took)
            .collect();
        assert!(max_abs_error(&fixed) <= 1_000, "step {step}");
    }
}

#[test]
fn clock_steps_during_a_standing_queue() {
    // A 1 s uplink queue from 100 s to 220 s, the step at 160 s. A step
    // larger than the queued samples' bound (rtt / 2 ≈ 0.5 s) is seen at
    // once; a smaller one hides in it and is seen when the queue drains.
    let sq = Squeeze {
        start_s: 100,
        secs: 120,
        queue_us: 1_000_000,
        dir: Dir::Up,
    };
    let limit = STEP_CONFIRM_SAMPLES as u64 * INTERVAL_US + 1_100_000;
    for step in [2_000_000i64, -2_000_000] {
        let (took, points) = step_detection(step, Some(sq), 160);
        eprintln!(
            "step {} ms in a 1 s queue: restarted after {:.3} s",
            step / 1000,
            took as f64 / 1e6
        );
        assert!(took <= limit, "step {step}: {took} µs");
        // Right once the queue is gone.
        let fixed: Vec<Point> = points
            .iter()
            .copied()
            .filter(|p| p.t > sq.end_us() + 1_000_000)
            .collect();
        assert!(max_abs_error(&fixed) <= 1_000, "step {step}");
    }
    // +200 ms against the −0.5 s the uplink queue puts on the samples
    // stays within their bound until the drain; −200 ms adds to it and is
    // seen at once.
    for step in [200_000i64, -200_000] {
        let (took, points) = step_detection(step, Some(sq), 160);
        let at = 160_000_000 + took;
        eprintln!(
            "step {} ms in a 1 s queue: restarted {:.3} s after the step, {:.3} s after the drain",
            step / 1000,
            took as f64 / 1e6,
            at as f64 / 1e6 - sq.end_us() as f64 / 1e6
        );
        assert!(
            at <= sq.end_us() + STEP_CONFIRM_SAMPLES as u64 * INTERVAL_US + 40_000,
            "step {step}: restarted at {} s",
            at as f64 / 1e6
        );
        let fixed: Vec<Point> = points
            .iter()
            .copied()
            .filter(|p| p.t > at.max(sq.end_us()) + 1_000_000)
            .collect();
        assert!(max_abs_error(&fixed) <= 1_000, "step {step}");
    }
}

#[test]
fn session_that_starts_in_a_queue() {
    // A 1 s uplink queue for the first 30 s: the estimate is 0.5 s off
    // (it cannot know), and right as soon as the queue drains: a lower
    // minimum RTT is used at once.
    let mut link = squeezed_link(None, 80, 5);
    link.delay = Box::new(|t, rng| {
        // (request, reply); the reply queues on the uplink.
        let request = 15_000 + rng.below(2_000);
        let q = 1_000_000u64.min(30_000_000u64.saturating_sub(t + request));
        (request, 15_000 + rng.below(2_000) + q)
    });
    let mut sync = ClockSync::new();
    let points = run(&mut link, &mut sync, 0, 120);
    let fixed: Vec<Point> = points
        .iter()
        .copied()
        .filter(|p| p.t > 30_500_000)
        .collect();
    let err = max_abs_error(&fixed);
    eprintln!("started in a queue: max error {err} µs after the drain");
    assert!(err <= 1_000, "{err}");
    assert_eq!(sync.stats().resets, 0);
}

#[test]
fn slowly_building_queue_moves_the_offset_by_the_margin_at_most() {
    // An uplink queue that grows by 10, 1 or 0.5 ms/s for 100 s, then
    // drains. A queue that grows slower than the trust margin
    // (`min RTT / 4` = 8 ms here) per 10 s is trusted as it goes, with a
    // falling weight, until the recent minimum is the margin above the
    // floor; from then on the line is held. So it moves the offset by
    // about the margin at most (0.5 ms/s: ~7 ms, with a drift error of
    // ~60 ppm while it does); before SWIRL-195 it was followed without
    // bound (half the queue).
    for us_per_s in [10_000u64, 1_000, 500] {
        for seed in 1..=3 {
            let mut link = squeezed_link(None, 80, seed);
            link.delay = Box::new(move |t, rng| {
                let request = 15_000 + rng.below(2_000);
                let sent = t + request;
                let (start, end) = (120_000_000u64, 220_000_000u64);
                let q = if (start..end).contains(&sent) {
                    ((sent - start) * us_per_s / 1_000_000).min(end - sent)
                } else {
                    0
                };
                (request, 15_000 + rng.below(2_000) + q)
            });
            let mut sync = ClockSync::new();
            let points = run(&mut link, &mut sync, 0, 300);
            let before = points
                .iter()
                .rev()
                .find(|p| p.t < 120_000_000)
                .unwrap()
                .error_us;
            let shift = points
                .iter()
                .filter(|p| p.t >= 120_000_000)
                .map(|p| p.error_us.abs_diff(before))
                .max()
                .unwrap();
            let drift = points
                .iter()
                .filter(|p| p.t >= 120_000_000)
                .map(|p| (p.drift_ppm - 80.0).abs())
                .fold(0.0, f64::max);
            eprintln!(
                "queue growing {:.1} ms/s, seed {seed}: offset moved {:.2} ms, drift error \
                 {drift:.1} ppm",
                us_per_s as f64 / 1e3,
                shift as f64 / 1e3
            );
            assert!(shift <= 8_000, "{us_per_s} µs/s seed {seed}: {shift} µs");
            assert!(drift <= 80.0, "{us_per_s} µs/s seed {seed}: {drift} ppm");
            assert_eq!(sync.stats().resets, 0);
        }
    }
}
