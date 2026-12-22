use super::*;
use FeedHealth::*;

const FRAME: Duration = Duration::from_millis(33);

/// Drives a machine on a simulated clock: video at 30 fps while on, the
/// session timer every 10 ms while off. Records every transition with its
/// time (ms since the start).
struct Sim {
    m: FeedOutage,
    t0: Instant,
    now: Instant,
    log: Vec<(u64, Transition)>,
}

impl Sim {
    fn new(th: OutageThresholds) -> Self {
        let t0 = Instant::now();
        Sim {
            m: FeedOutage::new(th),
            t0,
            now: t0,
            log: Vec::new(),
        }
    }

    fn ms(&self, at: Instant) -> u64 {
        at.duration_since(self.t0).as_millis() as u64
    }

    fn step(&mut self, video: bool) {
        let at = self.ms(self.now);
        for t in self.m.advance(self.now, video) {
            self.log.push((at, t));
        }
    }

    /// Video for `d`.
    fn on(&mut self, d: Duration) {
        let end = self.now + d;
        while self.now < end {
            self.step(true);
            self.now += FRAME;
        }
    }

    /// No video for `d` (timer ticks only).
    fn off(&mut self, d: Duration) {
        let end = self.now + d;
        while self.now < end {
            self.step(false);
            self.now += Duration::from_millis(10);
        }
    }

    fn path(&self) -> Vec<(FeedHealth, FeedHealth)> {
        self.log.iter().map(|(_, t)| (t.from, t.to)).collect()
    }
}

fn s(ms: u64) -> Duration {
    Duration::from_millis(ms)
}

#[test]
fn nothing_before_the_first_video() {
    let mut m = FeedOutage::new(OutageThresholds::default());
    let t = Instant::now();
    assert_eq!(m.health(), None);
    assert_eq!(m.next_due(), None);
    assert!(m.advance(t + s(10_000), false).is_empty());
    assert_eq!(m.on_video(t + s(10_000)), None);
    assert_eq!(m.health(), Some(Live));
}

#[test]
fn short_dropouts_never_go_down() {
    for gap in [300, 1000] {
        let mut sim = Sim::new(OutageThresholds::default());
        sim.on(s(2000));
        sim.off(s(gap));
        sim.on(s(1000));
        let want: Vec<_> = if gap >= 500 {
            vec![(Live, Degraded), (Degraded, Live)]
        } else {
            vec![]
        };
        assert_eq!(sim.path(), want, "gap {gap} ms");
        assert_eq!(sim.m.health(), Some(Live));
    }
}

#[test]
fn long_outages_go_down_and_come_back() {
    for gap in [10_000u64, 50_000] {
        let mut sim = Sim::new(OutageThresholds::default());
        sim.on(s(1000));
        let lv = sim.ms(sim.now - FRAME);
        sim.off(s(gap));
        let back = sim.ms(sim.now);
        sim.on(s(3000));
        assert_eq!(
            sim.path(),
            [
                (Live, Degraded),
                (Degraded, Down),
                (Down, Recovering),
                (Recovering, Live)
            ],
            "gap {gap} ms"
        );
        let at: Vec<u64> = sim.log.iter().map(|(t, _)| *t).collect();
        // Off: the timer ticks every 10 ms; on: a frame every 33 ms.
        assert!(at[0] >= lv + 500 && at[0] < lv + 510, "{at:?}");
        assert!(at[1] >= lv + 3000 && at[1] < lv + 3010, "{at:?}");
        assert_eq!(at[2], back);
        assert!(at[3] >= back + 2000 && at[3] < back + 2033, "{at:?}");
        let lasted: Vec<u64> = sim
            .log
            .iter()
            .map(|(_, t)| t.lasted.as_millis() as u64)
            .collect();
        assert_eq!(lasted[0], 500);
        assert_eq!(lasted[1], 3000);
        assert!(lasted[2] >= gap && lasted[2] < gap + 50, "{lasted:?}");
        assert_eq!(lasted[3], 2000);
    }
}

#[test]
fn flapping_gives_one_down_and_one_live() {
    let mut sim = Sim::new(OutageThresholds::default());
    sim.on(s(1000));
    sim.off(s(5000));
    for _ in 0..10 {
        sim.on(s(1000));
        sim.off(s(1000));
    }
    let flapped = sim.log.len();
    sim.on(s(1900));
    assert_eq!(
        sim.m.health(),
        Some(Recovering),
        "not back before back_after"
    );
    sim.on(s(200));
    assert_eq!(sim.m.health(), Some(Live));
    let path = sim.path();
    let downs_from_live = path
        .iter()
        .filter(|(f, t)| *t == Down && *f != Recovering)
        .count();
    assert_eq!(downs_from_live, 1, "{path:?}");
    assert_eq!(
        path.iter().filter(|(_, t)| *t == Live).count(),
        1,
        "{path:?}"
    );
    // Down ↔ Recovering toggles on each flap, never Degraded after Down.
    let toggles = &path[2..flapped];
    assert_eq!(toggles.len(), 20, "{path:?}");
    for (i, p) in toggles.iter().enumerate() {
        let want = if i % 2 == 0 {
            (Down, Recovering)
        } else {
            (Recovering, Down)
        };
        assert_eq!(*p, want, "{path:?}");
    }
    assert_eq!(path.last(), Some(&(Recovering, Live)));
}

#[test]
fn back_after_zero_goes_live_at_the_first_frame() {
    let th = OutageThresholds {
        back_after: Duration::ZERO,
        ..OutageThresholds::default()
    };
    let mut sim = Sim::new(th);
    sim.on(s(1000));
    sim.off(s(4000));
    sim.on(s(100));
    assert_eq!(
        sim.path(),
        [(Live, Degraded), (Degraded, Down), (Down, Live)]
    );
}

#[test]
fn thresholds_are_inclusive() {
    let th = OutageThresholds::default();
    let t = Instant::now();
    let mut m = FeedOutage::new(th);
    m.on_video(t);
    assert_eq!(m.poll(t + th.degraded_after - s(1)), None);
    let d = m.poll(t + th.degraded_after).unwrap();
    assert_eq!(
        (d.from, d.to, d.lasted),
        (Live, Degraded, th.degraded_after)
    );
    assert_eq!(m.poll(t + th.down_after - s(1)), None);
    let d = m.poll(t + th.down_after).unwrap();
    assert_eq!((d.from, d.to), (Degraded, Down));
    let back = t + s(5000);
    m.on_video(back);
    assert_eq!(m.health(), Some(Recovering));
    m.on_video(back + th.back_after - s(1));
    assert_eq!(m.poll(back + th.back_after - s(1)), None);
    assert_eq!(m.poll(back + th.back_after).map(|t| t.to), Some(Live));
    // A gap of exactly degraded_after while recovering is Down.
    let mut m = FeedOutage::new(th);
    m.on_video(t);
    m.advance(t + s(4000), true);
    assert_eq!(m.health(), Some(Recovering));
    let p = m.poll(t + s(4000) + th.degraded_after).unwrap();
    assert_eq!((p.from, p.to), (Recovering, Down));
}

#[test]
fn a_gap_missed_by_the_timer_still_counts() {
    // Video comes back after 4 s and the timer never ran in between.
    let t = Instant::now();
    let mut m = FeedOutage::new(OutageThresholds::default());
    m.on_video(t);
    let path: Vec<_> = m
        .advance(t + s(4000), true)
        .into_iter()
        .map(|t| (t.from, t.to))
        .collect();
    assert_eq!(
        path,
        [(Live, Degraded), (Degraded, Down), (Down, Recovering)]
    );
}

#[test]
fn new_thresholds_keep_the_state() {
    let t = Instant::now();
    let mut m = FeedOutage::new(OutageThresholds::default());
    m.on_video(t);
    m.advance(t + s(600), false);
    assert_eq!(m.health(), Some(Degraded));
    m.set_thresholds(OutageThresholds {
        down_after: s(10_000),
        ..OutageThresholds::default()
    });
    assert_eq!(m.health(), Some(Degraded));
    assert!(m.advance(t + s(5000), false).is_empty());
    assert_eq!(m.next_due(), Some(t + s(10_000)));
}

#[test]
fn lookup_thresholds() {
    let d = OutageThresholds::default();
    assert_eq!(OutageThresholds::from_lookup(None, None, None), Ok(d));
    assert_eq!(
        OutageThresholds::from_lookup(Some(1000), Some(5000), Some(0)),
        Ok(OutageThresholds {
            degraded_after: s(1000),
            down_after: s(5000),
            back_after: Duration::ZERO,
        })
    );
    // Only one given: the others default.
    assert_eq!(
        OutageThresholds::from_lookup(None, Some(4000), None).map(|t| t.down_after),
        Ok(s(4000))
    );
    for (deg, down, back) in [
        (Some(99), None, None),
        (Some(10_001), Some(20_000), None),
        (Some(3000), None, None), // down (default 3000) not above degraded
        (None, Some(500), None),
        (None, Some(60_001), None),
        (None, None, Some(60_001)),
    ] {
        assert!(
            OutageThresholds::from_lookup(deg, down, back).is_err(),
            "{deg:?} {down:?} {back:?}"
        );
    }
    assert!(OutageThresholds::from_lookup(Some(100), Some(60_000), Some(60_000)).is_ok());
    assert!(OutageThresholds::from_lookup(Some(10_000), Some(10_001), None).is_ok());
}
