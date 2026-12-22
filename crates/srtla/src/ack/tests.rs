use super::*;

fn data(seq: u32, retransmit: bool) -> Vec<u8> {
    let mut v = seq.to_be_bytes().to_vec();
    v.extend(if retransmit { 0x0400_0000u32 } else { 0 }.to_be_bytes());
    v.extend([0; 8]);
    v
}

#[test]
fn fires_at_exactly_ten_in_arrival_order() {
    let mut b = AckBatch::default();
    let order = [5, 3, 9, 1, 2, 8, 7, 4, 6, 0];
    for &s in &order[..9] {
        assert_eq!(b.on_arrival(&data(s, false)), None);
    }
    assert_eq!(b.on_arrival(&data(0, false)), Some(order));
    // Next batch starts empty.
    for s in 10..19 {
        assert_eq!(b.on_arrival(&data(s, false)), None);
    }
    assert_eq!(
        b.on_arrival(&data(19, false)),
        Some(std::array::from_fn(|i| 10 + i as u32))
    );
}

#[test]
fn counts_retransmits_skips_control() {
    let mut b = AckBatch::default();
    for s in 0..9 {
        assert_eq!(b.on_arrival(&data(s, s % 2 == 1)), None);
        // SRT ACK and a 2-byte SRTLA keepalive in between: not counted.
        assert_eq!(
            b.on_arrival(&[0x80, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
            None
        );
        assert_eq!(b.on_arrival(&[0x90, 0x00]), None);
    }
    assert!(b.on_arrival(&data(9, true)).is_some());
}

#[test]
fn links_are_independent() {
    let (mut a, mut b) = (AckBatch::default(), AckBatch::default());
    let mut fired = Vec::new();
    // Alternate links: each gets every other number.
    for s in 0..20u32 {
        let link = if s % 2 == 0 { &mut a } else { &mut b };
        if let Some(acks) = link.on_arrival(&data(s, false)) {
            fired.push((s % 2, acks));
        }
    }
    assert_eq!(fired.len(), 2);
    assert_eq!(fired[0], (0, std::array::from_fn(|i| 2 * i as u32)));
    assert_eq!(fired[1], (1, std::array::from_fn(|i| 2 * i as u32 + 1)));
}
