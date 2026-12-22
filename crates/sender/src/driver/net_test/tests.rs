use super::*;

fn rate(kbps: u32) -> NetTest {
    NetTest::Rate(NonZeroU32::new(kbps).unwrap())
}

/// 1172 bytes + 28 of headers = 1200 on the wire: 9600 µs at 1000 kbit/s.
const LEN: usize = 1172;

/// Pops everything, waking only at `next_due_us` (as the sender thread
/// does); returns `(link, first byte, time)` of each.
fn drain(s: &mut NetShaper, mut now: u64) -> Vec<(u8, u8, u64)> {
    let mut out = Vec::new();
    for _ in 0..1_000 {
        let Some(t) = s.next_due_us() else { break };
        assert!(t >= now, "a due time in the past: {t} < {now}");
        assert!(s.pop_due(t.saturating_sub(1)).is_none(), "out before due");
        now = t;
        while let Some((id, b)) = s.pop_due(now) {
            out.push((id, b[0], now));
        }
    }
    out
}

#[test]
fn leaves_at_the_rate_headers_counted() {
    let mut s = NetShaper::new(rate(1000));
    for i in 0..10u8 {
        assert!(s.push(0, i % 2, &[i; LEN]));
    }
    let out = drain(&mut s, 0);
    let times: Vec<u64> = out.iter().map(|o| o.2).collect();
    let want: Vec<u64> = (1..=10).map(|k| k * 9_600).collect();
    assert_eq!(times, want);
    // In order, each on its own link.
    let order: Vec<(u8, u8)> = out.iter().map(|o| (o.0, o.1)).collect();
    assert_eq!(order, (0..10u8).map(|i| (i % 2, i)).collect::<Vec<_>>());
    assert_eq!(s.dropped, 0);
}

#[test]
fn queue_holds_100_kb_then_drops_the_tail() {
    let mut s = NetShaper::new(rate(300));
    // 100_000 / 1200 = 83 fit, exactly 99_600 bytes.
    let taken = (0..100u8).filter(|&i| s.push(0, 0, &[i; LEN])).count();
    assert_eq!((taken, s.dropped), (83, 17));
    assert_eq!(s.queued, 99_600);
    // 372 bytes (400 with headers) still fit, 373 do not.
    assert!(!s.push(0, 0, &[0; 373]));
    assert!(s.push(0, 0, &[0; 372]));
    assert_eq!(s.queued, QUEUE_BYTES);
    assert_eq!(s.dropped, 18);
    // Room again once the head has left: 1200 bytes at 300 kbit/s = 32 ms.
    assert!(s.pop_due(32_000).is_some());
    assert!(s.push(32_000, 0, &[1; LEN]));
}

#[test]
fn a_late_wake_keeps_the_rate_an_idle_bottleneck_starts_at_the_push() {
    let mut s = NetShaper::new(rate(1000));
    s.push(0, 0, &[0; LEN]);
    s.push(0, 0, &[1; LEN]);
    // Woken late at 20 ms: both have left by then (9_600 and 19_200).
    assert!(s.pop_due(20_000).is_some());
    assert!(s.pop_due(20_000).is_some());
    assert_eq!(s.next_due_us(), None);
    // Idle long after: counted from the push.
    s.push(100_000, 0, &[2; LEN]);
    assert_eq!(s.next_due_us(), Some(109_600));
}

#[test]
fn no_signal_drops_the_queue_and_everything_new() {
    let mut s = NetShaper::new(rate(500));
    for i in 0..5u8 {
        s.push(0, 0, &[i; LEN]);
    }
    s.set(NetTest::NoSignal, 1_000);
    assert!(s.no_signal());
    assert_eq!(s.next_due_us(), None, "no timer while nothing is queued");
    assert!(!s.push(1_000, 0, &[9; 10]));
    assert_eq!(s.dropped, 6);
    assert!(s.pop_due(u64::MAX).is_none());
    // A rate again: datagrams flow from then on.
    s.set(rate(1000), 2_000);
    assert!(!s.no_signal());
    assert!(s.push(2_000, 1, &[7; LEN]));
    assert_eq!(drain(&mut s, 2_000), [(1, 7, 11_600)]);
}

#[test]
fn a_new_rate_applies_to_what_is_queued() {
    let mut s = NetShaper::new(rate(300));
    for i in 0..4u8 {
        s.push(0, 0, &[i; LEN]);
    }
    // 32 ms each at 300 kbit/s; the first leaves at 32_000.
    assert!(s.pop_due(32_000).is_some());
    // At 40 ms the second has 24 ms to go at 300; at 2000 kbit/s the head
    // starts over (4_800 µs) and the rest follow at that rate.
    s.set(rate(2000), 40_000);
    let times: Vec<u64> = drain(&mut s, 40_000).iter().map(|o| o.2).collect();
    assert_eq!(times, [44_800, 49_600, 54_400]);
    // The same test again changes nothing.
    s.push(60_000, 0, &[5; LEN]);
    s.set(rate(2000), 61_000);
    assert_eq!(s.next_due_us(), Some(64_800));
}

#[test]
fn back_to_normal_hands_out_the_queue_in_order() {
    let mut s = NetShaper::new(rate(300));
    for i in 0..3u8 {
        s.push(0, i, &[i; 100]);
    }
    let q: Vec<(u8, u8)> = s
        .into_queue()
        .into_iter()
        .map(|(id, b)| (id, b[0]))
        .collect();
    assert_eq!(q, [(0, 0), (1, 1), (2, 2)]);
}

#[test]
fn no_timer_when_empty_and_none_due_early() {
    let mut s = NetShaper::new(rate(700));
    assert_eq!(s.next_due_us(), None);
    assert!(s.pop_due(u64::MAX).is_none());
    s.push(1_000, 0, &[0; LEN]);
    // 1200 bytes at 700 kbit/s: 13_714.3 µs, rounded up.
    let due = s.next_due_us().unwrap();
    assert_eq!(due, 1_000 + 13_715);
    assert!(s.pop_due(due - 1).is_none());
    assert!(s.pop_due(due).is_some());
    assert_eq!(s.next_due_us(), None);
}

#[test]
fn rates_from_the_menu_hold_over_a_second() {
    // Saturated for one second: bytes out (headers counted) within one
    // datagram of the rate.
    for kbps in [2000u32, 1000, 700, 500, 300] {
        let mut s = NetShaper::new(rate(kbps));
        let (mut now, mut wire_out) = (0u64, 0u64);
        while now < 1_000_000 {
            while s.push(now, 0, &[0; LEN]) {}
            match s.next_due_us() {
                Some(t) if t <= 1_000_000 => now = t,
                _ => break,
            }
            while let Some((_, b)) = s.pop_due(now) {
                wire_out += b.len() as u64 + HEADER_BYTES;
            }
        }
        let want = u64::from(kbps) * 1_000 / 8;
        assert!(want - wire_out < 1_200, "{kbps}: {wire_out} of {want}");
    }
}
