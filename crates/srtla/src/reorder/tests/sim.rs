//! Multi-link runs on a fake clock: packets sent at a fixed rate over links
//! with given delays, fed to the buffer in arrival order, `pop_ready` called
//! at every deadline as an I/O loop would.

use super::*;

struct Arrival {
    at: Duration,
    link: LinkId,
    seq: u32,
}

/// Packet `i` (sequence `start + i`) is sent at `i * gap` over the link and
/// delay `path(i, sent)` gives; `None` loses it.
fn schedule(
    n: u32,
    start: u32,
    gap: Duration,
    path: impl Fn(u32, Duration) -> Option<(LinkId, Duration)>,
) -> Vec<Arrival> {
    let mut v: Vec<_> = (0..n)
        .filter_map(|i| {
            let sent = gap * i;
            path(i, sent).map(|(link, delay)| Arrival {
                at: sent + delay,
                link,
                seq: start.wrapping_add(i) & SEQ_MASK,
            })
        })
        .collect();
    v.sort_by_key(|a| a.at);
    v
}

/// Alternate A (`da`) and B (`db`).
fn alternate(da: Duration, db: Duration) -> impl Fn(u32, Duration) -> Option<(LinkId, Duration)> {
    move |i, _| Some(if i % 2 == 0 { (A, da) } else { (B, db) })
}

struct Run {
    /// (release time, seq) in the order libsrt gets them.
    out: Vec<(Duration, u32)>,
    /// Stats after each arrival.
    snaps: Vec<(Duration, ReorderStats)>,
}

impl Run {
    fn seqs(&self) -> Vec<u32> {
        self.out.iter().map(|&(_, s)| s).collect()
    }

    fn at(&self, t: Duration) -> ReorderStats {
        self.snaps.iter().rev().find(|(at, _)| *at <= t).unwrap().1
    }

    fn released(&self, seq: u32) -> Duration {
        self.out.iter().find(|&&(_, s)| s == seq).unwrap().0
    }
}

fn run(b: &mut ReorderBuffer, arrivals: Vec<Arrival>) -> Run {
    let base = Instant::now();
    let mut r = Run {
        out: Vec::new(),
        snaps: Vec::new(),
    };
    let drain = |b: &mut ReorderBuffer, now: Instant, out: &mut Vec<_>| {
        out.extend(
            b.pop_ready(now)
                .into_iter()
                .map(|p| (now - base, seq_of(&p))),
        );
    };
    for a in arrivals {
        let now = base + a.at;
        while let Some(d) = b.next_deadline().filter(|&d| d <= now) {
            drain(b, d, &mut r.out);
            assert_ne!(b.next_deadline(), Some(d), "no progress at {d:?}");
        }
        if let Pushed::PassThrough(p) = b.push(now, a.link, data(a.seq)) {
            r.out.push((a.at, seq_of(&p)));
        }
        drain(b, now, &mut r.out);
        r.snaps.push((a.at, b.stats()));
    }
    let end = base + r.snaps.last().map_or(Duration::ZERO, |s| s.0) + Duration::from_secs(10);
    drain(b, end, &mut r.out);
    r
}

#[test]
fn two_links_20_80_come_out_in_order_without_timeouts() {
    let mut b = buf();
    let r = run(&mut b, schedule(2000, 0, MS, alternate(20 * MS, 80 * MS)));
    assert_eq!(r.seqs(), (0..2000).collect::<Vec<_>>());
    let s = r.snaps.last().unwrap().1;
    assert_eq!(
        (s.released_by_timeout, s.skipped, s.late, s.duplicates),
        (0, 0, 0, 0)
    );
    assert_eq!(s.held_now, 0);
    assert!(s.held > 900, "held {}", s.held);
    // 59 ms lateness of B × 1.25 + 5 ms.
    assert_eq!(s.hold, Duration::from_micros(78_750));
}

#[test]
fn real_loss_is_given_up_after_the_hold() {
    let mut b = buf();
    let fwd = alternate(20 * MS, 80 * MS);
    let r = run(
        &mut b,
        schedule(2000, 0, MS, |i, t| (i != 1001).then(|| fwd(i, t)).flatten()),
    );
    let want: Vec<u32> = (0..2000).filter(|&s| s != 1001).collect();
    assert_eq!(r.seqs(), want);
    let s = r.snaps.last().unwrap().1;
    assert_eq!((s.skipped, s.released_by_timeout), (1, 1));
    // 1002 arrived at 1022 ms and waited exactly one hold.
    let hold = r.at(Duration::from_millis(1022)).hold;
    assert_eq!(r.released(1002), Duration::from_millis(1022) + hold);
    assert!(hold > 60 * MS);
}

#[test]
fn hold_follows_a_delay_step_up_and_down() {
    let gap = 5 * MS;
    let secs = Duration::from_secs;
    let mut b = buf();
    let r = run(
        &mut b,
        schedule(7000, 0, gap, |i, sent| {
            let slow = if sent >= secs(10) && sent < secs(20) {
                150
            } else {
                80
            };
            Some(if i % 2 == 0 {
                (A, 20 * MS)
            } else {
                (B, slow * MS)
            })
        }),
    );
    // B's lateness: delay difference minus one packet gap.
    let before = r.at(secs(10));
    assert_eq!(before.hold, (55 * MS) * 5 / 4 + 5 * MS);
    assert_eq!(before.released_by_timeout, 0);
    let up = r.at(secs(20));
    assert_eq!(up.hold, (125 * MS) * 5 / 4 + 5 * MS);
    // A few gaps are given up while the hold catches up, then none.
    assert!(up.skipped > 0 && up.skipped < 10, "skipped {}", up.skipped);
    assert_eq!(r.at(secs(11)).skipped, up.skipped);
    let down = r.at(secs(35));
    assert_eq!(down.hold, before.hold);
    assert_eq!(down.skipped, up.skipped);
    // Every packet still reaches libsrt exactly once.
    let mut seqs = r.seqs();
    seqs.sort_unstable();
    assert_eq!(seqs, (0..7000).collect::<Vec<_>>());
}

#[test]
fn wraps_with_two_links() {
    let start = SEQ_MASK - 999;
    let mut b = buf();
    let r = run(
        &mut b,
        schedule(2000, start, MS, alternate(20 * MS, 80 * MS)),
    );
    let want: Vec<u32> = (0..2000)
        .map(|i| start.wrapping_add(i) & SEQ_MASK)
        .collect();
    assert_eq!(r.seqs(), want);
    assert_eq!(r.snaps.last().unwrap().1.released_by_timeout, 0);
}

#[test]
fn one_link_keeps_the_hold_at_minimum() {
    let mut b = buf();
    let r = run(&mut b, schedule(500, 7, MS, |_, _| Some((A, 30 * MS))));
    assert_eq!(r.seqs(), (7..507).collect::<Vec<_>>());
    assert_eq!(r.at(Duration::from_millis(100)).hold, START_HOLD);
    let s = r.snaps.last().unwrap().1;
    assert_eq!((s.hold, s.held), (MIN_HOLD, 0));
}

#[test]
fn dead_link_costs_one_hold_then_goes_stale() {
    // B dies at 1 s with 30 packets in flight; the sender then uses A only.
    let mut b = buf();
    let r = run(
        &mut b,
        schedule(5000, 0, MS, |i, _| match i {
            ..940 => alternate(20 * MS, 80 * MS)(i, MS),
            940..1000 if i % 2 == 1 => None,
            _ => Some((A, 20 * MS)),
        }),
    );
    let s = r.snaps.last().unwrap().1;
    assert_eq!(s.skipped, 30);
    assert_eq!(s.late, 0);
    // B's lateness stops counting once it is stale (last packet ~1.02 s).
    assert_eq!(
        r.at(Duration::from_millis(3400)).hold,
        Duration::from_micros(78_750)
    );
    assert_eq!(s.hold, MIN_HOLD);
    // The last lost packet costs one hold: 1000 (A, 1020 ms) waits for 999.
    assert_eq!(r.released(1000), Duration::from_micros(1_020_000 + 78_750));
}

/// Deterministic 0..30 ms per packet (a hash of `i`, no RNG dependency).
fn jitter(i: u32) -> Duration {
    let h = u64::from(i).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 40;
    Duration::from_micros(h % 30_000)
}

#[test]
fn jitter_on_both_links_every_packet_once() {
    let mut b = buf();
    let r = run(
        &mut b,
        schedule(4000, 0, MS, |i, _| {
            let (link, base) = if i % 2 == 0 { (A, 20) } else { (B, 80) };
            Some((link, base * MS + jitter(i)))
        }),
    );
    let mut seqs = r.seqs();
    let in_order = seqs.windows(2).filter(|w| w[0] < w[1]).count();
    seqs.sort_unstable();
    assert_eq!(seqs, (0..4000).collect::<Vec<_>>());
    let s = r.snaps.last().unwrap().1;
    // The hold covers B's lateness plus the jitter: (60 + 30 ms) × 1.25 + 5.
    assert!(s.hold > 100 * MS && s.hold <= 120 * MS, "hold {:?}", s.hold);
    assert_eq!((s.skipped, s.late, s.duplicates), (0, 0, 0));
    assert_eq!(in_order, 3999);
}

#[test]
fn three_links_come_out_in_order() {
    let mut b = buf();
    let r = run(
        &mut b,
        schedule(3000, 0, MS, |i, _| {
            Some(match i % 3 {
                0 => (A, 20 * MS),
                1 => (B, 50 * MS),
                _ => (C, 90 * MS),
            })
        }),
    );
    assert_eq!(r.seqs(), (0..3000).collect::<Vec<_>>());
    let s = r.snaps.last().unwrap().1;
    assert_eq!((s.released_by_timeout, s.skipped, s.late), (0, 0, 0));
    // C is overtaken by the next packet on A: 69 ms × 1.25 + 5 ms.
    assert_eq!(s.hold, Duration::from_micros(91_250));
}
