//! Property tests: any arrival order and duplication, hostile sequences.

use super::*;
use proptest::prelude::*;

/// Indexes `0..n` (each at least once, some twice or more), shuffled.
fn arrivals() -> impl Strategy<Value = (usize, Vec<usize>)> {
    (1usize..150).prop_flat_map(|n| {
        proptest::collection::vec(0..n, 0..n).prop_flat_map(move |extra| {
            let mut all: Vec<usize> = (0..n).collect();
            all.extend(extra);
            (Just(n), Just(all).prop_shuffle())
        })
    })
}

fn bounded(b: &ReorderBuffer) -> bool {
    b.slots.len() <= b.cfg.max_packets
        && b.stats.held_now <= b.cfg.max_packets
        && b.held_bytes <= b.cfg.max_bytes
}

proptest! {
    /// What `pop_ready` hands out is in sequence order, each number at
    /// most once; with pass-through, every number comes out at least once
    /// and never more often than it went in. The buffer stays bounded.
    #[test]
    fn any_order_comes_out_in_order(
        start in 0u32..=SEQ_MASK,
        (n, order) in arrivals(),
        gaps in proptest::collection::vec(0u64..30, 1..50),
        held_pkts in 1usize..40,
    ) {
        let mut cfg = ReorderConfig::new(Duration::from_secs(4));
        cfg.max_packets = 150; // wider than any range: no resync
        cfg.max_bytes = held_pkts * 16;
        let mut b = ReorderBuffer::new(cfg);
        let seq = |i: usize| start.wrapping_add(i as u32) & SEQ_MASK;
        let base = Instant::now();
        let (mut released, mut passed) = (Vec::new(), Vec::new());
        let mut now = base;
        for (k, &i) in order.iter().enumerate() {
            now += Duration::from_millis(gaps[k % gaps.len()]);
            while let Some(d) = b.next_deadline().filter(|&d| d <= now) {
                released.extend(b.pop_ready(d).iter().map(|p| seq_of(p)));
            }
            let link = if k % 2 == 0 { A } else { B };
            if let Pushed::PassThrough(p) = b.push(now, link, data(seq(i))) {
                passed.push(seq_of(&p));
            }
            released.extend(b.pop_ready(now).iter().map(|p| seq_of(p)));
            prop_assert!(bounded(&b));
        }
        released.extend(b.pop_ready(now + Duration::from_secs(10)).iter().map(|p| seq_of(p)));
        prop_assert_eq!(b.stats().held_now, 0);
        prop_assert!(released.windows(2).all(|w| seq_lt(w[0], w[1])), "not in order");
        for i in 0..n {
            let s = seq(i);
            let pushed = order.iter().filter(|&&j| j == i).count();
            let out = released.iter().chain(&passed).filter(|&&x| x == s).count();
            prop_assert!(out >= 1 && out <= pushed, "seq {} in {} out {}", s, pushed, out);
        }
    }

    /// Any sequence numbers, retransmissions and control packets with any
    /// limits: no panic, the window and the held set stay bounded.
    #[test]
    fn hostile_packets_stay_bounded(
        max_packets in 1usize..100,
        pkts in proptest::collection::vec((any::<u32>(), 0u8..4, 0u64..50), 1..200),
    ) {
        let mut cfg = ReorderConfig::pending(Duration::from_secs(4));
        cfg.max_packets = max_packets;
        let mut b = ReorderBuffer::new(cfg);
        let mut now = Instant::now();
        for (s, kind, dt) in pkts {
            now += Duration::from_millis(dt);
            let p = match kind {
                0 | 1 => data(s),
                2 => retransmit(s),
                _ => vec![0x80, 0x02, 0, 0],
            };
            b.push(now, LinkId(s % 3), p);
            prop_assert!(bounded(&b));
            let _ = b.pop_ready(now);
        }
    }
}
