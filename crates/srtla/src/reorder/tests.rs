use super::*;

mod props;
mod sim;

const A: LinkId = LinkId(1);
const B: LinkId = LinkId(2);
const C: LinkId = LinkId(3);
const MS: Duration = Duration::from_millis(1);

fn data(seq: u32) -> Vec<u8> {
    let mut v = (seq & SEQ_MASK).to_be_bytes().to_vec();
    v.extend([0; 12]);
    v
}

fn retransmit(seq: u32) -> Vec<u8> {
    let mut v = data(seq);
    v[4] = 0x04; // R flag
    v
}

fn seq_of(p: &[u8]) -> u32 {
    srt::data_seq(p).unwrap()
}

fn buf() -> ReorderBuffer {
    ReorderBuffer::new(ReorderConfig::new(Duration::from_secs(4)))
}

/// Push and return what goes to libsrt now: pass-through first, then ready.
fn push(b: &mut ReorderBuffer, now: Instant, seq: u32) -> Vec<u32> {
    feed(b, now, data(seq))
}

fn feed(b: &mut ReorderBuffer, now: Instant, pkt: Vec<u8>) -> Vec<u32> {
    let mut out = Vec::new();
    if let Pushed::PassThrough(p) = b.push(now, A, pkt) {
        out.push(seq_of(&p));
    }
    out.extend(b.pop_ready(now).into_iter().map(|p| seq_of(&p)));
    out
}

#[test]
fn holds_until_the_gap_fills() {
    let (mut b, t) = (buf(), Instant::now());
    assert_eq!(push(&mut b, t, 10), [10]);
    assert_eq!(push(&mut b, t, 12), [] as [u32; 0]);
    assert_eq!(push(&mut b, t, 13), [] as [u32; 0]);
    assert_eq!(b.next_deadline(), Some(t + START_HOLD));
    assert_eq!(push(&mut b, t + MS, 11), [11, 12, 13]);
    assert_eq!(b.next_deadline(), None);
    let s = b.stats();
    assert_eq!((s.held, s.released_in_order, s.held_now), (2, 4, 0));
}

#[test]
fn gap_given_up_after_hold_not_before() {
    let (mut b, t) = (buf(), Instant::now());
    push(&mut b, t, 0);
    push(&mut b, t, 2);
    push(&mut b, t + 5 * MS, 3);
    let end = t + START_HOLD;
    assert_eq!(b.pop_ready(end - MS).len(), 0);
    assert_eq!(
        b.pop_ready(end)
            .into_iter()
            .map(|p| seq_of(&p))
            .collect::<Vec<_>>(),
        [2, 3]
    );
    let s = b.stats();
    assert_eq!(
        (s.skipped, s.released_by_timeout, s.released_in_order),
        (1, 1, 2)
    );
    // The lost packet arrives after all: passed through as late.
    assert_eq!(push(&mut b, end + MS, 1), [1]);
    assert_eq!(b.stats().late, 1);
}

#[test]
fn oldest_arrival_sets_the_deadline() {
    let (mut b, t) = (buf(), Instant::now());
    push(&mut b, t, 0);
    push(&mut b, t, 5); // arrives first
    push(&mut b, t + 10 * MS, 3);
    assert_eq!(b.next_deadline(), Some(t + START_HOLD));
    let out: Vec<_> = b
        .pop_ready(t + START_HOLD)
        .into_iter()
        .map(|p| seq_of(&p))
        .collect();
    assert_eq!(out, [3, 5]);
    assert_eq!(b.stats().skipped, 3); // 1, 2, 4
}

#[test]
fn duplicates_dropped() {
    let (mut b, t) = (buf(), Instant::now());
    push(&mut b, t, 0);
    push(&mut b, t, 2);
    assert!(matches!(b.push(t, B, data(2)), Pushed::Duplicate));
    assert_eq!(push(&mut b, t, 1), [1, 2]);
    // Behind the release point: libsrt sorts it out.
    assert_eq!(push(&mut b, t, 2), [2]);
    let s = b.stats();
    assert_eq!((s.duplicates, s.late), (1, 1));
}

#[test]
fn control_and_retransmits_pass_straight_through() {
    let (mut b, t) = (buf(), Instant::now());
    let ack = {
        let mut v = vec![0x80, 0x02];
        v.extend([0; 14]);
        v
    };
    assert!(matches!(b.push(t, A, ack), Pushed::PassThrough(_)));
    assert!(matches!(
        b.push(t, A, vec![0x90, 0x00]),
        Pushed::PassThrough(_)
    ));
    push(&mut b, t, 0);
    push(&mut b, t, 2);
    push(&mut b, t, 4);
    // A retransmission ahead is not held; one filling the head releases.
    assert_eq!(feed(&mut b, t, retransmit(9)), [9]);
    assert_eq!(feed(&mut b, t, retransmit(3)), [3]);
    // The original of a retransmitted gap is a duplicate.
    assert!(matches!(b.push(t, A, data(3)), Pushed::Duplicate));
    assert_eq!(feed(&mut b, t, retransmit(1)), [1, 2, 4]);
    assert_eq!(push(&mut b, t, 5), [5]);
    let s = b.stats();
    assert_eq!((s.held_now, s.skipped, s.released_by_timeout), (0, 0, 0));
}

#[test]
fn retransmit_for_the_expected_number() {
    let (mut b, t) = (buf(), Instant::now());
    push(&mut b, t, 0);
    assert_eq!(feed(&mut b, t, retransmit(1)), [1]);
    assert_eq!(push(&mut b, t, 2), [2]);
}

#[test]
fn wraps_at_31_bits() {
    let (mut b, t) = (buf(), Instant::now());
    push(&mut b, t, SEQ_MASK - 1);
    assert_eq!(push(&mut b, t, 1), [] as [u32; 0]);
    assert_eq!(push(&mut b, t, 0), [] as [u32; 0]);
    assert_eq!(push(&mut b, t, SEQ_MASK), [SEQ_MASK, 0, 1]);
}

#[test]
fn big_jump_resyncs() {
    let (mut b, t) = (buf(), Instant::now());
    push(&mut b, t, 0);
    push(&mut b, t, 2);
    assert_eq!(push(&mut b, t, 9000), [2, 9000]);
    assert_eq!(push(&mut b, t, 9001), [9001]);
    // Backward restart too.
    assert_eq!(push(&mut b, t, 5), [5]);
    assert_eq!(push(&mut b, t, 6), [6]);
    assert_eq!(b.stats().resyncs, 2);
}

#[test]
fn window_is_max_packets_wide() {
    let mut cfg = ReorderConfig::new(Duration::from_secs(4));
    cfg.max_packets = 4;
    let (mut b, t) = (ReorderBuffer::new(cfg), Instant::now());
    push(&mut b, t, 0);
    assert_eq!(push(&mut b, t, 2), [] as [u32; 0]);
    assert_eq!(push(&mut b, t, 4), [] as [u32; 0]); // next + 3: last slot
    assert_eq!(b.slots.len(), 4);
    // next + 4 is outside the window: resync, held packets go first.
    assert_eq!(push(&mut b, t, 5), [2, 4, 5]);
    assert_eq!(b.stats().resyncs, 1);
    // Backward by the window: resync too.
    assert_eq!(push(&mut b, t, 2), [2]);
    assert_eq!(b.stats().resyncs, 2);
}

#[test]
fn byte_overflow_gives_up_oldest_gap() {
    let mut cfg = ReorderConfig::new(Duration::from_secs(4));
    cfg.max_bytes = 2 * 16;
    let (mut b, t) = (ReorderBuffer::new(cfg), Instant::now());
    push(&mut b, t, 0);
    push(&mut b, t, 2);
    push(&mut b, t, 3);
    assert_eq!(push(&mut b, t, 5), [2, 3]);
    let s = b.stats();
    assert_eq!((s.overflow, s.skipped, s.held_now), (1, 1, 1));
}

#[test]
fn set_config_switches_pending_to_authorized_limits() {
    let lat = Duration::from_secs(4);
    let (mut b, t) = (
        ReorderBuffer::new(ReorderConfig::pending(lat)),
        Instant::now(),
    );
    push(&mut b, t, 0);
    assert_eq!(push(&mut b, t, 65), [65]); // next + 64: pending resyncs
    b.set_config(ReorderConfig::new(lat));
    assert_eq!(push(&mut b, t, 65 + 1000), [] as [u32; 0]); // held now
    assert_eq!(b.stats().resyncs, 1);
    // Shrinking gives up what no longer fits.
    let mut small = ReorderConfig::new(lat);
    small.max_bytes = 0;
    b.set_config(small);
    assert_eq!(b.pop_ready(t).len(), 1);
    assert_eq!(b.stats().held_now, 0);
}

#[test]
fn config_validated_and_clamped() {
    let lat = Duration::from_secs(4);
    assert_eq!(ReorderConfig::new(lat).validate(), Ok(()));
    assert_eq!(ReorderConfig::pending(lat).validate(), Ok(()));
    let mut c = ReorderConfig::new(lat);
    for n in [0, MAX_PACKETS_LIMIT + 1, usize::MAX] {
        c.max_packets = n;
        assert!(c.validate().is_err());
        let mut b = ReorderBuffer::new(c);
        assert!((1..=MAX_PACKETS_LIMIT).contains(&b.cfg.max_packets));
        // Hostile jumps never grow the window past the limit.
        let t = Instant::now();
        for s in [0, 1 << 30, 5, 70_000, 16_000] {
            b.push(t, A, data(s));
            assert!(b.slots.len() <= b.cfg.max_packets);
        }
    }
    c = ReorderConfig::new(lat);
    c.max_hold = Duration::MAX;
    assert!(c.validate().is_err());
    assert_eq!(ReorderBuffer::new(c).cfg.max_hold, MAX_HOLD_LIMIT);
}

#[test]
fn reset_releases_and_restarts() {
    let (mut b, t) = (buf(), Instant::now());
    push(&mut b, t, 0);
    push(&mut b, t, 2);
    b.reset(Some(100));
    assert_eq!(
        b.pop_ready(t)
            .into_iter()
            .map(|p| seq_of(&p))
            .collect::<Vec<_>>(),
        [2]
    );
    assert_eq!(push(&mut b, t, 101), [] as [u32; 0]);
    assert_eq!(push(&mut b, t, 100), [100, 101]);
    assert_eq!(b.stats().held_now, 0);
}

#[test]
fn hold_is_clamped() {
    let cfg = ReorderConfig::new(Duration::from_millis(400));
    let b = ReorderBuffer::new(cfg);
    assert_eq!(b.stats().hold, Duration::from_millis(50)); // latency / 8
    // latency / 8 below MIN_HOLD: the cap wins.
    let b = ReorderBuffer::new(ReorderConfig::new(Duration::from_millis(40)));
    assert_eq!(b.stats().hold, Duration::from_millis(5));
}

#[test]
fn lateness_forgets_links_after_10_s() {
    let (mut b, t) = (buf(), Instant::now());
    // A new link id every second, never removed by the caller.
    for i in 0..100u32 {
        b.push(t + Duration::from_secs(i.into()), LinkId(i), data(i));
    }
    assert_eq!(b.late.tracked_links(), 10);
}

#[test]
fn debug_never_shows_bytes() {
    let p = Pushed::PassThrough(vec![0xAB; 20]);
    assert_eq!(format!("{p:?}"), "PassThrough(20 bytes)");
}
