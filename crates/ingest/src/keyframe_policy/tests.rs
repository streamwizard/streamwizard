use super::*;

/// The tests' 800 ms budget on loopback.
const LAG: Lag = Lag {
    budget: Duration::from_millis(800),
    rtt: Duration::ZERO,
};

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

struct Sim {
    t0: Instant,
    p: KeyframePolicy,
}

impl Sim {
    fn new(cfg: PolicyConfig) -> Self {
        Self {
            t0: Instant::now(),
            p: KeyframePolicy::new(cfg),
        }
    }

    fn at(&self, t: u64) -> Instant {
        self.t0 + ms(t)
    }

    /// Video at 30 fps (a frame every 33 ms from `from`) up to `to` ms;
    /// the frame that covers each of `keys` is a keyframe.
    fn video(&mut self, from: u64, to: u64, keys: &[u64]) {
        let mut t = from;
        while t < to {
            let key = keys.iter().any(|&k| (t..t + 33).contains(&k));
            let at = self.at(t);
            self.p.video_frame(at, key);
            t += 33;
        }
    }

    fn poll(&mut self, t: u64) -> bool {
        let at = self.at(t);
        self.p.poll(at, true, true, LAG)
    }
}

/// Keyframes every `gop` ms from 0 up to `to`.
fn regular(gop: u64, to: u64) -> Vec<u64> {
    (0..to).step_by(gop as usize).collect()
}

#[test]
fn estimate_from_regular_keyframes() {
    let mut s = Sim::new(PolicyConfig::default());
    assert_eq!(s.p.estimate(), None);
    assert_eq!(s.p.interval(), ms(1000), "the floor until known");
    s.video(0, 2100, &regular(2000, 2100));
    let e = s.p.estimate().expect("one gap");
    assert!((ms(1950)..=ms(2050)).contains(&e), "{e:?}");
    assert_eq!(s.p.interval(), e);
    // A GOP under the floor: requests keep the floor.
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 3000, &regular(500, 3000));
    assert!(s.p.estimate().unwrap() < ms(600));
    assert_eq!(s.p.interval(), ms(1000));
}

#[test]
fn requested_keyframes_do_not_shrink_the_estimate() {
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 4100, &regular(2000, 4100));
    assert!(s.p.estimate().unwrap() >= ms(1950));
    // A request at 4.3 s: its keyframe comes 800 ms later, between
    // two regular ones (an encoder that keeps its GOP), and once more
    // at 8.3 s.
    assert!(s.poll(4300));
    s.video(4100, 8300, &[5100, 6000, 8000]);
    assert!(s.poll(8300));
    s.video(8300, 16_100, &[9100, 10_000, 12_000, 14_000, 16_000]);
    let e = s.p.estimate().unwrap();
    assert!(e >= ms(1950), "4-5.1 s was ours, 5.1-6 s is short: {e:?}");
    // Only requested keyframes for a while (wishes on another feed, so
    // the regular schedule does not hold them): the estimate stays.
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 2100, &[0, 2000]);
    for k in 0..6u64 {
        let t = 2100 + k * 2100;
        assert!(s.p.poll(s.at(t), true, false, LAG), "request {k}");
        s.video(t, t + 2100, &[t + 800]);
    }
    assert!(s.p.estimate().unwrap() >= ms(1950));
    // The phone's own extra keyframe (a scene cut) is not ours: its
    // gaps count, but the maximum keeps the interval.
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 9000, &[0, 2000, 4000, 4700, 6000, 8000]);
    assert!(s.p.estimate().unwrap() >= ms(1950));
}

#[test]
fn encoder_restarting_its_gop_at_a_request_is_measured() {
    // The gap from a requested keyframe to the next regular one is the
    // interval when the encoder restarts its GOP there.
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 600, &[0]);
    assert!(s.poll(600));
    // Requested at 1.4 s, then every 2 s from there.
    s.video(600, 7500, &[1400, 3400, 5400, 7400]);
    let e = s.p.estimate().expect("measured");
    assert!((ms(1950)..=ms(2050)).contains(&e), "{e:?}");
}

#[test]
fn losses_and_pauses_are_not_measured() {
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 2100, &[0, 2000]);
    // The keyframe at 4 s is lost: the next one comes 4 s later.
    s.video(2100, 3000, &[]);
    s.p.video_loss();
    s.video(3000, 6100, &[6000]);
    assert!(s.p.estimate().unwrap() < ms(2100), "the 4 s gap had a loss");
    // Video pauses for 3 s (no frames, no loss): not measured either.
    s.video(6100, 7000, &[]);
    s.video(10_000, 12_100, &[12_000]);
    assert!(s.p.estimate().unwrap() < ms(2100), "the 6 s gap paused");
    // Gaps over 10 s are not measured at all.
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 12_100, &[0, 12_000]);
    assert_eq!(s.p.estimate(), None);
}

#[test]
fn one_request_per_interval() {
    let mut s = Sim::new(PolicyConfig::default());
    // Unknown interval: the 1 s floor; then the first request's
    // keyframe is still expected (until 1.1 s).
    assert!(s.poll(0));
    assert!(!s.poll(500));
    assert!(!s.poll(999));
    assert_eq!(s.p.due(s.at(500), LAG, true), s.at(1100));
    assert!(!s.poll(1099));
    assert!(s.poll(1100));
    // A keyframe ends the wait for the request's keyframe; the floor
    // stays.
    let mut s = Sim::new(PolicyConfig::default());
    assert!(s.poll(0));
    s.p.video_frame(s.at(400), true);
    assert_eq!(s.p.due(s.at(500), LAG, true), s.at(1000));
    // Known 3 s interval: one per 3 s (a wish on another feed, so the
    // regular keyframe does not hold it).
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 3100, &[0, 3000]);
    let e = s.p.estimate().unwrap();
    assert!(s.p.poll(s.at(3200), true, false, LAG), "early in the GOP");
    let t = s.at(3200) + e;
    assert!(!s.p.poll(t - ms(1), true, false, LAG));
    assert!(s.p.poll(t, true, false, LAG));
}

#[test]
fn skip_when_the_regular_keyframe_is_due() {
    // Keyframes at 0 and 1.98 s (the frame grid); the next regular one
    // is due one estimate later.
    let base = || {
        let mut s = Sim::new(PolicyConfig::default());
        s.video(0, 2100, &[0, 2000]);
        let e = s.p.estimate().unwrap();
        let regular = s.at(1980) + e;
        (s, e, regular)
    };
    // Early in the GOP: the requested keyframe shows before the
    // regular one.
    let (mut s, _, regular) = base();
    let early = regular - LAG.shows_after() - ms(1);
    assert!(s.p.poll(early, true, true, LAG));
    // Later in the GOP: the regular keyframe comes first; the wish is
    // held until the regular one is overdue.
    let (mut s, e, regular) = base();
    let late = regular - LAG.shows_after();
    assert!(!s.p.poll(late, true, true, LAG));
    let overdue = regular + overdue_grace(e);
    assert_eq!(s.p.due(late, LAG, true), overdue);
    // The regular keyframe comes: the session drops the wish; counted.
    s.p.video_frame(regular, true);
    assert_eq!(s.p.stats().skipped, 1);
    assert!(!s.p.poll(regular + ms(10), false, true, LAG));
    // The RTT counts: with 300 ms more the early wish is held too.
    let (mut s, _, regular) = base();
    let slow = Lag {
        rtt: ms(300),
        ..LAG
    };
    let early = regular - LAG.shows_after() - ms(1);
    assert!(!s.p.poll(early, true, true, slow));
    // A wish for another feed is not held by feed 0's schedule.
    let (mut s, _, regular) = base();
    let late = regular - LAG.shows_after();
    assert!(s.p.poll(late, true, false, LAG));
    assert_eq!(s.p.stats().skipped, 0);
}

#[test]
fn overdue_regular_keyframe_voids_the_prediction() {
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 2100, &[0, 2000]);
    let e = s.p.estimate().unwrap();
    let regular = s.at(1980) + e;
    let wish = regular - ms(300);
    assert!(!s.p.poll(wish, true, true, LAG));
    let overdue = regular + overdue_grace(e);
    // The deadline is the overdue instant, and polling there sends:
    // a held wish never spins and is never lost.
    assert_eq!(s.p.due(wish, LAG, true), overdue);
    assert!(!s.p.poll(overdue - ms(1), true, true, LAG));
    assert!(s.p.poll(overdue, true, true, LAG));
    assert_eq!(s.p.stats().skipped, 0);
}

#[test]
fn due_is_stable_at_its_own_deadline() {
    // From any state: `due` is never before now, and a poll at `due`
    // sends.
    let mut s = Sim::new(PolicyConfig::default());
    s.video(0, 4100, &[0, 2000, 4000]);
    assert!(s.poll(4200));
    for t in (4200..9000).step_by(37) {
        let now = s.at(t);
        for main_only in [true, false] {
            let d = s.p.due(now, LAG, main_only);
            assert!(d >= now);
            let mut copy = KeyframePolicy {
                joins: HashMap::new(),
                gaps: s.p.gaps.clone(),
                ..KeyframePolicy::new(s.p.cfg)
            };
            copy.last_key = s.p.last_key;
            copy.last_request = s.p.last_request;
            copy.in_flight = s.p.in_flight;
            assert!(copy.poll(d, true, main_only, LAG), "t {t}");
        }
        let key = t % 2000 < 37;
        s.p.video_frame(now, key);
    }
}

#[test]
fn join_budget_per_key() {
    let mut s = Sim::new(PolicyConfig::default());
    for i in 0..3 {
        assert!(s.p.join("out-1", s.at(i * 100)), "burst {i}");
    }
    assert!(!s.p.join("out-1", s.at(300)));
    assert!(s.p.join("out-2", s.at(300)), "another key has its own");
    assert!(!s.p.join("out-1", s.at(19_999)));
    assert!(s.p.join("out-1", s.at(20_000)), "one per 20 s");
    assert!(!s.p.join("out-1", s.at(20_100)));
    // Two minutes idle refill the burst, not more.
    for _ in 0..3 {
        assert!(s.p.join("out-1", s.at(140_000)));
    }
    assert!(!s.p.join("out-1", s.at(140_000)));
    let st = s.p.stats();
    assert_eq!((st.joins, st.joins_over_budget), (8, 4));
    // No limit with a zero refill; no joins with a zero burst.
    let mut free = KeyframePolicy::new(PolicyConfig {
        join_refill: Duration::ZERO,
        ..PolicyConfig::default()
    });
    assert!((0..100).all(|_| free.join("k", s.t0)));
    let mut none = KeyframePolicy::new(PolicyConfig {
        join_burst: 0,
        ..PolicyConfig::default()
    });
    assert!(!none.join("k", s.t0));
}

#[test]
fn repair_does_not_use_the_join_budget() {
    let mut s = Sim::new(PolicyConfig::default());
    for i in 0..10 {
        s.p.join("out-1", s.at(i));
    }
    assert!(!s.p.join("out-1", s.at(10)));
    // A repair wish (no join) still goes out, under the other rules.
    assert!(s.poll(20));
    assert!(!s.poll(500), "one per interval for repair too");
}

#[test]
fn join_keys_are_bounded_and_not_logged() {
    let mut s = Sim::new(PolicyConfig::default());
    for i in 0..1000 {
        let key = format!("key-{i}");
        s.p.join(&key, s.at(i * 30_000));
    }
    assert!(s.p.joins.len() <= MAX_JOIN_KEYS + 1);
    assert!(!format!("{:?}", s.p).contains("key-"));
}

/// The ticket's churn in simulated time (1 ms steps): an SRT caller on
/// one output key reconnects every 100 ms for `secs` against a phone
/// with a 2 s GOP that answers a request with a keyframe
/// `lag.shows_after()` later (keeping its GOP). Returns when the
/// requests went out (ms).
pub(crate) fn churn(cfg: PolicyConfig, lag: Lag, secs: u64) -> Vec<u64> {
    let mut s = Sim::new(cfg);
    let mut wish = false;
    let mut answers: Vec<u64> = Vec::new();
    let mut sent = Vec::new();
    let gop = 2000;
    let after = lag.shows_after().as_millis() as u64;
    for t in 0..secs * 1000 {
        if t % 33 == 0 {
            let key = t % gop < 33 || answers.iter().any(|&a| (t..t + 33).contains(&a));
            s.p.video_frame(s.at(t), key);
            if key {
                // The session drops its wishes at a keyframe.
                wish = false;
            }
        }
        if t % 100 == 0 && s.p.join("out-1", s.at(t)) {
            wish = true;
        }
        if s.p.poll(s.at(t), wish, true, lag) {
            wish = false;
            sent.push(t);
            answers.push(t + after);
        }
    }
    sent
}

#[test]
fn caller_churn_is_bounded() {
    let secs = 60;
    let unlimited = PolicyConfig {
        join_refill: Duration::ZERO,
        ..PolicyConfig::default()
    };
    // Without the join budget: at most one request per second (the
    // floor) while the interval is unknown (the first keyframes are
    // ours), then at most one per interval (2 s).
    let sent = churn(unlimited, LAG, secs);
    eprintln!("no join budget, 800 ms: {sent:?}");
    assert!(!sent.is_empty());
    for w in sent.windows(2) {
        assert!(w[1] - w[0] >= 1000, "{sent:?}");
        if w[0] >= 10_000 {
            assert!(w[1] - w[0] >= 1950, "{sent:?}");
        }
    }
    let late = sent.iter().filter(|&&t| t >= 10_000).count() as u64;
    assert!(late <= (secs - 10) / 2 + 1, "{sent:?}");
    // With it (3, then one per 20 s): at most 3 + 60 / 20 = 6.
    let sent = churn(PolicyConfig::default(), LAG, secs);
    eprintln!("join budget, 800 ms: {sent:?}");
    assert!(sent.len() as u64 <= 3 + secs / 20, "{sent:?}");
    // With the app's 2 s budget the regular keyframe always comes
    // first: no request once the interval is known.
    let app = Lag {
        budget: ms(2000),
        rtt: ms(50),
    };
    let sent = churn(unlimited, app, secs);
    eprintln!("no join budget, 2 s: {sent:?}");
    assert!(sent.iter().all(|&t| t < 10_000), "{sent:?}");
    assert!(sent.len() <= 5, "{sent:?}");
}
